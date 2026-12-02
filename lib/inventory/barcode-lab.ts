import { randomUUID } from "node:crypto";
import {
  confirmBarcodeAssignment, planBarcodeAssignment, processBarcodeBatch,
  type AssignmentItem, type AssignmentScope, type AssignmentState, type AssignmentStore, type BarcodeAssignmentProvider,
} from "./barcode-assignment.ts";

export { labVariants } from "./barcode-lab-variants.ts";
import { labVariants } from "./barcode-lab-variants.ts";

type LabState = AssignmentState | "failed";
type Entry = { item: AssignmentItem; state: LabState; lease: string | null };
type LabRun = {
  id: string; actor: string; plan: ReturnType<typeof planBarcodeAssignment>; confirmed: boolean; busy: boolean;
  rows: Map<string, Entry>; values: Map<string, string[]>;
  history: { productId: string; state: LabState; observedAt: string }[];
};

export function newBarcodeLabRun(actor: string, scope: AssignmentScope): LabRun {
  const values = new Map(labVariants.map(variant => [variant.id, [...variant.initial]] as [string, string[]]));
  const now = Date.now();
  const plan = planBarcodeAssignment({
    scope, now,
    variants: labVariants.map(row => ({ ...row, active: true, shopifyVariantId: gid(row.id), barcodeValues: row.initial })),
    shopify: { complete: true, observedAt: now, codes: new Set([...values.values()].flat()) },
    reservedCodes: new Set(),
  });
  return { id: randomUUID(), actor, plan, confirmed: false, busy: false, rows: new Map(), values, history: [] };
}

function gid(id: string) {
  return "gid://shopify/ProductVariant/" + id;
}

function event(run: LabRun, productId: string, state: LabState) {
  run.history.push({ productId, state, observedAt: new Date().toISOString() });
}

function store(run: LabRun): AssignmentStore {
  return {
    async confirm(operation, actor, items) {
      if (operation !== run.id || actor !== run.actor) throw new Error("Ugyldig økt");
      if (run.confirmed) return;
      for (const item of items) {
        run.rows.set(item.productId, { item, state: "reserved", lease: null });
        event(run,item.productId,"reserved");
      }
      run.confirmed = true;
    },
    async claim(_operation, productId) {
      const row = run.rows.get(productId);
      if (!row || row.lease || row.state === "failed") return null;
      if (productId === "6") throw new Error("Simulert behandlingsfeil");
      row.lease = randomUUID();
      return { item: row.item, state: row.state, lease: row.lease };
    },
    async record(lease, state) {
      const row = [...run.rows.values()].find(item => item.lease === lease);
      if (!row) throw new Error("Foreldet arbeidslease");
      row.state = state;
      if (state !== "writing") row.lease = null;
      event(run, row.item.productId, state);
    },
  };
}

function provider(run: LabRun): BarcodeAssignmentProvider {
  return {
    async read(variant) {
      const id = variant.split("/").at(-1)!;
      return { active: true, complete: true, values: run.values.get(id) ?? [] };
    },
    async findCode(code) {
      return [...run.values].filter(([, values]) => values.includes(code)).map(([id]) => gid(id));
    },
    async addIfEmpty(variant, code) {
      const id = variant.split("/").at(-1)!;
      const values = run.values.get(id);
      if (!values || values.length) throw new Error("Strekkode finnes allerede");
      values.push(code);
      if (id === "2") throw new Error("Simulert tapt svar");
    },
  };
}

export async function confirmBarcodeLab(run: LabRun, confirmation: string) {
  await confirmBarcodeAssignment(store(run), { operation: run.id, actor: run.actor, items: run.plan.items, confirmation });
  return describeBarcodeLab(run);
}

export async function stepBarcodeLab(run: LabRun) {
  if (!run.confirmed || run.busy) throw new Error("Bekreft oppdraget eller vent til pågående behandling er ferdig");
  run.busy = true;
  try {
    const row = [...run.rows.values()].find(item => item.state === "reserved" || item.state === "uncertain");
    if (row) {
      if (row.item.productId === "3" && row.state === "reserved") run.values.get("3")?.push("009999999999");
      const [result] = await processBarcodeBatch(store(run), provider(run), run.id, [row.item.productId]);
      if (result?.state === "review") {
        row.state = "failed";
        row.lease = null;
        event(run, row.item.productId, "failed");
      }
    }
    return describeBarcodeLab(run);
  } finally {
    run.busy = false;
  }
}

export function describeBarcodeLab(run: LabRun) {
  return {
    id: run.id, confirmed: run.confirmed, confirmation: run.plan.confirmation,
    skipped: run.plan.skipped, history: [...run.history],
    items: run.plan.items.map(item => ({
      ...item, state: run.rows.get(item.productId)?.state ?? "preview" as const,
    })),
  };
}
