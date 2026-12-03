import type { Pool, PoolClient } from "pg";
import { registrationPermissions, type Permission } from "../auth/permissions.ts";
import {
  advanceRegistration, checkRegistrationConflicts, normalizeRegistration, registrationFingerprint, registrationIdPattern,
  type ObservedRegistration, type RegistrationInput, type RegistrationJob, type RegistrationShopify, type RegistrationState,
} from "./engine.ts";
import { productionRegistrationConfig } from "./runtime.ts";
import { parseShopifyMoneyToMinor } from "../shopify/catalog-sync.ts";

export const registryLock = "snake_catalog_barcode_registry";
const jobColumns = `id,state,specification,sku,request_hash as "requestHash",
  remote_product_id as "remoteProductId",remote_variant_id as "remoteVariantId",local_product_id as "localProductId"`;
type StoredJob = RegistrationJob & { requestHash: string };
export async function requireRegistrant(client: PoolClient, actor: string, includesCost = false) {
  const { rows } = await client.query<{ permissions: Permission[] }>(
    productionRegistrationConfig() ? "select private.registration_actor_permissions_v1($1) as permissions" :
      "select private.effective_permissions_v1($1) as permissions", [actor],
  );
  const access = registrationPermissions(rows[0]?.permissions ?? []);
  if (!access.register || (includesCost && !access.costWrite)) throw new Error("Registration access denied");
  return access;
}

async function getJob(client: PoolClient, actor: string, id: string) {
  return (await client.query<StoredJob>(
    `select ${jobColumns} from private.product_registration_jobs where id=$1 and actor_id=$2`, [id, actor],
  )).rows[0];
}

export async function transaction<T>(client: PoolClient, work: () => Promise<T>): Promise<T> {
  await client.query("begin");
  try {
    const result = await work();
    await client.query("commit");
    return result;
  } catch (error) {
    await client.query("rollback");
    throw error;
  }
}

export async function record(client: PoolClient, id: string, state: RegistrationState) {
  await client.query("insert into private.product_registration_events(job_id,state) values($1,$2)", [id, state]);
}

export async function checkLocalIdentifiers(client: PoolClient, input: RegistrationInput, sku: string | null, ownVariant?: string) {
  const barcode = input.barcode.mode === "manufacturer" ? input.barcode.value : null;
  const { rows } = await client.query<{ collision: boolean }>(`select exists (
      select from public.products p where ($3::text is null or p.shopify_variant_id is distinct from $3)
      and (($1::text is not null and upper(btrim(p.sku))=upper(btrim($1))) or
        ($2::text is not null and exists(select from unnest(p.barcode_values) code
          where upper(btrim(code))=upper(btrim($2)))))
    ) as collision`, [sku, barcode, ownVariant ?? null]);
  if (rows[0]?.collision) throw new Error("SKU or manufacturer barcode already exists in Snake");
}

function externalIds(observed: ObservedRegistration) {
  return [observed.productId, observed.variantId];
}

