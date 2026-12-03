import assert from "node:assert/strict";
import test from "node:test";
import { defaultValues, emptyLine, quickLineForCorrection, resolveQuickLine } from "../lib/product-registration/quick-registration.ts";

test("changing defaults affects inherited fields but preserves per-line overrides and leading zeroes", () => {
  const draft = { ...emptyLine(), title: "Lampe", code: "001234", price: "12,90", tags: "",
    tax: "no", skuMode: "manual" as const, sku: "LAMPE-01", cost: "4,50" };
  const defaults = { ...defaultValues, price: "19,90", tags: "butikk, test", tax: "yes", sku: "automatic" as const };
  const first = resolveQuickLine(draft, defaults, true);
  const second = resolveQuickLine(draft, { ...defaults, price: "22,90", tags: "endrede tagger", tax: "" }, true);
  assert.deepEqual(first, second);
  assert.equal(first.priceMinor, 1290);
  assert.equal(first.costMinor, 450);
  assert.equal(first.taxable, false);
  assert.deepEqual(first.tags, []);
  assert.deepEqual(first.barcode, { mode: "manufacturer", value: "001234" });
  assert.equal("costMinor" in resolveQuickLine(draft, defaults, false), false);
  assert.deepEqual(resolveQuickLine(quickLineForCorrection(first), defaults, true), first);
  assert.equal(resolveQuickLine({ ...emptyLine(), title: "Lampe" }, defaults, false).priceMinor, 1990);
});

test("producer barcode wins over automatic selection, which remains blocked without a code", () => {
  const defaults = { ...defaultValues, price: "12", barcode: "automatic" as const };
  assert.throws(() => resolveQuickLine({ ...emptyLine(), title: "Lampe" }, defaults, false), /3C/);
  assert.equal(resolveQuickLine({ ...emptyLine(), title: "Lampe", code: "00003" }, defaults, false).barcode.mode, "manufacturer");
  assert.equal(resolveQuickLine({ ...emptyLine(), title: "Lampe", barcodeMode: "none" }, defaults, false).barcode.mode, "none");
  assert.throws(() => resolveQuickLine({ ...emptyLine(), title: "Lampe", price: "12.999" }, defaultValues, false), /pris/);
});
