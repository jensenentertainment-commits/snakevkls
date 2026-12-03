import "server-only";
import { createHash } from "node:crypto";
import type { Pool } from "pg";
import { localRegistrationConfigured, registrationConfigured, registrationDatabase } from "./runtime.ts";
import type { ProductRow } from "@/app/components/products/types";
import { normalizeRegistration, normalizedSku, registrationIdPattern,
  type ObservedRegistration, type RegistrationInput, type RegistrationShopify, type RegistrationState } from "./engine.ts";
import { registrationStore, requireRegistrant } from "./store.ts";
import { QUICK_REGISTRATION_LIMIT, type QuickSession } from "./quick-registration.ts";

const sessionColumns = "l.line_index,l.job_id,l.specification,l.failure,j.state,j.sku,j.local_product_id";
type StoredLine = {
  line_index: number; job_id: string; specification: RegistrationInput; failure: string | null;
  state: RegistrationState | null; sku: string | null; local_product_id: string | null;
};

const money = (minor: number) => (minor / 100).toFixed(2);

// This simulator has no HTTP transport or Shopify credentials.
export function simulatedShopify(db: Pool): RegistrationShopify {
  return {
    async find(id) {
      const { rows } = await db.query<{ observation: ObservedRegistration }>(
        "select observation from private.quick_registration_simulator where registration_id=$1", [id]);
      return rows[0]?.observation ?? null;
    },
    async register() {
      const { rows } = await db.query<{ observation: ObservedRegistration }>(
        "select observation from private.quick_registration_simulator");
      const skuOwners = new Map<string, string[]>();
      const barcodeOwners = new Map<string, string[]>();
      for (const { observation } of rows) {
        if (observation.sku) {
          const sku = normalizedSku(observation.sku);
          skuOwners.set(sku, [...(skuOwners.get(sku) ?? []), observation.variantId]);
        }
        for (const code of observation.barcodes) {
          const lookup = code.trim().toUpperCase();
          barcodeOwners.set(lookup, [...(barcodeOwners.get(lookup) ?? []), observation.variantId]);
        }
      }
      return { skuOwners, barcodeOwners };
    },
    async create(job) {
      const n = (await db.query("select 80000000000000 + nextval('private.quick_registration_simulator_seq') as id")).rows[0].id;
      const observation: ObservedRegistration = {
        registrationId: job.id, productId: "gid://shopify/Product/" + n,
        variantId: "gid://shopify/ProductVariant/" + n, inventoryItemId: "gid://shopify/InventoryItem/" + n,
        title: job.specification.title, status: "ACTIVE", variantCount: 1, currency: "NOK",
        tags: job.specification.tags, sku: null, barcodes: [], price: "0.00", taxable: true,
        cost: null, onlineStoreUrl: null,
      };
      await db.query("insert into private.quick_registration_simulator(registration_id,observation) values($1,$2::jsonb)",
        [job.id, JSON.stringify(observation)]);
    },
    async configure(job) {
      const input = job.specification;
      const fields = {
        sku: job.sku, barcodes: input.barcode.mode === "manufacturer" ? [input.barcode.value] : [],
        price: money(input.priceMinor), taxable: input.taxable ?? true,
        cost: input.costMinor === undefined ? null : money(input.costMinor),
      };
      const { rowCount } = await db.query(`update private.quick_registration_simulator set observation=observation||$2::jsonb
        where registration_id=$1 and observation->>'variantId'=$3`, [job.id, JSON.stringify(fields), job.remoteVariantId]);
      if (rowCount !== 1) throw new Error("Simulator variant missing");
    },
    withExclusiveCatalogEdits: run => run(),
  };
}

type Action =
  | { type: "status"; id?: string }
  | { type: "start"; id: string; lines: RegistrationInput[] }
  | { type: "process"; id: string; index: number }
  | { type: "correct"; id: string; index: number; line: RegistrationInput }
  | { type: "product"; id: string; index: number }
  | { type: "validate-label"; id: string; index: number; code: string };

