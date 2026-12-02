import assert from "node:assert/strict";
import test from "node:test";
import {
  AssignmentRejected, internalBarcode, planBarcodeAssignment, confirmBarcodeAssignment, processBarcodeAssignment, processBarcodeBatch,
  type AssignmentItem, type AssignmentState, type AssignmentStore, type BarcodeAssignmentProvider,
} from "../lib/inventory/barcode-assignment.ts";

const active = (n: number) => ({
  id: "variant-" + n, shopifyVariantId: "gid://shopify/ProductVariant/" + n,
  active: true, barcodeCoverage: "complete" as const, barcodeValues: [] as string[],
});

test("Code 128 assignment starts at VK000001 and advances past catalog and reservation codes", () => {
  const input = {
    variants: [active(1), active(2)],
    scope: { type: "all-confirmed-missing" as const },
    shopify: { complete: true, observedAt: 90, codes: new Set<string>() },
    reservedCodes: new Set<string>(),
    now: 100,
  };
  assert.deepEqual(planBarcodeAssignment(input).items.map(item => item.code), ["VK000001", "VK000002"]);
  input.shopify.codes.add(" vk000009 ");
  input.reservedCodes.add("VK000011");
  assert.deepEqual(planBarcodeAssignment(input).items.map(item => item.code), ["VK000012", "VK000013"]);
  input.reservedCodes.add("VK999999");
  assert.throws(() => planBarcodeAssignment(input), /exhausted/);
  assert.throws(() => internalBarcode(0), /invalid/);
});

test("full register includes a code on an archived variant outside Snake and rejects partial barcode lists", async () => {
  const { scanShopifyBarcodeRegister } = await import("../lib/shopify/barcode-register.ts");
  let partial = false;
  const request = async (query: string, variables: Record<string, string | null>) => {
    const archived = variables.filter?.endsWith(":archived");
    return query.includes("productsCount")
      ? { productsCount: { count: archived ? 1 : 0, precision: "EXACT" } }
      : { productVariants: {
        pageInfo: { hasNextPage: false, endCursor: null },
        nodes: archived ? [{ id: "gid://shopify/ProductVariant/99", product: {
          id: "gid://shopify/Product/99", status: "ARCHIVED",
        }, barcodes: { nodes: [{ value: " vk000041 " }], pageInfo: { hasNextPage: partial } } }] : [],
      } };
  };
  assert.deepEqual((await scanShopifyBarcodeRegister(request)).owners.get("VK000041"), ["gid://shopify/ProductVariant/99"]);
  partial = true;
  await assert.rejects(scanShopifyBarcodeRegister(request), /Incomplete/);
});

test("plan covers subclasses and excludes unknown, inactive and existing codes", () => {
  const input = {
    variants: [active(1), active(2), { ...active(3), barcodeCoverage: null },
      { ...active(4), active: false }, { ...active(5), barcodeValues: ["maker"] }],
    shopify: { complete: true, observedAt: 90, codes: new Set(["fixture-1"]) },
    reservedCodes: new Set(["fixture-2"]), candidate: (n: number) => "fixture-" + n, now: 100,
  };
  const all = planBarcodeAssignment({ ...input, scope: { type: "all-confirmed-missing" } });
  assert.deepEqual(all.items.map(item => item.code), ["fixture-3","fixture-4"]);
  const selected = planBarcodeAssignment({ ...input, scope: { type: "selected", ids: ["variant-2","variant-3"] } });
  assert.deepEqual(selected.items.map(item => item.productId), ["variant-2"]);
  assert.deepEqual(selected.skipped, ["variant-3"]);
  assert.throws(() => planBarcodeAssignment({ ...input, now: 400_000, scope: { type: "all-confirmed-missing" } }));
});

function fixture(items: AssignmentItem[]) {
  const history: { state: AssignmentState; observed?: readonly string[] }[] = [];
  const rows = new Map(items.map(item => [item.productId, { item, state: "reserved" as AssignmentState, claimed: false }]));
  const store: AssignmentStore = {
    confirm: async () => {},
    claim: async (_operation, id) => {
      const row = rows.get(id);
      if (!row || row.claimed) return null;
      row.claimed = true;
      return { item: row.item, state: row.state, lease: id };
    },
    record: async (id, state, observed) => {
      const row = rows.get(id)!;
      row.state = state;
      row.claimed = state === "writing";
      history.push({ state, observed });
    },
  };
  return { store, history };
}

