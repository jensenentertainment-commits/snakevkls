import { createHash } from "node:crypto";
import { isPrintableBarcode } from "../labels/code128.ts";
import { parseShopifyMoneyToMinor } from "../shopify/catalog-sync.ts";

export type SkuChoice = { mode: "none" | "automatic" } | { mode: "manual"; value: string };
export type BarcodeChoice = { mode: "none" | "automatic" } | { mode: "manufacturer"; value: string };
export type RegistrationInput = {
  title: string;
  priceMinor: number;
  sku: SkuChoice;
  barcode: BarcodeChoice;
  tags: string[];
  taxable?: boolean;
  costMinor?: number;
};
export type RegistrationState = "queued" | "creating" | "created" | "configuring" | "configured" | "synced" | "conflict";
export type RegistrationJob = {
  id: string;
  state: RegistrationState;
  specification: RegistrationInput;
  sku: string | null;
  remoteProductId: string | null;
  remoteVariantId: string | null;
  localProductId: string | null;
};
export type ObservedRegistration = {
  registrationId: string;
  productId: string;
  variantId: string;
  inventoryItemId: string;
  title: string;
  status: string;
  variantCount: number;
  currency: string;
  tags: string[];
  sku: string | null;
  barcodes: string[];
  price: string;
  taxable: boolean;
  cost: string | null;
  onlineStoreUrl: string | null;
};
export type RegistrationRegister = {
  skuOwners: ReadonlyMap<string, readonly string[]>;
  barcodeOwners: ReadonlyMap<string, readonly string[]>;
};
export interface RegistrationShopify {
  find(id: string): Promise<ObservedRegistration | null>;
  register(): Promise<RegistrationRegister>;
  create(job: RegistrationJob): Promise<void>;
  configure(job: RegistrationJob): Promise<void>;
  withExclusiveCatalogEdits(run: () => Promise<void>): Promise<void>;
}
export interface RegistrationWork {
  job: RegistrationJob;
  change(state: RegistrationState, observed?: ObservedRegistration): Promise<void>;
  importVerified(observed: ObservedRegistration): Promise<void>;
}

export const registrationIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const normalizedSku = (value: string) => value.trim().toUpperCase();

export function normalizeRegistration(input: RegistrationInput): RegistrationInput {
  const title = input.title.trim();
  if (!title || title.length > 255 || !Number.isSafeInteger(input.priceMinor) || input.priceMinor < 0 ||
      (input.costMinor !== undefined && (!Number.isSafeInteger(input.costMinor) || input.costMinor < 0)) ||
      (input.taxable !== undefined && typeof input.taxable !== "boolean") ||
      !["none", "manual", "automatic"].includes(input.sku.mode) ||
      !["none", "manufacturer", "automatic"].includes(input.barcode.mode) ||
      input.tags.length > 30 || input.tags.some(tag => typeof tag !== "string" || tag.length > 100)) {
    throw new Error("Invalid registration details");
  }
  const sku = input.sku.mode === "manual" ? input.sku.value.trim() : "";
  if (input.sku.mode === "manual" && (!sku || sku.length > 64 || /[\u0000-\u001f\u007f]/.test(sku) ||
      normalizedSku(sku).startsWith("VK-SKU-"))) throw new Error("Invalid manual SKU");
  if (input.barcode.mode === "manufacturer" && (!isPrintableBarcode(input.barcode.value) ||
      /^VK\d{6}$/i.test(input.barcode.value.trim()))) throw new Error("Invalid manufacturer barcode");
  // Internal codes are issued only by 3C after the new variant exists in Snake.
  // 4B cannot reserve or write one while the 3C assignment path is closed.
  if (input.barcode.mode === "automatic") throw new Error("Automatic barcode assignment requires an enabled 3C workflow");
  return {
    title, priceMinor: input.priceMinor,
    sku: input.sku.mode === "manual" ? { mode: "manual", value: sku } : { mode: input.sku.mode },
    barcode: input.barcode.mode === "manufacturer"
      ? { mode: "manufacturer", value: input.barcode.value } : { mode: "none" },
    tags: [...new Set(input.tags.map(tag => tag.trim()).filter(Boolean))].sort(),
    taxable: input.taxable, costMinor: input.costMinor,
  };
}