// Callers must provide the verified server-side session user ID as actor.
// This adapter is guarded by the isolated test DB and is not attached to a public route.
export function registrationStore(pool: Pool, provider: RegistrationShopify) {
  async function withRegistrationClient<T>(actor: string, id: string, lock: boolean, work: (client: PoolClient) => Promise<T>) {
    if (!registrationIdPattern.test(actor) || !registrationIdPattern.test(id)) throw new Error("Invalid registration identity");
    const client = await pool.connect();
    let locked = false;
    let discard = false;
    try {
      await client.query("select private.guard_product_registration_v1()");
      await requireRegistrant(client, actor);
      if (lock) {
        const result = await client.query("select pg_try_advisory_lock(hashtextextended($1,0)) as locked", [registryLock]);
        locked = result.rows[0]?.locked === true;
        if (!locked) throw new Error("Catalog is busy; retry the same registration ID");
      }
      return await work(client);
    } finally {
      try {
        if (locked) await client.query("select pg_advisory_unlock(hashtextextended($1,0))", [registryLock]);
      } catch { discard = true; }
      client.release(discard);
    }
  }

  async function read(client: PoolClient, actor: string, id: string) {
    const access = await requireRegistrant(client, actor);
    const job = await getJob(client, actor, id);
    if (!job) return null;
    const { title, priceMinor, sku, barcode, tags, taxable, costMinor } = job.specification;
    const events = (await client.query<{ state: RegistrationState; created_at: Date }>(
      "select state,created_at from private.product_registration_events where job_id=$1 order by event_id", [id],
    )).rows;
    return {
      id: job.id, state: job.state, sku: job.sku, localProductId: job.localProductId,
      remoteProductId: job.remoteProductId, remoteVariantId: job.remoteVariantId, events,
      specification: { title, priceMinor, sku, barcode, tags, taxable, ...(access.costRead ? { costMinor } : {}) },
    };
  }

  return {
    get: (actor: string, id: string) => withRegistrationClient(actor, id, false, client => read(client, actor, id)),
    submit: (actor: string, id: string, input: RegistrationInput) => withRegistrationClient(actor, id, true, async client => {
      const specification = normalizeRegistration(input);
      await requireRegistrant(client, actor, specification.costMinor !== undefined);
      const hash = registrationFingerprint(specification);
      const prior = await getJob(client, actor, id);
      if (prior) {
        if (prior.requestHash !== hash) throw new Error("Registration ID is already bound to a different request");
        return read(client, actor, id);
      }
      const register = await provider.register();
      const manual = specification.sku.mode === "manual" ? specification.sku.value : null;
      if (checkRegistrationConflicts(register, specification, manual)) {
        throw new Error("SKU or manufacturer barcode already exists");
      }
      await transaction(client, async () => {
        await requireRegistrant(client, actor, specification.costMinor !== undefined);
        await checkLocalIdentifiers(client, specification, manual);
        await client.query(`insert into private.product_registration_jobs(id,actor_id,request_hash,specification)
          values($1,$2,$3,$4::jsonb)`, [id, actor, hash, JSON.stringify(specification)]);
        await client.query(`update private.product_registration_jobs set sku=private.reserve_registration_sku_v1($1,$2,$3,$4::text[])
          where id=$1`, [id, specification.sku.mode, manual, Array.from(register.skuOwners.keys())]);
        await record(client, id, "queued");
      });
      return read(client, actor, id);
    }),
    advance: (actor: string, id: string) => withRegistrationClient(actor, id, true, async client => {
      const job = await getJob(client, actor, id);
      if (!job) return null;
      const includesCost = job.specification.costMinor !== undefined;
      await requireRegistrant(client, actor, includesCost);
      await advanceRegistration({
        job,
        change: (state, observed) => transaction(client, async () => {
          await requireRegistrant(client, actor, includesCost);
          if (state === "creating" || state === "configuring") {
            await checkLocalIdentifiers(client, job.specification, job.sku, job.remoteVariantId ?? undefined);
          }
          const updated = await client.query(`update private.product_registration_jobs set state=$2,
            remote_product_id=coalesce($3,remote_product_id),remote_variant_id=coalesce($4,remote_variant_id)
            where id=$1 and state=$5`, [id, state, ...(observed ? externalIds(observed) : [null, null]), job.state]);
          if (updated.rowCount !== 1) throw new Error("Registration state changed");
          await record(client, id, state);
        }),
        importVerified: observed => transaction(client, async () => {
          await requireRegistrant(client, actor, includesCost);
          await checkLocalIdentifiers(client, job.specification, job.sku, observed.variantId);
          const price = parseShopifyMoneyToMinor(observed.price);
          await client.query(`insert into public.products(
              product_name,sku,shopify_product_id,shopify_variant_id,shopify_inventory_item_id,shopify_status,
              active,shopify_quantity,shopify_price_minor,shopify_price_currency,barcode_values,barcode_coverage,
              product_tags,product_tags_observed,synced_at)
            values($1,$2,$3,$4,$5,'ACTIVE',true,null,$6,'NOK',$7,'complete',$8,true,now())
            on conflict(shopify_variant_id) do nothing`,
          [observed.title, observed.sku, ...externalIds(observed), observed.inventoryItemId, price, observed.barcodes, observed.tags]);
          // Ordinary catalog sync may already have created this row. Verify before linking it.
          const { rows } = await client.query<{ id: string }>(`select id from public.products where
            shopify_product_id=$1 and shopify_variant_id=$2 and shopify_inventory_item_id=$3
            and active and shopify_status='ACTIVE' and product_name=$4 and sku is not distinct from $5
            and shopify_price_minor=$6 and shopify_price_currency='NOK'
            and barcode_coverage='complete' and barcode_values @> $7::text[] and barcode_values <@ $7::text[]
            and product_tags_observed and product_tags @> $8::text[] and product_tags <@ $8::text[]`,
          [...externalIds(observed), observed.inventoryItemId, observed.title, observed.sku, price, observed.barcodes, observed.tags]);
          if (!rows[0]) throw new Error("Targeted catalog row differs from the verified Shopify variant");
          const updated = await client.query(`update private.product_registration_jobs
            set state='synced',local_product_id=$2 where id=$1 and state='configured'`,
            [id, rows[0].id]);
          if (updated.rowCount !== 1) throw new Error("Registration state changed");
          await record(client, id, "synced");
        }),
      }, provider);
      return read(client, actor, id);
    }),
  };
}
