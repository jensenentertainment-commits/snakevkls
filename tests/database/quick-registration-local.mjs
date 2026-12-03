import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { quickWorkspace } from "../../lib/product-registration/quick-workspace.ts";

if (process.argv[2] !== "--disposable-local-database") throw new Error("Explicit local test required");
process.env.NODE_ENV = "development";
process.env.QUICK_REGISTRATION_SIMULATOR = "1";
process.env.QUICK_REGISTRATION_DATABASE_URL = "postgresql://postgres@127.0.0.1:55445/snake_phase4b_test";
const pool = new pg.Pool({ connectionString: process.env.QUICK_REGISTRATION_DATABASE_URL, allowExitOnIdle: true });
const admin = { id: randomUUID(), role: "admin" };
const warehouse = { id: randomUUID(), role: "warehouse" };
const standard = {
  title: "Hurtigtest med produsentkode", priceMinor: 1990,
  sku: { mode: "automatic" }, barcode: { mode: "manufacturer", value: "000420911" }, tags: ["test"], costMinor: 990,
};
const other = { ...standard, title: "Hurtigtest uten kode", costMinor: undefined,
  sku: { mode: "manual", value: "ALREADY-USED" }, barcode: { mode: "none" } };
const id = randomUUID();
const fingerprint = async () => (await pool.query(`select
  (select md5(coalesce(string_agg(to_jsonb(i)::text,'' order by i.id),'')) from public.inventory i) as inventory,
  (select md5(coalesce(string_agg(to_jsonb(l)::text,'' order by l.id),'')) from public.locations l) as locations,
  (select md5(coalesce(string_agg(to_jsonb(m)::text,'' order by m.id),'')) from public.stock_movements m) as movements`)).rows[0];
try {
  await pool.query("select private.guard_product_registration_v1()");
  for (const actor of [admin, warehouse]) {
    await pool.query("insert into auth.users(id) values($1)", [actor.id]);
    await pool.query(`insert into public.profiles(id,role,active) values($1,$2,true)
      on conflict(id) do update set role=excluded.role,active=true`, [actor.id, actor.role]);
  }
  await pool.query("insert into public.products(product_name,sku) values('Existing local SKU','ALREADY-USED')");
  const before = await fingerprint();
  await assert.rejects(quickWorkspace(warehouse, { type: "start", id: randomUUID(), lines: [standard] }), /Registration access denied/);
  await assert.rejects(quickWorkspace(admin, { type: "start", id: randomUUID(), lines: Array(51).fill(other) }), /line count/);
  await assert.rejects(quickWorkspace(admin, { type: "start", id: randomUUID(), lines: [standard, standard] }), /Repeated/);
  await quickWorkspace(admin, { type: "start", id, lines: [standard, other] });
  assert.equal((await quickWorkspace(warehouse, { type: "status", id })).session, null);
  assert.equal((await quickWorkspace(admin, { type: "status" })).session.id, id);
  await quickWorkspace(admin, { type: "process", id, index: 0 });
  const failed = await quickWorkspace(admin, { type: "process", id, index: 1 });
  assert.deepEqual(failed.session.rows.map(row => row.status), ["synced", "failed"]);
  assert.equal(failed.session.rows[1].correctable, true);
  await assert.rejects(quickWorkspace(admin, { type: "correct", id, index: 0, line: other }), /reconciled/);
  await quickWorkspace(admin, { type: "correct", id, index: 1, line: { ...other, sku: { mode: "none" } } });
  await quickWorkspace(admin, { type: "process", id, index: 1 });
  const replay = await quickWorkspace(admin, { type: "start", id, lines: [standard, other] });
  assert.deepEqual(replay.session.rows.map(row => row.status), ["synced", "synced"]);
  assert.equal(replay.session.rows[0].productId, failed.session.rows[0].productId);
  const result = await quickWorkspace(admin, { type: "product", id, index: 0 });
  assert.deepEqual(result.product.barcode_values, ["000420911"]);
  assert.equal((await quickWorkspace(admin, { type: "validate-label", id, index: 0, code: "000420911" })).ok, true);
  await pool.query("insert into public.products(product_name,active,barcode_values) values('Archived shared code',false,array['000420911'])");
  assert.equal((await quickWorkspace(admin, { type: "validate-label", id, index: 0, code: "000420911" })).ok, false);
  await pool.query("update public.profiles set role='warehouse' where id=$1", [admin.id]);
  const downgraded = await quickWorkspace({ ...admin, role: "warehouse" }, { type: "status", id });
  assert.equal("costMinor" in downgraded.session.rows[0].input, false);
  assert.equal(Number((await pool.query("select count(*) from private.quick_registration_simulator")).rows[0].count), 2);
  assert.deepEqual(await fingerprint(), before);
  const fifty = await quickWorkspace(warehouse, { type: "start", id: randomUUID(),
    lines: Array.from({ length: 50 }, (_, index) => ({ ...other, title: "Pilotlinje " + index, sku: { mode: "none" } })) });
  assert.equal(fifty.session.rows.length, 50);
  console.log("PASS: persistent mixed outcomes, safe correction, replay, label gating, cost controls, inventory unchanged");
} finally { await pool.end(); }
