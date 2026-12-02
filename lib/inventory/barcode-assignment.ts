import { createHash } from "node:crypto";

export type AssignmentVariant = {
  id: string;
  shopifyVariantId: string;
  active: boolean;
  barcodeCoverage: "complete" | "legacy" | null;
  barcodeValues: readonly string[];
};
export type AssignmentItem = { productId: string; shopifyVariantId: string; code: string };
export type AssignmentScope = { type: "selected"; ids: readonly string[] } | { type: "all-confirmed-missing" };
type Snapshot = { complete: boolean; observedAt: number; codes: ReadonlySet<string> };

export const LAST_INTERNAL_BARCODE = 999_999;

export function internalBarcode(sequence: number) {
  if (!Number.isInteger(sequence) || sequence < 1 || sequence > LAST_INTERNAL_BARCODE) {
    throw new Error("Internal Code 128 series exhausted or invalid");
  }
  return "VK" + String(sequence).padStart(6, "0");
}

export function planBarcodeAssignment(input: {
  scope: AssignmentScope;
  variants: readonly AssignmentVariant[];
  shopify: Snapshot;
  reservedCodes: ReadonlySet<string>;
  candidate?: (sequence: number) => string;
  now: number;
}) {
  if (!input.shopify.complete || !Number.isFinite(input.shopify.observedAt) ||
      input.shopify.observedAt > input.now || input.now - input.shopify.observedAt > 300_000) {
    throw new Error("A fresh all-status Shopify scan is required");
  }
  const selected = input.scope.type === "selected" ? new Set(input.scope.ids) : null;
  const skipped = new Set(selected);
  const busy = new Set([...input.shopify.codes, ...input.reservedCodes, ...input.variants.flatMap(v => v.barcodeValues)]);
  const items: AssignmentItem[] = [];
  const candidate = input.candidate ?? internalBarcode;
  let sequence = 0;
  if (!input.candidate) {
    for (const code of busy) {
      const match = /^VK([0-9]{6})$/i.exec(code.trim());
      if (match) sequence = Math.max(sequence, Number(match[1]));
    }
  }
  for (const variant of [...input.variants].sort((a,b) => a.id.localeCompare(b.id))) {
    if ((selected && !selected.has(variant.id)) || !variant.active || variant.barcodeCoverage !== "complete" ||
        variant.barcodeValues.length || !/^gid:\/\/shopify\/ProductVariant\/\d+$/.test(variant.shopifyVariantId)) continue;
    let code: string;
    do {
      if (++sequence > LAST_INTERNAL_BARCODE) throw new Error("Candidate namespace exhausted");
      code = candidate(sequence);
      if (!code || code !== code.trim()) throw new Error("Invalid candidate format output");
    } while (busy.has(code));
    busy.add(code);
    skipped.delete(variant.id);
    items.push({ productId: variant.id, shopifyVariantId: variant.shopifyVariantId, code });
  }
  return { items, skipped: [...skipped], confirmation: assignmentConfirmation(items) };
}

export function assignmentConfirmation(items: readonly AssignmentItem[]) {
  return createHash("sha256").update(JSON.stringify(items.map(item => [item.productId, item.shopifyVariantId, item.code]))).digest("hex");
}

export type AssignmentState = "reserved" | "error" | "writing" | "uncertain" | "conflict" | "synced";

export class AssignmentRejected extends Error {
  readonly outcome: "conflict" | "error";

  constructor(outcome: "conflict" | "error") {
    super("Shopify assignment was rejected before any update");
    this.outcome = outcome;
  }
}

export interface AssignmentStore {
  // Must atomically bind the operation to the full immutable plan and reserve all codes.
  confirm(operation: string, actor: string, items: readonly AssignmentItem[]): Promise<void>;
  // Claim only a reserved item or an expired writing/uncertain item. A current writer holds the lease.
  claim(operation: string, productId: string): Promise<{ lease: string; state: AssignmentState; item: AssignmentItem } | null>;
  // All writes are fenced by lease; synced must include the locally merged catalog observation in this transaction.
  record(lease: string, state: AssignmentState, observed?: readonly string[]): Promise<void>;
}

export interface BarcodeAssignmentProvider {
  read(variantId: string): Promise<{ complete: boolean; active: boolean; values: readonly string[] }>;
  findCode(code: string): Promise<readonly string[]>;
  // Provider must guarantee add-if-empty or an equivalent exclusive editing window.
  addIfEmpty(variantId: string, code: string): Promise<void>;
}

export async function confirmBarcodeAssignment(store: AssignmentStore, input: {
  operation: string; actor: string; items: readonly AssignmentItem[]; confirmation: string;
}) {
  if (!input.items.length || input.confirmation !== assignmentConfirmation(input.items) ||
      new Set(input.items.map(item => item.productId)).size !== input.items.length ||
      new Set(input.items.map(item => item.shopifyVariantId)).size !== input.items.length ||
      new Set(input.items.map(item => item.code)).size !== input.items.length) {
    throw new Error("Assignment preview is missing, ambiguous or changed");
  }
  await store.confirm(input.operation, input.actor, input.items);
}

export async function processBarcodeAssignment(
  store: AssignmentStore, provider: BarcodeAssignmentProvider, operation: string, productId: string,
): Promise<AssignmentState | "busy"> {
  const claim = await store.claim(operation, productId);
  if (!claim) return "busy";
  const { item, lease, state } = claim;
  if (state === "synced" || state === "conflict") return state;
  const mayWrite = state === "reserved" || state === "error";
  const finish = async (result: AssignmentState, values?: readonly string[]) => {
    await store.record(lease, result, values);
    return result;
  };
  let observation;
  try {
    observation = await provider.read(item.shopifyVariantId);
  } catch {
    return finish(mayWrite ? "error" : "uncertain");
  }
  if (!observation.complete) return finish(mayWrite ? "error" : "uncertain");
  if (!mayWrite) {
    // An unacknowledged write is reconciled by read. Never blindly submit it again.
    if (observation.values.includes(item.code)) return finish("synced", observation.values);
    return observation.values.length ? finish("conflict") : finish("uncertain");
  }
  if (!observation.active || observation.values.length) return finish("conflict");
  try {
    if ((await provider.findCode(item.code)).length) return finish("conflict");
  } catch {
    return finish("error");
  }
  await store.record(lease, "writing");
  try {
    await provider.addIfEmpty(item.shopifyVariantId, item.code);
  } catch (error) {
    return finish(error instanceof AssignmentRejected ? error.outcome : "uncertain");
  }
  try {
    const verified = await provider.read(item.shopifyVariantId);
    if (verified.complete && verified.values.includes(item.code)) return finish("synced", verified.values);
  } catch {
    return finish("uncertain");
  }
  return finish("uncertain");
}

export async function processBarcodeBatch(
  store: AssignmentStore, provider: BarcodeAssignmentProvider, operation: string,
  productIds: readonly string[],
) {
  if (productIds.length > 100) throw new Error("Process at most 100 variants per batch step");
  const results = [];
  for (const productId of new Set(productIds)) {
    try {
      results.push({ productId, state: await processBarcodeAssignment(store, provider, operation, productId) });
    } catch {
      results.push({ productId, state: "review" as const });
    }
  }
  return results;
}