type WorkspaceIdentity = { id: string };
type Reply = { session: QuickSession | null; product?: ProductRow; ok?: boolean };

export async function quickWorkspace(actor: WorkspaceIdentity, action: Action, pilot?: {provider:RegistrationShopify;authorize:(session:string,index:number,line:RegistrationInput)=>void}): Promise<Reply> {
  if (!registrationConfigured() || !registrationIdPattern.test(actor.id)) throw new Error("Quick registration disabled");
  if (!localRegistrationConfigured() && action.type !== "status" && action.type !== "product" &&
      action.type !== "validate-label" && !pilot) throw new Error("Shopify transport required");
  const db = registrationDatabase();
  const client = await db.connect();
  let locked = false;
  let discard = false;
  try {
    await client.query("select private.guard_product_registration_v1()");
    const access = await requireRegistrant(client, actor.id);
    const validateLine = (line: RegistrationInput) => {
      if (!access.costWrite && line.costMinor !== undefined) throw new Error("Registration access denied");
      return normalizeRegistration(line);
    };
    let id = action.id;
    if (action.type === "start" || action.type === "process" || action.type === "correct") {
      locked = (await client.query("select pg_try_advisory_lock(hashtextextended('snake_quick_registration_workspace',0)) as locked")).rows[0]?.locked;
      if (!locked) throw new Error("Quick registration is busy");
    }
    if (action.type === "start") {
      if (!action.lines.length || action.lines.length > QUICK_REGISTRATION_LIMIT) throw new Error("Invalid line count");
      const lines = action.lines.map(validateLine);
      lines.forEach((line,index)=>pilot?.authorize(action.id,index,line));
      const skus = lines.flatMap(line => line.sku.mode === "manual" ? [normalizedSku(line.sku.value)] : []);
      const codes = lines.flatMap(line => line.barcode.mode === "manufacturer" ? [line.barcode.value.trim().toUpperCase()] : []);
      if (new Set(skus).size !== skus.length || new Set(codes).size !== codes.length) throw new Error("Repeated SKU or barcode");
      const hash = createHash("sha256").update(JSON.stringify(lines)).digest("hex");
      await client.query("begin");
      try {
        await requireRegistrant(client, actor.id, lines.some(line => line.costMinor !== undefined));
        const created = await client.query(`insert into private.quick_registration_sessions(id,actor_id,request_hash)
          values($1,$2,$3) on conflict(id) do nothing returning id`, [id, actor.id, hash]);
        if (created.rowCount === 1) {
          await client.query(`insert into private.quick_registration_lines(session_id,line_index,specification)
            select $1,ordinality-1,value from jsonb_array_elements($2::jsonb) with ordinality`, [id, JSON.stringify(lines)]);
        } else {
          const { rows } = await client.query("select request_hash from private.quick_registration_sessions where id=$1 and actor_id=$2",
            [id, actor.id]);
          if (rows[0]?.request_hash !== hash) throw new Error("Session confirmation differs");
        }
        await client.query("commit");
      } catch (error) {
        await client.query("rollback");
        throw error;
      }
    }
    if (!id) {
      id = (await client.query<{ id: string }>(
        "select id from private.quick_registration_sessions where actor_id=$1 order by created_at desc,id limit 1", [actor.id]
      )).rows[0]?.id;
    }
    if (!id) return { session: null };
    async function linesForSession() {
      return (await client.query<StoredLine>(`select ${sessionColumns}
        from private.quick_registration_sessions s join private.quick_registration_lines l on l.session_id=s.id
        left join private.product_registration_jobs j on j.id=l.job_id
        where s.id=$1 and s.actor_id=$2 order by l.line_index`, [id, actor.id])).rows;
    }

    if (action.type === "process" || action.type === "correct") {
      const line = (await linesForSession()).find(row => row.line_index === action.index);
      if (!line) throw new Error("Unknown registration line");
      if (action.type === "correct") {
        if (line.state || !line.failure) throw new Error("Existing jobs must be reconciled");
        const corrected = validateLine(action.line);
        pilot?.authorize(id,action.index,corrected);
        await requireRegistrant(client, actor.id, corrected.costMinor !== undefined || line.specification.costMinor !== undefined);
        await client.query(`update private.quick_registration_lines set specification=$3::jsonb,failure=null
          where session_id=$1 and line_index=$2`, [id, action.index, JSON.stringify(corrected)]);
      } else if (line.state !== "synced" && line.state !== "conflict" && (!line.failure || line.state)) {
        await requireRegistrant(client, actor.id, line.specification.costMinor !== undefined);
        pilot?.authorize(id,action.index,line.specification);
        const store = registrationStore(db, pilot?.provider ?? simulatedShopify(db));
        try {
          let job = line.state ? await store.get(actor.id, line.job_id) : await store.submit(actor.id, line.job_id, line.specification);
          for (let step = 0; job && step < 5 && job.state !== "synced" && job.state !== "conflict"; step++) {
            const previous: RegistrationState = job.state;
            job = await store.advance(actor.id, line.job_id);
            if (job?.state === previous) break;
          }
          const failure = job?.state === "synced" ? null :
            job?.state === "conflict" ? "Konflikt. Kontroller katalogen før videre behandling." :
              "Utfallet må avstemmes før linjen kan fullføres.";
          await client.query("update private.quick_registration_lines set failure=$3 where session_id=$1 and line_index=$2",
            [id, action.index, failure]);
        } catch (error) {
          const message = error instanceof Error ? error.message : "";
          const collision = /already in use|already exists/.test(message) ||
            (typeof error === "object" && error !== null && "code" in error && error.code === "23505");
          await client.query("update private.quick_registration_lines set failure=$3 where session_id=$1 and line_index=$2",
            [id, action.index, collision ? "SKU eller strekkode er allerede i bruk." : "Linjen kunne ikke fullføres. Kontroller status."]);
        }
      }
    }
    const { costRead } = await requireRegistrant(client, actor.id);
    const lines = await linesForSession();
    if (!lines.length) return { session: null };
    const session: QuickSession = { id, rows: lines.map(line => {
      const { costMinor, ...publicFields } = line.specification;
      return {
        index: line.line_index, input: costRead ? { ...publicFields, costMinor } : publicFields,
        status: line.state ?? (line.failure ? "failed" : "waiting"),
        sku: line.sku, productId: line.local_product_id, error: line.failure, correctable: !line.state && !!line.failure,
      };
    }) };
    if (action.type === "product" || action.type === "validate-label") {
      const line = session.rows.find(row => row.index === action.index && row.status === "synced");
      if (!line?.productId) return { session, ok: false };
      if (action.type === "validate-label") {
        const { rows } = await client.query("select public.validate_product_label_codes_v1($1::jsonb) as ok",
          [JSON.stringify([{ id: line.productId, code: action.code }])]);
        return { session, ok: rows[0]?.ok === true };
      }
      const { rows } = await client.query<ProductRow>(`select p.id,p.product_name,p.variant_name,p.sku,p.active,p.image_url,
        p.vendor,p.product_type,p.shopify_quantity,p.shopify_price_minor::float8,p.shopify_price_currency,p.barcode_values,
        p.barcode_coverage,array(select distinct code from unnest(p.barcode_values) code where exists(
          select from public.products other where other.id<>p.id and other.barcode_values @> array[code])) as shared_barcode_values,
        '[]'::jsonb as product_collections,'[]'::jsonb as inventory
        from public.products p where p.id=$1 and p.active`, [line.productId]);
      return { session, product: rows[0] };
    }
    return { session };
  } finally {
    try {
      if (locked) await client.query("select pg_advisory_unlock(hashtextextended('snake_quick_registration_workspace',0))");
    } catch { discard = true; }
    client.release(discard);
  }
}
