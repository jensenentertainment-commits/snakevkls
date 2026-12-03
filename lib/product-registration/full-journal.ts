import "server-only";
import { createHash, randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { parseShopifyMoneyToMinor } from "../shopify/catalog-sync.ts";
import { checkRegistrationConflicts, registrationFingerprint, registrationIdPattern, type ObservedRegistration } from "./engine.ts";
import { combinations, variantName, type FullInput, type FullProgress, type FullResult } from "./full-registration.ts";
import { RegistrationRejected, reconcileStep, type FileInfo, type FullProvider } from "./full-provider.ts";
import { fullSimulator } from "./full-simulator.ts";
import { fullDatabase, normalizeFull } from "./full-workspace.ts";
import { checkLocalIdentifiers, record, registryLock, requireRegistrant, transaction } from "./store.ts";

type Run = { id: string; actor_id: string; specification: FullInput; request_hash: string };
type Phase = "sent" | "verified" | "rejected" | "conflict";
type Step = { step: string; phase: Phase; remote_id: string | null };
type ImageInfo = FileInfo & { resource: string };
export type JournalReply = { result: FullResult | null; progress?: FullProgress };

const includesCost = (spec: FullInput) => spec.variants.some(variant => variant.costMinor !== undefined);
const fieldsFor = (spec: FullInput, index: number) => ({ ...spec.variants[index], title:spec.title, tags:spec.tags });
const digest = (input: FullInput) => createHash("sha256").update(JSON.stringify(input)).digest("hex");
const productGid = /^gid:\/\/shopify\/Product\/\d+$/;

async function files(client: PoolClient, actor: string, spec: FullInput): Promise<ImageInfo[]> {
  const { rows } = await client.query<{id:string;mime:string;digest:string;bytes:number}>(`select id,mime,digest,octet_length(bytes) as bytes
    from private.full_registration_uploads where actor_id=$1 and id=any($2::uuid[])`, [actor,spec.images.map(image=>image.id)]);
  return spec.images.map(image=>{
    const row=rows.find(file=>file.id===image.id);
    if (!row) throw new RegistrationRejected("Image is unavailable");
    return {...row,...image,resource:"local:"+row.id};
  });
}

async function verifyCatalog(client:PoolClient, provider:FullProvider, spec:FullInput, index:number, sku:string|null, ownVariant?:string) {
  const fields=fieldsFor(spec,index);
  if (checkRegistrationConflicts(await provider.register(), fields, sku, ownVariant)) throw new RegistrationRejected("SKU or barcode already exists");
  await checkLocalIdentifiers(client,fields,sku,ownVariant);
}

function variantMatches(observed:ObservedRegistration, spec:FullInput,index:number,sku:string|null,product:string) {
  const input=spec.variants[index];
  return observed.productId===product && /^gid:\/\/shopify\/ProductVariant\/\d+$/.test(observed.variantId) &&
    /^gid:\/\/shopify\/InventoryItem\/\d+$/.test(observed.inventoryItemId) &&
    observed.currency==="NOK" && observed.status==="ACTIVE" && observed.onlineStoreUrl===null &&
    observed.sku===sku && parseShopifyMoneyToMinor(observed.price)===input.priceMinor &&
    (input.taxable===undefined || observed.taxable===input.taxable) &&
    (input.costMinor===undefined ? observed.cost===null : observed.cost!==null && parseShopifyMoneyToMinor(observed.cost)===input.costMinor) &&
    JSON.stringify(observed.barcodes)===JSON.stringify(input.barcode.mode==="manufacturer"?[input.barcode.value]:[]);
}

async function importVariant(client:PoolClient,spec:FullInput,observed:ObservedRegistration,name:string,ordinal:number,job:string) {
  const values=[observed.title,spec.axes.length ? name : null, observed.sku,spec.vendor||null,spec.productType||null,
    observed.productId,observed.variantId,observed.inventoryItemId,spec.variants[ordinal].priceMinor,observed.barcodes,observed.tags];
  await client.query(`insert into public.products(product_name,variant_name,sku,vendor,product_type,shopify_product_id,shopify_variant_id,
    shopify_inventory_item_id,shopify_status,active,shopify_quantity,shopify_price_minor,shopify_price_currency,barcode_values,barcode_coverage,
    product_tags,product_tags_observed,synced_at) values($1,$2,$3,$4,$5,$6,$7,$8,'ACTIVE',true,null,$9,'NOK',$10,'complete',$11,true,now())
    on conflict(shopify_variant_id) do nothing`,values);
  const {rows:[row]}=await client.query<{id:string}>(`select id from public.products where
    product_name=$1 and variant_name is not distinct from $2 and sku is not distinct from $3 and vendor is not distinct from $4
    and product_type is not distinct from $5 and shopify_product_id=$6 and shopify_variant_id=$7 and shopify_inventory_item_id=$8
    and active and shopify_status='ACTIVE' and shopify_price_minor=$9 and shopify_price_currency='NOK'
    and barcode_coverage='complete' and barcode_values @> $10::text[] and barcode_values <@ $10::text[]
    and product_tags_observed and product_tags @> $11::text[] and product_tags <@ $11::text[]`,values);
  if (!row) throw new RegistrationRejected("Local catalog row differs");
  await client.query(`update private.product_registration_jobs set state='synced',remote_variant_id=$2,local_product_id=$3 where id=$1`,
    [job,observed.variantId,row.id]);
  await record(client,job,"synced");
  return {id:row.id,name,sku:observed.sku,barcode:observed.barcodes[0]??null};
}

export function fullRegistrationJournal(db:Pool, provider:FullProvider, options?:{
  resolveFiles?: (client: PoolClient, actor: string, specification: FullInput) => Promise<ImageInfo[]>;
  authorize?: (id: string, specification: FullInput) => void;
}) {
  const resolveFiles=options?.resolveFiles??files;
  return async function runRegistration(actor:string,id?:string,input?:FullInput,advance=false):Promise<JournalReply> {
    if (!registrationIdPattern.test(actor) || (id && !registrationIdPattern.test(id))) throw new Error("Invalid identity");
    const client=await db.connect();
    let locked=false;
    let discard=false;
    try {
      await client.query("select private.guard_product_registration_v1()");
      await requireRegistrant(client,actor);
      if (input || advance) {
        if (!id) throw new Error("Missing registration identity");
        locked=(await client.query("select pg_try_advisory_lock(hashtextextended($1,0)) as ok",[registryLock])).rows[0].ok;
        if (!locked) throw new Error("Catalog is busy");
      }
      const result=await client.query<{result:FullResult; specification:FullInput}>(`select result,specification from private.full_registration_products
        where actor_id=$1 and ($2::uuid is null or id=$2) order by created_at desc,id limit 1`,[actor,id??null]);
      let run=(await client.query<Run>(`select id,actor_id,specification,request_hash from private.full_registration_runs
        where actor_id=$1 and ($2::uuid is null or id=$2) order by created_at desc,id limit 1`,[actor,id??null])).rows[0];
      if (input && id) {
        const spec=normalizeFull(input);
        await requireRegistrant(client,actor,includesCost(spec));
        options?.authorize?.(id,spec);
        const hash=digest(spec);
        if (run && run.request_hash!==hash) throw new RegistrationRejected("Registration ID is already in use");
        if (!run) {
          if (result.rows[0]) throw new RegistrationRejected("Registration ID is already in use");
          await resolveFiles(client,actor,spec);
          const categoryName=spec.shopifyCategoryId ? await provider.category(spec.shopifyCategoryId):null;
          if (spec.shopifyCategoryId && !categoryName) throw new RegistrationRejected("Unknown taxonomy category");
          const register=await provider.register();
          await transaction(client,async()=>{
            await requireRegistrant(client,actor,includesCost(spec));
            await client.query(`insert into private.full_registration_runs(id,actor_id,request_hash,specification,category_name)
              values($1,$2,$3,$4::jsonb,$5)`,[id,actor,hash,JSON.stringify(spec),categoryName]);
            for (const index of spec.variants.keys()) {
              const fields=fieldsFor(spec,index);
              const manual=fields.sku.mode==="manual"?fields.sku.value:null;
              if(checkRegistrationConflicts(register,fields,manual)) throw new RegistrationRejected("SKU or barcode already exists");
              await checkLocalIdentifiers(client,fields,manual);
              const anchor=randomUUID();
              await client.query(`insert into private.product_registration_jobs(id,actor_id,request_hash,specification)
                values($1,$2,$3,$4::jsonb)`,[anchor,actor,registrationFingerprint(fields),JSON.stringify(fields)]);
              await client.query(`update private.product_registration_jobs set sku=private.reserve_registration_sku_v1($1,$2,$3,$4::text[])
                where id=$1`,[anchor,fields.sku.mode,manual,[...register.skuOwners.keys()]]);
              await client.query("insert into private.full_registration_variant_keys(run_id,ordinal,job_id) values($1,$2,$3)",[id,index,anchor]);
              await record(client,anchor,"queued");
            }
          });
          run={id,actor_id:actor,request_hash:hash,specification:spec};
        }
      }
      async function visibleResult(completed: FullResult, specification: FullInput) {
        const { costRead } = await requireRegistrant(client, actor);
        return { ...completed, variants: completed.variants.map(({id,name,sku,barcode}, index) => {
          const costMinor = specification.variants[index]?.costMinor;
          return { id, name, sku, barcode, ...(costRead && costMinor !== undefined ? {costMinor} : {}) };
        }) };
      }
      if (!run || (result.rows[0] && result.rows[0].result.id===run.id)) {
        const completed = result.rows[0];
        return {result: completed ? await visibleResult(completed.result, completed.specification) : null};
      }
      const runId=run.id;
      const spec=run.specification;
      const steps=new Map<string,Step>((await client.query<Step>(
        "select step,phase,remote_id from private.full_registration_steps where run_id=$1",[runId])).rows.map(step=>[step.step,step]));
      async function mark(step:string,phase:Phase,remoteId:string|null=null) {
        await client.query(`insert into private.full_registration_steps(run_id,step,phase,remote_id) values($1,$2,$3,$4)
          on conflict(run_id,step) do update set phase=excluded.phase,remote_id=excluded.remote_id,updated_at=clock_timestamp()`,
          [runId,step,phase,remoteId]);
        steps.set(step,{step,phase,remote_id:remoteId});
      }
      const uploadSteps=spec.images.flatMap(image=>["file:"+image.id,"attach:"+image.id]);
      const variantSteps=spec.variants.map((_,index)=>"variant:"+index);
      const sequence=["product",...variantSteps,...uploadSteps];
      const pending=sequence.find(step=>steps.get(step)?.phase!=="verified");
      const anchors=(await client.query<{job_id:string;sku:string|null}>(`select k.job_id,j.sku
        from private.full_registration_variant_keys k join private.product_registration_jobs j on j.id=k.job_id
        where k.run_id=$1 order by k.ordinal`,[runId])).rows;
      const matrix=combinations(spec.axes);
      if (advance) {
        await requireRegistrant(client,actor,includesCost(spec));
        options?.authorize?.(runId,spec);
        const phase=pending && steps.get(pending)?.phase;
        if (phase!=="conflict" && phase!=="rejected" && steps.get("import")?.phase!=="conflict") {
          const execute=async()=>{
            const lookupProduct=async()=>{
              const product=await provider.findProduct(runId,spec);
              if (product && (product.registrationId!==runId || !productGid.test(product.id))) throw new RegistrationRejected("Unexpected product identity");
              return product;
            };
            if (pending==="product") {
              const object=await reconcileStep({existing:phase==="sent",lookup:lookupProduct,
                markSent:()=>mark(pending,"sent"),issue:()=>provider.createProduct(runId,spec)});
              if (object) await mark(pending,"verified",object.id);
              return null;
            }
            const product=await lookupProduct();
            if (!product || product.id!==steps.get("product")?.remote_id) throw new RegistrationRejected("Product identity differs");
            if (pending?.startsWith("variant:")) {
              const index=Number(pending.split(":")[1]);
              const {sku}=anchors[index];
              const lookup=async()=>{
                const row=await provider.findVariant(product.id,matrix[index],spec);
                if (row && variantMatches(row,spec,index,sku,product.id)) return row;
                return null;
              };
              const object=await reconcileStep({existing:phase==="sent",lookup,
                acceptExisting:index===0, markSent:async()=>{
                  const existing=await provider.findVariant(product.id,matrix[index],spec);
                  if(index!==0 && existing) throw new RegistrationRejected("Unexpected variant");
                  await verifyCatalog(client,provider,spec,index,sku,existing?.variantId);
                  await requireRegistrant(client,actor,includesCost(spec));
                  await mark(pending,"sent");
                },issue:()=>provider.writeVariant(product.id,matrix[index],spec,index,sku)});
              if(object) await mark(pending,"verified",object.variantId);
              return null;
            }
            if(pending) {
              const file=(await resolveFiles(client,actor,spec)).find(file=>file.id===pending.split(":")[1])!;
              const fileStep="file:"+file.id;
              const lookup=async()=>{
                const image=await provider.findImage(product.id,file);
                if(image?.status==="failed") throw new RegistrationRejected("Shopify image processing failed");
                if(pending===fileStep) return image?.status==="ready"?image:null;
                if (image?.id!==steps.get(fileStep)?.remote_id) throw new RegistrationRejected("Shopify image identity differs");
                return image?.attached?image:null;
              };
              const object=await reconcileStep({existing:phase==="sent",lookup,markSent:()=>mark(pending,"sent"),
                issue:()=>pending===fileStep?provider.createImage(file,file.resource):
                  provider.attachImage(product.id,steps.get(fileStep)!.remote_id!)});
              if(object) await mark(pending,"verified",object.id);
              return null;
            }
            return transaction(client,async()=>{
              await requireRegistrant(client,actor,includesCost(spec));
              const final:FullResult={id:runId,title:spec.title,variants:[]};
              for(const [index,values] of matrix.entries()){
                const {sku,job_id}=anchors[index];
                const observed=await provider.findVariant(product.id,values,spec);
                if(!observed || observed.variantId!==steps.get("variant:"+index)?.remote_id ||
                    !variantMatches(observed,spec,index,sku,product.id)) throw new RegistrationRejected("Variant readback differs");
                await checkLocalIdentifiers(client,fieldsFor(spec,index),sku,observed.variantId);
                final.variants.push(await importVariant(client,spec,observed,variantName(values),index,job_id));
              }
              const verifiedImages:{id:string;name:string;alt:string;url?:string}[]=[];
              for(const file of await resolveFiles(client,actor,spec)){
                const observed=await provider.findImage(product.id,file);
                if(!observed?.attached || observed.status!=="ready" || observed.id!==steps.get("attach:"+file.id)?.remote_id) {
                  throw new RegistrationRejected("Media readback differs");
                }
                verifiedImages.push({id:file.id,name:file.name,alt:file.alt,url:observed.url});
              }
              await provider.verifyMembership?.(product.id,variantSteps.map(step=>steps.get(step)!.remote_id!),
                spec.images.map(image=>steps.get("attach:"+image.id)!.remote_id!));
              await client.query(`insert into private.full_registration_products(id,actor_id,request_hash,specification,shopify_product_id,result)
                values($1,$2,$3,$4::jsonb,$5,$6::jsonb)`,[runId,actor,run.request_hash,JSON.stringify({...spec,images:verifiedImages}),product.id,JSON.stringify(final)]);
              return final;
            });
          };
          try {
            const done=await execute();
            if(done) return {result:await visibleResult(done,spec)};
          } catch(error) {
            if(error instanceof RegistrationRejected) await mark(pending??"import","conflict");
            else if(!pending || !steps.has(pending)) throw error;
            // The intent is durable. A failed transport response is never replayed as a write.
          }
        }
      }
      const next=sequence.find(step=>steps.get(step)?.phase!=="verified")??"import";
      const phase=steps.get(next)?.phase;
      return {result:null,progress:{id:runId,title:spec.title,
        variants:{total:spec.variants.length,verified:variantSteps.filter(step=>steps.get(step)?.phase==="verified").length},
        images:{total:spec.images.length,verified:spec.images.filter(image=>steps.get("attach:"+image.id)?.phase==="verified").length},
        state:phase==="rejected"||phase==="conflict"?"rejected":phase==="sent"?"waiting":"running",
        step:next.split(":")[0]}};
    } finally {
      try { if(locked) await client.query("select pg_advisory_unlock(hashtextextended($1,0))",[registryLock]); }
      catch { discard=true; }
      client.release(discard);
    }
  };
}

export function localFullRegistration(actor:string,id?:string,input?:FullInput,advance=false) {
  const db=fullDatabase();
  return fullRegistrationJournal(db,fullSimulator(db))(actor,id,input,advance);
}
