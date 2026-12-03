import "server-only";
import type { Pool } from "pg";
import type { ObservedRegistration } from "./engine.ts";
import { variantName, type FullInput } from "./full-registration.ts";
import { type FullProvider } from "./full-provider.ts";
import { simulatedShopify } from "./quick-workspace.ts";

export const localCategories = [
  { id:"gid://shopify/TaxonomyCategory/aa", name:"Apparel & Accessories (simulert)" },
  { id:"gid://shopify/TaxonomyCategory/ha", name:"Home & Garden (simulert)" },
];

export function fullSimulator(db: Pool): FullProvider {
  async function get<T>(id: string, step: string) {
    return (await db.query<{observation:T}>("select observation from private.full_registration_simulator where run_id=$1 and step=$2",
      [id,step])).rows[0]?.observation ?? null;
  }
  async function save(id: string, step: string, observation: object) {
    await db.query("insert into private.full_registration_simulator(run_id,step,observation) values($1,$2,$3::jsonb)",
      [id,step,JSON.stringify(observation)]);
  }
  async function next() {
    return (await db.query<{id:string}>("select 80000000000000 + nextval('private.quick_registration_simulator_seq') as id")).rows[0].id;
  }
  const parent = async (id: string) => (await db.query<{run_id:string}>(
    "select run_id from private.full_registration_simulator where step='product' and observation->>'id'=$1",
    [id])).rows[0]?.run_id;
  return {
    register: simulatedShopify(db).register,
    async category(id) { return localCategories.find(value => value.id === id)?.name ?? null; },
    findProduct: id => get(id,"product"),
    async createProduct(id) { await save(id,"product",{id:"gid://shopify/Product/" + await next(), registrationId:id}); },
    async findVariant(product, values) {
      const id=await parent(product);
      return id ? get(id,"variant:"+variantName(values)) : null;
    },
    async writeVariant(product,values,spec:FullInput,index,sku) {
      const id=await parent(product);
      if (!id) throw new Error("Missing simulated parent");
      const variant=spec.variants[index];
      const n=await next();
      const {rows:[anchor]}=await db.query<{job_id:string}>(
        "select job_id from private.full_registration_variant_keys where run_id=$1 and ordinal=$2", [id,index]);
      const record:ObservedRegistration = {registrationId:id,productId:product,variantId:"gid://shopify/ProductVariant/"+n,
        inventoryItemId:"gid://shopify/InventoryItem/"+n,title:spec.title,status:"ACTIVE",variantCount:spec.variants.length,
        currency:"NOK",tags:spec.tags,sku,barcodes:variant.barcode.mode==="manufacturer"?[variant.barcode.value]:[],
        price:(variant.priceMinor/100).toFixed(2),taxable:variant.taxable ?? true,
        cost:variant.costMinor===undefined?null:(variant.costMinor/100).toFixed(2),onlineStoreUrl:null};
      const client=await db.connect();
      try {
        await client.query("begin");
        await client.query("insert into private.full_registration_simulator(run_id,step,observation) values($1,$2,$3::jsonb)",
          [id,"variant:"+variantName(values),JSON.stringify(record)]);
        await client.query("insert into private.quick_registration_simulator(registration_id,observation) values($1,$2::jsonb)",
          [anchor.job_id,JSON.stringify(record)]);
        await client.query("commit");
      } catch(error) { await client.query("rollback"); throw error; } finally {client.release();}
    },
    async findImage(product,file) {
      const image=await get<{id:string;status:"ready"}>(file.id,"file");
      return image && {...image,attached:!!await get(file.id,"attach:"+product)};
    },
    async createImage(file) { await save(file.id,"file",{id:"gid://shopify/MediaImage/"+await next(),status:"ready"}); },
    async attachImage(product,image) {
      const {rows:[row]}=await db.query<{run_id:string}>("select run_id from private.full_registration_simulator where step='file' and observation->>'id'=$1",[image]);
      await save(row.run_id,"attach:"+product,{});
    },
  };
}
