import { test } from "node:test";
import assert from "node:assert/strict";
import { code128, code128FitsLabel, CODE128_MODULE_MM } from "../lib/labels/code128.ts";
import { productLabelSheets } from "../lib/labels/product-labels.ts";
import { a4Layout } from "../lib/labels/a4.ts";
import { previewBarcodeCandidates } from "../lib/inventory/barcode-reservation-preview.ts";
import { productQuery } from "../lib/inventory/product-query.ts";
import { catalogQuery, type ShopifyVariantNode } from "../lib/shopify/catalog-sync.ts";
import { readCatalogMetadata } from "../lib/shopify/catalog-source.ts";

test("2026-10 reads complete raw barcode lists and arbitrary tags; legacy reads one raw value", () => {
  const variant = {
    barcode: "0009",
    barcodes: { nodes: [{ value: "0009" }, { value: "  A#Ø " }, { value: "" }], pageInfo: { hasNextPage: false } },
    product: { tags: ["lagersalg", "b2b", "Eget sortiment"] },
  } as ShopifyVariantNode;
  assert.match(catalogQuery("2026-10"), /barcodes\(first: 20\).*nodes.*value/);
  assert.match(catalogQuery("2026-04"), /\n\s+barcode\n/);
  assert.match(catalogQuery("2026-04"), /\n\s+tags\n/);
  assert.deepEqual(readCatalogMetadata(variant, "2026-10"), {
    barcodeValues: ["0009", "  A#Ø ", ""], barcodeCoverage: "complete", productTags: variant.product.tags,
  });
  assert.deepEqual(readCatalogMetadata(variant, "2026-04").barcodeValues, ["0009"]);
  assert.deepEqual(readCatalogMetadata({ ...variant, barcode: null }, "2026-04").barcodeValues, []);
  assert.throws(() => readCatalogMetadata({ ...variant, barcodes: undefined }, "2026-10"));
  variant.barcodes!.pageInfo.hasNextPage = true;
  assert.throws(() => readCatalogMetadata(variant, "2026-10"));
});

test("scan parameters preserve raw case, whitespace, leading zeros and URL-special values", () => {
  const query = productQuery(new URLSearchParams({ barcode: " 001+%# ", tag: "lagersalg", barcodeStatus: "duplicate", page: "3" }));
  assert.equal(query.barcode_query, " 001+%# ");
  assert.equal(query.tag_filter, "lagersalg");
  assert.equal(query.barcode_filter, "duplicate");
  assert.equal(query.page_number, 3);
  assert.equal(productQuery(new URLSearchParams({ barcodeStatus: "unknown" })).barcode_filter, "unknown");
  assert.throws(() => productQuery(new URLSearchParams({ barcodeStatus: "invalid" })));
});

test("Code 128 emits reference bars, quiet zones and physical width", () => {
  const symbol = code128("001234")!;
  // Code set C: start, 00, 12, 34, checksum 25, stop.
  const reference = ["211232", "212222", "112232", "131123", "321122", "2331112"];
  const signal = Array<string>(symbol.modules).fill("0");
  for (const { x, width } of symbol.bars) signal.fill("1", x, x + width);
  const expected = reference.flatMap(pattern => Array.from(pattern, (run, index) => (index % 2 ? "0" : "1").repeat(Number(run))));
  assert.equal(signal.join(""), "0".repeat(10) + expected.join("") + "0".repeat(10));
  assert.equal(symbol.widthMm, symbol.modules * CODE128_MODULE_MM);
  assert.equal(code128("Ø000"), null);
  assert.equal(code128("ABC\n"), null);
  assert.equal(code128(" "), null);
  assert.ok(code128(" A# +0 "));
});

test("copies are individual and fill A4 sheets or one rullfelt per copy", () => {
  const first = { code: "001", copies: 1 };
  const second = { code: "A-2", copies: 2 };
  const invalid = { code: "A-3", copies: 0 };
  const layout = a4Layout(80, 40)!;
  assert.deepEqual(productLabelSheets([first, second, invalid], layout.capacity), [[first, second, second]]);
  assert.deepEqual(productLabelSheets([first, second], 1), [[first], [second], [second]]);
});

test("reservation preview checks active variants, raw catalog codes and the private ledger", () => {
  const variants = [
    { id: "active", active: true, barcodeValues: [] },
    { id: "other", active: true, barcodeValues: [] },
    { id: "inactive", active: false, barcodeValues: ["0009"] },
  ];
  const reserved = new Set(["already-reserved"]);
  assert.deepEqual(previewBarcodeCandidates(variants, [
    { productId: "active", code: "0009" }, { productId: "other", code: "free" },
  ], reserved).map(item => item.available), [false, true]);
  assert.deepEqual(previewBarcodeCandidates(variants, [
    { productId: "active", code: "already-reserved" }, { productId: "other", code: "already-reserved" },
    { productId: "inactive", code: "free" },
  ], reserved).map(item => item.available), [false, false, false]);
});

test("label width accommodates the full symbol and margins without shrinking the barcode", () => {
  const symbol = code128("A".repeat(25))!;
  assert.equal(code128FitsLabel(symbol, 62), false);
  assert.equal(code128FitsLabel(symbol, 120), true);
  assert.equal(code128FitsLabel(code128("Ø-SPECIAL"), 102), false);
});
