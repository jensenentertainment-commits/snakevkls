import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { registrationStore } from "../../lib/product-registration/store.ts";
import { shopifyRegistrationProvider } from "../../lib/product-registration/shopify.ts";

const database = "snake_phase4b_test";
if (process.argv[2] !== "--disposable-local-database") throw new Error("Explicit disposable local target required");
const pool = new pg.Pool({ host: "127.0.0.1", port: 55443, user: "postgres", database });
const registration = randomUUID();
const gid = "gid://shopify/Product/101";
const variantGid = "gid://shopify/ProductVariant/102";
let remote = null;
let writes = 0;
let lookupMissing = false;
let windowOpen = false;

const provider = shopifyRegistrationProvider({
  async read(query, vars) {
    if (query.includes("RegistrationHandle")) return { productByIdentifier: lookupMissing && remote ? { id: gid } : null };
    if (query.includes("RegistrationLookup")) return {
      shop: { currencyCode: "NOK" },
      productByIdentifier: lookupMissing || vars.identifier.customId.value !== registration ? null : remote,
    };
    const archived = vars.filter.endsWith(":archived");
    if (query.includes("productsCount")) return { productsCount: { count: archived ? 1 : 0, precision: "EXACT" } };
    assert.match(query, /id sku product/);
    return { productVariants: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: archived ? [{
      id: "gid://shopify/ProductVariant/52", sku: "VK-SKU-000001",
      product: { id: "gid://shopify/Product/51", status: "ARCHIVED" },
      barcodes: { nodes: [{ value: "ARCHIVED-BC" }], pageInfo: { hasNextPage: false } },
    }] : [] } };
  },
  async verifyUnpublished(id) { assert.equal(id, gid); },
  async withExclusiveCatalogEdits(run) { assert.ok(windowOpen, "Catalog edit window closed"); await run(); },
  async mutate(query, vars) {
    assert.ok(windowOpen);
    writes++;
    if (query.includes("CreateSnakeProduct")) {
      assert.equal(writes, 1);
      assert.equal(vars.product.metafields[0].value, registration);
      assert.equal(vars.product.status, "ACTIVE");
      remote = { ...vars.product, id: gid, onlineStoreUrl: null, metafield: { value: registration, type: "id" },
        variantsCount: { count: 1, precision: "EXACT" },
        variants: { pageInfo: { hasNextPage: false }, nodes: [{ id: variantGid, sku: null, price: "0.00", taxable: true,
          inventoryItem: { id: "gid://shopify/InventoryItem/103", unitCost: null },
          barcodes: { nodes: [], pageInfo: { hasNextPage: false } } }] },
      };
    } else {
      assert.equal(writes, 2);
      assert.equal(vars.id, gid);
      assert.deepEqual(vars.variants, [{ id: variantGid, price: "19.90", sku: "VK-SKU-000002",
        taxable: false, inventoryItem: { cost: "4.00" }, barcodes: [{ value: "00042" }] }]);
      const row = remote.variants.nodes[0];
      Object.assign(row, { sku: vars.variants[0].sku, price: vars.variants[0].price, taxable: false });
      row.inventoryItem.unitCost = { amount: "4.00", currencyCode: "NOK" };
      row.barcodes.nodes = [{ value: "00042" }];
    }
    throw new Error("Simulated loss after Shopify processed the request");
  },
});

const input = {
  title: "Disposable registration", priceMinor: 1990, tags: ["test"], taxable: false,
  sku: { mode: "automatic" }, barcode: { mode: "manufacturer", value: "00042" }, costMinor: 400,
};
const inventory = async () => (await pool.query(`select
  (select md5(coalesce(string_agg(to_jsonb(i)::text,'' order by i.id),'')) from public.inventory i) as inventory,
  (select md5(coalesce(string_agg(to_jsonb(l)::text,'' order by l.id),'')) from public.locations l) as locations,
  (select md5(coalesce(string_agg(to_jsonb(m)::text,'' order by m.id),'')) from public.stock_movements m) as movements`)).rows[0];

