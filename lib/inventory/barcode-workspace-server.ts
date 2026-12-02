import "server-only";
import { randomUUID } from "node:crypto";
import { Pool, type PoolClient } from "pg";
import {
  assignmentConfirmation, confirmBarcodeAssignment, planBarcodeAssignment, processBarcodeAssignment,
  type AssignmentItem, type AssignmentVariant,
} from "./barcode-assignment.ts";
import { barcodeAssignmentStore } from "./barcode-assignment-store.ts";
import type { BarcodeWorkspace, WorkspaceAssignment } from "./barcode-workspace.ts";
import { createCatalogRequest } from "../shopify/catalog-source.ts";
import { scanShopifyBarcodeRegister } from "../shopify/barcode-register.ts";
import { shopifyBarcodeAssignmentProvider } from "../shopify/barcode-assignment-provider.ts";

const testDatabase = "snake_phase2a_test_barcode";
const productionShop = "245830-2.myshopify.com";
const registryLock = "snake_catalog_barcode_registry";
// Session lock covers Shopify I/O, separately from the transaction lock used by catalog and reservation SQL.
const assignmentLock = "snake_shopify_barcode_assignment_worker";
type Action = { action: "current" | "preview" | "confirm" | "step" | "labels";
  id?: string; ids?: string[]; all?: boolean; confirmation?: string };
type Preview = {
  id: string; plan: AssignmentItem[]; skipped: string[]; createdAt: string; confirmed: boolean; expired: boolean;
};
let pool: Pool | undefined;

function exclusiveWindowOpen() {
  const until = Date.parse(process.env.BARCODE_DEV_EXCLUSIVE_UNTIL ?? "");
  const remaining = until - Date.now();
  return remaining > 0 && remaining <= 30 * 60_000;
}

export function barcodeWorkspaceConfigured() {
  if (process.env.NODE_ENV !== "development" || !process.env.BARCODE_DEV_DATABASE_URL) return false;
  try {
    const url = new URL(process.env.BARCODE_DEV_DATABASE_URL);
    return ["postgres:", "postgresql:"].includes(url.protocol) && url.hostname === "127.0.0.1" &&
      url.pathname === "/" + testDatabase && !!url.port && !url.search && !url.hash;
  } catch {
    return false;
  }
}

async function shopify(write: boolean) {
  const shop = process.env.BARCODE_DEV_SHOP;
  const accessToken = process.env.BARCODE_DEV_TOKEN;
  if (!shop || shop === productionShop || !/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(shop) || !accessToken) {
    throw new Error("Development Shopify configuration required");
  }
  const apiVersion = "2026-10";
  const read = createCatalogRequest({
    shop, apiVersion, accessToken, deadlineMs: Date.now() + 90_000,
    fetch: async (url, options) => {
      if (!/^query\b/.test(JSON.parse(String(options?.body)).query.trim())) throw new Error("Read transport");
      const res = await fetch(url, { ...options, redirect: "error" });
      if (res.headers.get("x-shopify-api-version") !== apiVersion) throw new Error("Unexpected Shopify version");
      return res;
    },
  });
  const identity = await read(`query DevelopmentShop { shop { myshopifyDomain plan { partnerDevelopment } }
    currentAppInstallation { accessScopes { handle } } }`, {}) as {
      shop?: { myshopifyDomain: string; plan: { partnerDevelopment: boolean } };
      currentAppInstallation?: { accessScopes: { handle: string }[] };
    };
  if (identity.shop?.myshopifyDomain !== shop || identity.shop.plan.partnerDevelopment !== true ||
      (write && !identity.currentAppInstallation?.accessScopes.some(scope => scope.handle === "write_products"))) {
    throw new Error("Verified development shop and Shopify scopes required");
  }
  return {
    read,
    async mutate(query: string, variables: Record<string, unknown>) {
      if (!write || !exclusiveWindowOpen() || !/^mutation AssignBarcode\b/.test(query)) throw new Error("Mutation blocked");
      const fixture = process.env.BARCODE_DEV_FIXTURE_VARIANT;
      if (fixture && (!Array.isArray(variables.variants) || variables.variants.length !== 1 ||
        variables.variants[0]?.id !== fixture)) throw new Error("Variant is outside the approved test scope");
      const response = await fetch(`https://${shop}/admin/api/${apiVersion}/graphql.json`, {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(15_000),
        cache: "no-store", headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": accessToken },
        body: JSON.stringify({ query, variables }),
      });
      if (!response.ok || response.headers.get("x-shopify-api-version") !== apiVersion) throw new Error("Shopify write response uncertain");
      const payload = await response.json();
      if (payload.errors?.length || !payload.data) throw new Error("Shopify write response uncertain");
      return payload.data as unknown;
    },
  };
}