test("changed confirmation never reserves anything", async () => {
  const plan = planBarcodeAssignment({ variants: [active(1)], scope: {type:"all-confirmed-missing"},
    shopify: {complete:true,observedAt:0,codes:new Set()}, reservedCodes:new Set(), candidate:()=> "fixture", now:1 });
  let confirmed = false;
  const { store } = fixture(plan.items);
  store.confirm = async () => { confirmed = true; };
  await assert.rejects(confirmBarcodeAssignment(store,{operation:"op",actor:"admin",items:plan.items,confirmation:"wrong"}));
  assert.equal(confirmed,false);
  await confirmBarcodeAssignment(store,{operation:"op",actor:"admin",...plan});
  assert.equal(confirmed,true);
});

test("lost response is reconciled by read and a competing worker cannot write", async () => {
  const variant = active(1);
  const item = { productId: variant.id, shopifyVariantId: variant.shopifyVariantId, code: "fixture" };
  const { store, history } = fixture([item]);
  let writes = 0;
  const provider: BarcodeAssignmentProvider = {
    read: async () => ({ complete: true, active: true, values: variant.barcodeValues }),
    findCode: async () => [],
    addIfEmpty: async (_id, code) => { writes++; variant.barcodeValues.push(code); throw new Error("lost response"); },
  };
  const first = await Promise.all([
    processBarcodeAssignment(store,provider,"op",item.productId),
    processBarcodeAssignment(store,provider,"op",item.productId),
  ]);
  assert.deepEqual(first, ["uncertain","busy"]);
  assert.equal(await processBarcodeAssignment(store,provider,"op",item.productId),"synced");
  assert.deepEqual(history.at(-1), { state:"synced", observed:["fixture"] });
  assert.equal(writes,1);
});

test("batch preserves existing codes and reports partial progress", async () => {
  const variants = [active(1), active(2)];
  variants[1].barcodeValues.push("manufacturer");
  const items = variants.map((variant,i) => ({ productId:variant.id, shopifyVariantId:variant.shopifyVariantId, code:"fixture-"+i }));
  const { store } = fixture(items);
  const provider: BarcodeAssignmentProvider = {
    read: async id => ({ complete: true, active: true, values: variants.find(v => v.shopifyVariantId === id)!.barcodeValues }),
    findCode: async () => [],
    addIfEmpty: async (id, code) => { variants.find(v => v.shopifyVariantId === id)!.barcodeValues.push(code); },
  };
  const results = await processBarcodeBatch(store,provider,"op",items.map(item => item.productId));
  assert.deepEqual(results.map(row => row.state), ["synced","conflict"]);
  assert.deepEqual(variants[1].barcodeValues, ["manufacturer"]);
});

test("only a definitive rejection is retryable; an empty readback never retries an ambiguous write", async () => {
  const variant = active(1);
  const item = { productId: variant.id, shopifyVariantId: variant.shopifyVariantId, code: "VK000001" };
  const { store } = fixture([item]);
  let writes = 0;
  const provider: BarcodeAssignmentProvider = {
    read: async () => ({ complete: true, active: true, values: variant.barcodeValues }),
    findCode: async () => [],
    addIfEmpty: async () => {
      if (++writes === 1) throw new AssignmentRejected("error");
      throw new Error("Transport lost");
    },
  };
  assert.equal(await processBarcodeAssignment(store, provider, "op", item.productId), "error");
  assert.equal(await processBarcodeAssignment(store, provider, "op", item.productId), "uncertain");
  assert.equal(await processBarcodeAssignment(store, provider, "op", item.productId), "uncertain");
  variant.barcodeValues.push("manufacturer");
  assert.equal(await processBarcodeAssignment(store, provider, "op", item.productId), "conflict");
  assert.equal(writes, 2);
});

test("Shopify transport only writes inside a supplied edit window and rechecks existing codes", async () => {
  const { shopifyBarcodeAssignmentProvider } = await import("../lib/shopify/barcode-assignment-provider.ts");
  const id = active(1).shopifyVariantId;
  let values = ["manufacturer"];
  let inside = false;
  let writes = 0;
  const provider = shopifyBarcodeAssignmentProvider(async (operation, variables) => {
    if (operation.startsWith("query Read")) return {productVariant:{
      id,product:{id:"gid://shopify/Product/1",status:"ACTIVE"},
      barcodes:{nodes:values.map(value=>({value})),pageInfo:{hasNextPage:false}},
    }};
    if (operation.startsWith("query Find")) return {productVariants:{nodes:[],pageInfo:{hasNextPage:false}}};
    assert.ok(inside);
    assert.deepEqual(variables.variants,[{id,barcodes:[{value:"fixture"}]}]);
    writes++;
    return {productVariantsBulkUpdate:{productVariants:[{id}],userErrors:[]}};
  }, async run => { inside = true; try { await run(); } finally { inside = false; }});
  await assert.rejects(provider.addIfEmpty(id,"fixture"));
  assert.equal(writes,0);
  values=[];
  await provider.addIfEmpty(id,"fixture");
  assert.equal(writes,1);
});