try {
  await pool.query("select private.guard_product_registration_v1()");
  const before = await inventory();
  const roles = ["admin", "warehouse", "user", "warehouse"];
  const actors = roles.map(() => randomUUID());
  const [admin, warehouse, user, other] = actors;
  for (let i = 0; i < roles.length; i++) {
    await pool.query("insert into auth.users(id) values($1)", [actors[i]]);
    await pool.query(`insert into public.profiles(id,role,active) values($1,$2,true)
      on conflict(id) do update set role=excluded.role,active=true`, [actors[i], roles[i]]);
  }
  const forbidden = await pool.query(`select
    has_table_privilege('service_role','private.product_registration_jobs','select') or
    has_table_privilege('authenticated','private.product_registration_jobs','select') or
    has_function_privilege('anon','private.reserve_registration_sku_v1(uuid,text,text,text[])','execute') as allowed`);
  assert.equal(forbidden.rows[0].allowed, false);
  let store = registrationStore(pool, provider);
  await assert.rejects(store.submit(user, randomUUID(), input), /access denied/);
  await assert.rejects(store.submit(warehouse, randomUUID(), input), /access denied/);
  await assert.rejects(store.submit(admin, randomUUID(), { ...input, barcode: { mode: "automatic" } }), /enabled 3C/);
  await assert.rejects(store.submit(admin, randomUUID(), { ...input, barcode: { mode: "manufacturer", value: "ARCHIVED-BC" } }), /exists/);
  const first = await store.submit(admin, registration, input);
  assert.equal(first.sku, "VK-SKU-000002");
  assert.equal(first.specification.costMinor, 400);
  assert.equal((await store.submit(admin, registration, input)).id, first.id);
  const aborted = await pool.connect();
  try {
    await aborted.query("begin");
    assert.equal(Number((await aborted.query("select nextval('private.product_registration_sku_seq') as n")).rows[0].n), 3);
  } finally {
    await aborted.query("rollback");
    aborted.release();
  }
  assert.equal((await store.submit(warehouse, randomUUID(), { ...input, costMinor: undefined, barcode: { mode: "none" } })).sku,
    "VK-SKU-000004");
  await assert.rejects(store.submit(admin, registration, { ...input, priceMinor: 2000 }), /different request/);
  assert.equal(await store.get(other, registration), null);
  const noCost = { ...input, costMinor: undefined, sku: { mode: "manual", value: " Unique-sku " } };
  const manualResults = await Promise.allSettled([
    store.submit(warehouse, randomUUID(), noCost),
    store.submit(other, randomUUID(), { ...noCost, sku: { mode: "manual", value: "unique-SKU" } }),
  ]);
  assert.equal(manualResults.filter(result => result.status === "fulfilled").length, 1);
  await assert.rejects(store.submit(other, randomUUID(), noCost), /already in use/);
  const step = () => store.advance(admin, registration);
  await assert.rejects(step(), /window closed/);
  assert.equal(writes, 0);
  windowOpen = true;
  await assert.rejects(step(), /requires reconciliation/);
  store = registrationStore(pool, provider);
  lookupMissing = true;
  await assert.rejects(step(), /needs reconciliation/);
  assert.equal((await store.get(admin, registration)).state, "creating");
  assert.equal(writes, 1);
  lookupMissing = false;
  assert.equal((await step()).state, "created");
  await assert.rejects(step(), /requires reconciliation/);
  assert.equal((await step()).state, "configured");

  // Simulate ordinary catalog sync winning the race before the targeted import.
  const existing = process.argv.includes("--existing-catalog") ? (await pool.query(`insert into public.products(
    sku,product_name,shopify_product_id,shopify_variant_id,shopify_inventory_item_id,shopify_status,
    shopify_price_minor,shopify_price_currency,barcode_values,barcode_coverage,product_tags,product_tags_observed)
    values('VK-SKU-000002',$1,$2,$3,'gid://shopify/InventoryItem/103','ACTIVE',1990,'NOK',
    array['00042'],'complete',array['test'],true) returning id`, [input.title, gid, variantGid])).rows[0] : null;
  const finished = await step();
  assert.equal(finished.state, "synced");
  assert.ok(finished.localProductId);
  if (existing) assert.equal(finished.localProductId, existing.id);
  const catalog = (await pool.query("select id,sku,barcode_values from public.products where shopify_variant_id=$1", [variantGid])).rows;
  assert.deepEqual(catalog, [{ id: finished.localProductId, sku: "VK-SKU-000002", barcode_values: ["00042"] }]);
  assert.deepEqual(finished.events.map(event => event.state), ["queued","creating","created","configuring","configured","synced"]);
  assert.equal((await step()).state, "synced");
  assert.equal(writes, 2);
  await pool.query("update public.profiles set role='warehouse' where id=$1", [admin]);
  assert.equal("costMinor" in (await store.get(admin, registration)).specification, false);
  assert.deepEqual(await inventory(), before);
  console.log("PASS: SKU reservation, idempotency, actor/cost isolation, safe readback, catalog identity and unchanged inventory");
} finally {
  await pool.end();
}
