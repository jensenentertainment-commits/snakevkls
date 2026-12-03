import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { fullRegistrationJournal } from "../../lib/product-registration/full-journal.ts";
import { fullSimulator } from "../../lib/product-registration/full-simulator.ts";
import { localUpload } from "../../lib/product-registration/full-media.ts";
import { fullRegistrationVariant } from "../../lib/product-registration/full-workspace.ts";
import { combinations, resolveMatrixDefaults } from "../../lib/product-registration/full-registration.ts";

if (process.argv[2] !== "--disposable-local-database") throw new Error("Explicit local test required");
process.env.NODE_ENV = "development";
process.env.QUICK_REGISTRATION_SIMULATOR = "1";
process.env.QUICK_REGISTRATION_DATABASE_URL = "postgresql://postgres@127.0.0.1:55445/snake_phase4b_test";
const pool = new pg.Pool({ connectionString:process.env.QUICK_REGISTRATION_DATABASE_URL,allowExitOnIdle:true });
const admin=randomUUID(), warehouse=randomUUID(), viewer=randomUUID(), id=randomUUID();
const png=Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a6XQAAAAASUVORK5CYII=","base64");
const images=[{id:randomUUID(),name:"første.png",alt:"Forside"},{id:randomUUID(),name:"andre.png",alt:"Bakside"}];
const code="04"+Date.now(), sku="4E-"+id;
const base={priceMinor:1990,sku:{mode:"none"},barcode:{mode:"none"}};
const draft={
  title:"4E – prøve med flere varianter",vendor:"Varekompaniet",category:"Tekstil",productType:"Prøve",
  shopifyCategoryId:"gid://shopify/TaxonomyCategory/aa",description:"Linje 1\nLinje 2",tags:["test"],
  axes:[{name:"Farge",values:["Rød","Blå"]},{name:"Størrelse",values:["M","L"]}],images,
  variants:[{...base,costMinor:850,sku:{mode:"automatic"},barcode:{mode:"manufacturer",value:code}},
    {...base,priceMinor:2090,sku:{mode:"manual",value:sku}},base,base],
};
const writes={product:0,variant:0,file:0,attach:0};
const provider=fullSimulator(pool);
const engine=()=>fullRegistrationJournal(pool,{
  ...provider,
  async createProduct(...args){writes.product++;await provider.createProduct(...args);throw Error("Lost create response");},
  async writeVariant(...args){writes.variant++;await provider.writeVariant(...args);if(writes.variant===2)throw Error("Lost second variant response");},
  async createImage(...args){writes.file++;await provider.createImage(...args);if(writes.file===2)throw Error("Lost second file response");},
  async attachImage(...args){writes.attach++;await provider.attachImage(...args);if(writes.attach===1)throw Error("Lost attachment response");},
});
const snapshot=async()=>(await pool.query(`select
  (select md5(coalesce(string_agg(to_jsonb(i)::text,'' order by i.id),'')) from public.inventory i) as inventory,
  (select md5(coalesce(string_agg(to_jsonb(l)::text,'' order by l.id),'')) from public.locations l) as locations,
  (select md5(coalesce(string_agg(to_jsonb(m)::text,'' order by m.id),'')) from public.stock_movements m) as movements`)).rows[0];