export function registrationFingerprint(input: RegistrationInput) {
  return createHash("sha256").update(JSON.stringify(input)).digest("hex");
}

function matchesProduct(job: RegistrationJob, observed: ObservedRegistration) {
  return observed.registrationId === job.id && observed.title === job.specification.title &&
    observed.status === "ACTIVE" && observed.onlineStoreUrl === null && observed.variantCount === 1 &&
    observed.currency === "NOK" && /^gid:\/\/shopify\/Product\/\d+$/.test(observed.productId) &&
    /^gid:\/\/shopify\/ProductVariant\/\d+$/.test(observed.variantId) &&
    /^gid:\/\/shopify\/InventoryItem\/\d+$/.test(observed.inventoryItemId) &&
    (!job.remoteProductId || job.remoteProductId === observed.productId) &&
    (!job.remoteVariantId || job.remoteVariantId === observed.variantId) &&
    JSON.stringify([...observed.tags].sort()) === JSON.stringify(job.specification.tags);
}

function matchesVariant(job: RegistrationJob, observed: ObservedRegistration) {
  const { barcode, priceMinor, taxable, costMinor } = job.specification;
  const expected = barcode.mode === "manufacturer" ? [barcode.value] : [];
  return observed.sku === job.sku && JSON.stringify(observed.barcodes) === JSON.stringify(expected) &&
    parseShopifyMoneyToMinor(observed.price) === priceMinor &&
    (taxable === undefined || taxable === observed.taxable) &&
    (costMinor === undefined ? observed.cost === null :
      observed.cost !== null && parseShopifyMoneyToMinor(observed.cost) === costMinor);
}

export function checkRegistrationConflicts(register: RegistrationRegister, input: RegistrationInput,
  sku: string | null, ownVariant?: string) {
  const foreignOwner = (owners?: readonly string[]) => owners?.some(owner => owner !== ownVariant) ?? false;
  return (sku !== null && foreignOwner(register.skuOwners.get(normalizedSku(sku)))) ||
    (input.barcode.mode === "manufacturer" &&
      foreignOwner(register.barcodeOwners.get(input.barcode.value.trim().toUpperCase())));
}

export async function advanceRegistration(work: RegistrationWork, provider: RegistrationShopify): Promise<void> {
  const { job } = work;
  if (job.state === "synced" || job.state === "conflict") return;
  const observed = await provider.find(job.id);
  if (observed && !matchesProduct(job, observed)) return work.change("conflict");
  if (job.state === "queued") {
    if (observed) return work.change("conflict");
    await provider.withExclusiveCatalogEdits(async () => {
      if (await provider.find(job.id) || checkRegistrationConflicts(await provider.register(), job.specification, job.sku)) {
        await work.change("conflict");
        return;
      }
      await work.change("creating");
      await provider.create(job);
    });
    return;
  }
  if (!observed) return; // A missing readback never permits a second create or configure.
  if (job.state === "creating") return work.change("created", observed);
  if (job.state === "created") {
    await provider.withExclusiveCatalogEdits(async () => {
      const fresh = await provider.find(job.id);
      if (!fresh || !matchesProduct(job, fresh) || fresh.sku || fresh.barcodes.length ||
          fresh.cost !== null || parseShopifyMoneyToMinor(fresh.price) !== 0 ||
          checkRegistrationConflicts(await provider.register(), job.specification, job.sku, fresh.variantId)) {
        await work.change("conflict");
        return;
      }
      await work.change("configuring");
      await provider.configure(job);
    });
    return;
  }
  if (job.state === "configuring" && matchesVariant(job, observed)) return work.change("configured", observed);
  if (job.state === "configured") {
    if (!matchesVariant(job, observed)) return work.change("conflict");
    await work.importVerified(observed);
  }
}