const previewSelection = `select p.id,p.plan,p.skipped,p.created_at as "createdAt",
    b.id is not null as confirmed,p.created_at < clock_timestamp()-interval '5 minutes' as expired
  from private.barcode_assignment_previews p left join private.barcode_assignment_batches b on b.id=p.id
  where p.actor_id=$1`;

async function getPreview(client: PoolClient, actor: string, id?: string) {
  const result = id
    ? await client.query<Preview>(previewSelection + " and p.id=$2", [actor, id])
    : await client.query<Preview>(previewSelection + " order by p.created_at desc,p.id limit 1", [actor]);
  return result.rows[0];
}

export async function barcodeWorkspace(actor: string, input: Action): Promise<BarcodeWorkspace> {
  if (!barcodeWorkspaceConfigured()) throw new Error("3C disabled");
  pool ??= new Pool({ connectionString: process.env.BARCODE_DEV_DATABASE_URL, max: 4,
    connectionTimeoutMillis: 4_000, statement_timeout: 12_000, allowExitOnIdle: true, options: "-c client_encoding=UTF8" });
  const client = await pool.connect();
  let locked = false;
  let registryLocked = false;
  let discard = false;
  try {
    await client.query("select private.guard_barcode_assignment_v1()");
    const fixture = process.env.BARCODE_DEV_FIXTURE_VARIANT || null;
    const store = barcodeAssignmentStore(async (sql, values) => (await client.query(sql, [...values])).rows[0] ?? {});
    let preview = await getPreview(client, actor, input.id);
    if (input.action === "preview") {
      const { read } = await shopify(false);
      const snapshot = await scanShopifyBarcodeRegister(read);
      const variants = await client.query<AssignmentVariant>(`
        select id,shopify_variant_id as "shopifyVariantId",active,barcode_coverage as "barcodeCoverage",
          barcode_values as "barcodeValues" from public.products
        where ($3::text is null or shopify_variant_id=$3) and
          (($1::boolean and active and barcode_coverage='complete' and cardinality(barcode_values)=0 and shopify_variant_id is not null)
          or id=any($2::uuid[])) order by id limit 5001`, [input.all === true, input.ids ?? [], fixture]);
      if (variants.rows.length > 5000) throw new Error("Assignment batch exceeds supported size");
      const reserved = await client.query<{ raw_code: string }>("select raw_code from private.barcode_reservations");
      const plan = planBarcodeAssignment({
        scope: input.all ? { type: "all-confirmed-missing" } : { type: "selected", ids: input.ids ?? [] },
        variants: variants.rows.filter(row => snapshot.activeVariants.has(row.shopifyVariantId) &&
          snapshot.variants.get(row.shopifyVariantId)?.length === 0),
        shopify: snapshot, reservedCodes: new Set(reserved.rows.map(row => row.raw_code)), now: Date.now(),
      });
      const id = randomUUID();
      await client.query("insert into private.barcode_assignment_previews(id,actor_id,plan,skipped) values($1,$2,$3::jsonb,$4)",
        [id, actor, JSON.stringify(plan.items), plan.skipped]);
      preview = await getPreview(client, actor, id);
    } else if (input.action === "confirm") {
      if (!preview || (!preview.confirmed && preview.expired)) throw new Error("Preview expired");
      await confirmBarcodeAssignment(store, { operation: preview.id, actor, items: preview.plan, confirmation: input.confirmation ?? "" });
      preview = await getPreview(client, actor, preview.id);
    } else if (input.action === "step") {
      if (!preview?.confirmed || !input.ids?.length || input.ids.length > 8) throw new Error("Confirmed operation required");
      const productIds = [...new Set(input.ids)];
      const allowed = new Set(preview.plan.filter(item => !fixture || item.shopifyVariantId === fixture).map(item => item.productId));
      if (productIds.some(id => !allowed.has(id))) throw new Error("Unknown assignment item");
      locked = (await client.query("select pg_try_advisory_lock(hashtextextended($1,0)) as acquired", [assignmentLock])).rows[0].acquired;
      if (locked) {
        const { rows } = await client.query<{ state: string; product_id: string }>(
          "select state,product_id from private.barcode_assignment_items where batch_id=$1 and product_id=any($2::uuid[])",
          [preview.id, productIds]);
        const writing = rows.some(row => row.state === "reserved" || row.state === "error");
        if (writing && !exclusiveWindowOpen()) throw new Error("Exclusive Shopify editing window required");
        const shop = await shopify(writing);
        registryLocked = (await client.query("select pg_try_advisory_lock(hashtextextended($1,0)) as acquired", [registryLock])).rows[0].acquired;
        if (registryLocked) {
          const snapshot = writing ? await scanShopifyBarcodeRegister(shop.read) : undefined;
          const provider = shopifyBarcodeAssignmentProvider(
            (query, variables) => query.startsWith("mutation ") ? shop.mutate(query, variables) : shop.read(query, variables as Record<string, string | null>),
            async run => {
              if (!writing || !snapshot || Date.now() - snapshot.observedAt > 90_000 ||
                  !exclusiveWindowOpen()) throw new Error("Exclusive window expired");
              await client.query("select 1");
              await run();
            },
            async code => snapshot?.owners.get(code) ?? [],
          );
          for (const id of productIds) {
            // Leave unclaimed rows available for the next request if the read window ran out.
            if (snapshot && Date.now() - snapshot.observedAt > 75_000) break;
            const state = await processBarcodeAssignment(store, provider, preview.id, id);
            if (writing && (state === "uncertain" || state === "error" || state === "busy")) break;
          }
        }
      }
    }
    const jobs = (await client.query<BarcodeWorkspace["jobs"][number]>(`
      select p.id,p.created_at as "createdAt",b.id is not null as confirmed
      from private.barcode_assignment_previews p left join private.barcode_assignment_batches b on b.id=p.id
      where p.actor_id=$1 order by p.created_at desc,p.id limit 50`, [actor])).rows;
    if (!preview) return { jobs, job: null, labels: [] };
    const { rows: items } = await client.query<WorkspaceAssignment["items"][number]>(`
      select metadata."productId",concat_ws(' · ',p.product_name,p.variant_name) as name,metadata.code,
        coalesce(i.state,'preview') as state
      from jsonb_to_recordset($2::jsonb) as metadata("productId" uuid,code text)
      join public.products p on p.id=metadata."productId"
      left join private.barcode_assignment_items i on i.batch_id=$1 and i.product_id=p.id
      order by metadata.code`, [preview.id, JSON.stringify(preview.plan)]);
    const { rows: history } = await client.query<WorkspaceAssignment["history"][number]>(`
      select product_id as "productId",state,created_at as at
      from private.barcode_assignment_events where batch_id=$1 order by created_at,id`, [preview.id]);
    const labels = input.action === "labels" && preview.confirmed
      ? (await client.query<BarcodeWorkspace["labels"][number]>(`
        select p.id,p.sku,p.product_name,p.variant_name,p.image_url,p.vendor,p.product_type,p.shopify_quantity,
          p.shopify_price_minor::float8,p.shopify_price_currency,array[i.code] as barcode_values,
          p.barcode_coverage,
          '[]'::jsonb as product_collections,'[]'::jsonb as inventory
        from private.barcode_assignment_items i join public.products p on p.id=i.product_id
        where i.batch_id=$1 and i.state='synced' and p.active and p.shopify_variant_id=i.shopify_variant_id
          and p.barcode_values @> array[i.code] and not exists(
            select from public.products other where other.id<>p.id and other.barcode_values @> array[i.code])
        order by i.code`, [preview.id])).rows : [];
    return { jobs, job: {
      id: preview.id, createdAt: preview.createdAt, confirmed: preview.confirmed, expired: preview.expired,
      skipped: preview.skipped, confirmation: assignmentConfirmation(preview.plan), items, history,
    }, labels };
  } finally {
    try {
      if (registryLocked) await client.query("select pg_advisory_unlock(hashtextextended($1,0))", [registryLock]);
      if (locked) await client.query("select pg_advisory_unlock(hashtextextended($1,0))", [assignmentLock]);
    } catch { discard = true; }
    client.release(discard);
  }
}