try {
  await pool.query("select private.guard_product_registration_v1()");
  for(const [actor,role] of [[admin,"admin"],[warehouse,"warehouse"],[viewer,"user"]]){
    await pool.query("insert into auth.users(id) values($1)",[actor]);
    await pool.query("insert into public.profiles(id,role,active) values($1,$2,true) on conflict(id) do update set role=excluded.role,active=true",[actor,role]);
  }
  const before=await snapshot();
  assert.equal(combinations([{name:"Størrelse",values:Array.from({length:51},(_,i)=>String(i))}]).length,0);
  assert.equal(combinations([{name:"Størrelse",values:Array.from({length:50},(_,i)=>String(i))}]).length,50);
  assert.equal(resolveMatrixDefaults({cost:"55",costMode:"none",skuMode:"none"},{cost:"70",sku:"automatic"},true).cost,"");
  assert.equal(resolveMatrixDefaults({cost:"0",costMode:"own"},{cost:"70",sku:"automatic"},true).cost,"0");
  assert.equal(resolveMatrixDefaults({cost:"0",costMode:"own"},{cost:"70",sku:"automatic"},false).cost,"");
  await assert.rejects(localUpload(viewer,images[0].id,"image/png",png),/access denied/);
  await assert.rejects(localUpload(admin,images[0].id,"image/jpeg",png),/bildefil/);
  await assert.rejects(localUpload(admin,images[0].id,"image/png",Buffer.concat([png,Buffer.alloc(10_000_000)])),/bildefil/);
  for(const image of images)await localUpload(admin,image.id,"image/png",png);
  await localUpload(admin,images[0].id,"image/png",png);
  await assert.rejects(localUpload(warehouse,images[0].id,"image/png",png),/i bruk/);
  await assert.rejects(engine()(viewer,id,draft),/access denied/);
  await assert.rejects(engine()(warehouse,id,draft),/access denied/);
  await assert.rejects(engine()(admin,id,{...draft,shopifyCategoryId:"gid://shopify/TaxonomyCategory/unknown"}),/taxonomy/);
  await assert.rejects(engine()(admin,id,{...draft,variants:[{...base,barcode:{mode:"automatic"}},base,base,base]}),/3C/);
  assert.equal((await engine()(admin,id,draft)).progress.variants.total,4);
  assert.equal((await engine()(warehouse,id)).progress,undefined);
  assert.equal((await engine()(admin,id,undefined,true)).progress.state,"waiting");
  assert.deepEqual(writes,{product:1,variant:0,file:0,attach:0});
  assert.equal((await engine()(admin,id)).progress.state,"waiting");
  assert.equal((await engine()(admin,id,undefined,true)).progress.variants.verified,0);
  await engine()(admin,id,undefined,true);
  const partial=await engine()(admin,id,undefined,true);
  assert.equal(partial.progress.state,"waiting");
  assert.equal(partial.progress.variants.verified,1);
  await pool.query("update public.profiles set role='warehouse' where id=$1",[admin]);
  await assert.rejects(engine()(admin,id,undefined,true),/access denied/);
  assert.deepEqual(Object.keys((await engine()(admin,id)).progress).sort(),["id","images","state","step","title","variants"]);
  await pool.query("update public.profiles set role='admin' where id=$1",[admin]);
  let reply;
  for(let step=0;step<14;step++){reply=await engine()(admin,id,undefined,true);if(reply.result)break;}
  const result=reply.result;
  assert.equal(result.variants.length,4);
  assert.equal(result.variants[0].costMinor,850);
  await pool.query("update public.profiles set role='warehouse' where id=$1",[admin]);
  assert.equal((await engine()(admin,id)).result.variants[0].costMinor,undefined);
  await pool.query("update public.profiles set role='admin' where id=$1",[admin]);
  assert.deepEqual(writes,{product:1,variant:4,file:2,attach:2});
  assert.match(result.variants[0].sku,/^VK-SKU-\d{6}$/);
  assert.equal(result.variants[1].sku,sku);
  assert.deepEqual((await engine()(admin,id,draft)).result,result);
  await assert.rejects(engine()(admin,id,{...draft,vendor:"Annen"}),/already in use/);
  const opened=await fullRegistrationVariant(admin,id,result.variants[0].id);
  assert.equal(opened.details.description,draft.description);
  assert.deepEqual(opened.details.images,images);
  assert.equal(opened.product.product_tags_observed,true);
  assert.deepEqual(opened.product.product_tags,draft.tags);
  assert.equal((await fullRegistrationVariant(admin,id,result.variants[0].id,code)).ok,true);
  const {rows:[group]}=await pool.query(`select count(*)::int variants,count(distinct shopify_product_id)::int products
    from public.products where id=any($1::uuid[])`,[result.variants.map(value=>value.id)]);
  assert.deepEqual(group,{variants:4,products:1});
  const absentId=randomUUID();
  const absent=fullRegistrationJournal(pool,{...provider,async createProduct(){throw Error("No response and no observation");}});
  await absent(admin,absentId,{...draft,title:"Uavklart",images:[],variants:[base,base,base,base]});
  assert.equal((await absent(admin,absentId,undefined,true)).progress.state,"waiting");
  assert.equal((await engine()(admin,absentId,undefined,true)).progress.state,"waiting");
  assert.equal(writes.product,1);
  await pool.query("insert into public.products(product_name,active,barcode_values) values('Inaktiv konflikt 4E',false,array[$1])",[code]);
  assert.equal((await fullRegistrationVariant(admin,id,result.variants[0].id,code)).ok,false);
  assert.deepEqual(await snapshot(),before);
  console.log("PASS: durable product + partial variants + media, lost responses, role reduction, categories, stock, no duplicate mutations");
} finally {await pool.end();}
