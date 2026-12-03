import type { RegistrationInput, RegistrationState } from "./engine";

export const QUICK_REGISTRATION_LIMIT = 50;
export type Defaults = { price: string; tax: string; tags: string; sku: "none" | "automatic"; barcode: "none" | "automatic" };
export type QuickLine = {
  title: string; code: string; price?: string; tax?: string; tags?: string;
  skuMode?: "none" | "manual" | "automatic"; sku: string;
  barcodeMode?: "none" | "automatic"; cost: string;
};
export type ReviewedLine = { index: number; input: RegistrationInput };
export type QuickResult = {
  index: number; input: RegistrationInput; status: RegistrationState | "waiting" | "failed";
  sku: string | null; productId: string | null; correctable: boolean; error: string | null;
};
export type QuickSession = { id: string; rows: QuickResult[] };
export const defaultValues: Defaults = { price: "", tax: "", tags: "", sku: "none", barcode: "none" };
export const emptyLine = (): QuickLine => ({ title: "", code: "", sku: "", cost: "" });

function minor(value: string) {
  if (!/^\d{1,8}([.,]\d{1,2})?$/.test(value.trim())) throw new Error("Bruk en gyldig pris i NOK.");
  const [whole, fraction = ""] = value.trim().replace(",", ".").split(".");
  return Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
}

export function resolveQuickLine(line: QuickLine, defaults: Defaults, canReadCost: boolean): RegistrationInput {
  if (!line.title.trim()) throw new Error("Skriv inn produktnavn.");
  const priceMinor = minor(line.price ?? defaults.price);
  const choice = line.skuMode ?? defaults.sku;
  if (choice === "manual" && !line.sku.trim()) throw new Error("Skriv inn manuell SKU.");
  const tax = line.tax ?? defaults.tax;
  const barcode = line.code.trim() ? { mode: "manufacturer" as const, value: line.code }
    : { mode: line.barcodeMode ?? defaults.barcode };
  if (barcode.mode === "automatic") throw new Error("Automatisk strekkode er sperret i 3C.");
  return {
    title: line.title.trim(),
    priceMinor,
    sku: choice === "manual" ? { mode: choice, value: line.sku } : { mode: choice },
    barcode,
    tags: (line.tags ?? defaults.tags).split(",").map(tag => tag.trim()).filter(Boolean),
    ...(tax ? { taxable: tax === "yes" } : {}),
    ...(canReadCost && line.cost.trim() ? { costMinor: minor(line.cost) } : {}),
  };
}

export function quickLineForCorrection(input: RegistrationInput): QuickLine {
  return {
    title: input.title, code: input.barcode.mode === "manufacturer" ? input.barcode.value : "",
    price: (input.priceMinor / 100).toFixed(2),
    tax: input.taxable === undefined ? "" : input.taxable ? "yes" : "no",
    tags: input.tags.join(", "), skuMode: input.sku.mode,
    sku: input.sku.mode === "manual" ? input.sku.value : "", barcodeMode: "none",
    cost: input.costMinor === undefined ? "" : (input.costMinor / 100).toFixed(2),
  };
}
