import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { setTimeout as wait } from "node:timers/promises";
import { randomUUID } from "node:crypto";
import pg from "pg";

const verifyInstalled = process.argv[2] === "--verify-installed";
if (!verifyInstalled && process.argv[2] !== "--disposable-local-rehearsal") throw new Error("Explicit local rehearsal required");
const pool = new pg.Pool({connectionString:"postgresql://postgres@127.0.0.1:55448/postgres",max:4});
const [migration,traffic,observer] = await Promise.all([pool.connect(),pool.connect(),pool.connect()]);
const migrations = [
  "20261202090000_product_registration.sql","20261202090100_quick_product_registration.sql",
  "20261202090200_full_product_registration.sql","20261202090300_full_registration_journal.sql",
  "20261202100000_individual_permissions.sql","20261202100100_product_registration_production_gate.sql",
];
const catalog = ["products","inventory","locations","stock_movements"];
const permissions = ["admin","warehouse","user"];
const users = permissions.map(role => [randomUUID(),role,true]).concat([[randomUUID(),"admin",false]]);
const query = async (client, sql, args) => (await client.query(sql,args)).rows;
const execute = (file) => migration.query(readFileSync("supabase/migrations/"+file,"utf8"));
const trace = () => query(observer,"select wait_event_type,wait_event from pg_stat_activity where pid=$1",[migration.processID]);
async function fingerprints() {
  const rows = [];
  for (const name of catalog) rows.push((await query(observer,`select count(*)::int as rows,
    md5(string_agg(to_jsonb(t)::text,'' order by id)) as hash from public.${name} t`))[0]);
  return rows;
}
async function legacyMatrix(after = false) {
  const result = [];
  for(const [id,role,active] of users){
    await observer.query("begin");
    try{
      await observer.query("set local role authenticated");
      await observer.query("select set_config('request.jwt.claim.sub',$1,true)",[id]);
      const counts = [];
      for (const name of catalog) counts.push((await query(observer,`select count(*)::int n from public.${name}`))[0].n);
      const access = (await query(observer,`select
        private.has_role(array['admin']) admin,
        private.has_role(array['admin','user']) business,
        private.has_role(array['admin','user','warehouse']) warehouse`))[0];
      if(after){
        const expected = !active || role==="user" ? [] : role==="admin"
          ? ["products.cost.read","products.cost.write","products.register"] : ["products.register"];
        assert.deepEqual((await query(observer,"select public.my_permissions_v1() p"))[0].p,expected);
      }
      result.push({role,active,counts,access});
    } finally { await observer.query("rollback"); }
  }
  return result;
}
try {
  const [{directory}] = await query(observer,"select current_setting('data_directory') directory");
  assert.match(directory.replaceAll("\\","/"),/\/coverage\/package4-production-rehearsal-pg$/i);
  for (const [id,role,active] of users) {
    await observer.query("insert into auth.users(id) values ($1)",[id]);
    await observer.query("insert into public.profiles(id,role,active) values($1,$2,$3) on conflict(id) do update set role=$2,active=$3",[id,role,active]);
  }
  const before = await fingerprints();
  const beforeAccess = await legacyMatrix();

  if (!verifyInstalled) {
  await traffic.query("begin; lock table public.products in row exclusive mode");
  await migration.query("begin; set local lock_timeout='2s'");
  const blockedStart = performance.now();
  const blocked = assert.rejects(execute(migrations[0]),{code:"55P03"});
  await wait(120);
  console.log("Blocked writer rehearsal:", await trace());
  await blocked;
  console.log("Lock timeout:", Math.round(performance.now()-blockedStart), "ms");
  await migration.query("rollback");
  await traffic.query("rollback");
  assert.equal((await query(observer,"select to_regclass('private.product_registration_jobs') as rel"))[0].rel,null);

  await traffic.query("begin; select count(*) from public.products");
  await migration.query("begin; set local lock_timeout='2s'");
  const timings = [];
  let observedWait = null;
  const running = (async () => {
    for(const file of migrations){
      const start=performance.now();
      await execute(file);
      timings.push([file,Math.round(performance.now()-start)]);
    }
    await migration.query("commit");
  })();
  try {
    for(let n=0;n<7;n++){
      await wait(40);
      const [state]=await trace();
      if(state?.wait_event_type==="Lock") observedWait=state;
    }
  } finally { await traffic.query("rollback"); }
  await running;
  console.log(JSON.stringify({timings,observedWait,counts:before.map(row=>row.rows), beforeAndAfter:beforeAccess},null,2));
  }
  assert.deepEqual(await fingerprints(),before);
  assert.deepEqual(await legacyMatrix(true),beforeAccess);

  const actor=users[0][0];
  await migration.query("begin");
  await migration.query("set session authorization snake_registration_login");
  await migration.query("savepoint closed");
  await assert.rejects(migration.query("select private.guard_product_registration_v1()"),{code:"42501"});
  await migration.query("rollback to savepoint closed");
  assert.equal((await query(migration,"select private.production_registration_open_v1() ok"))[0].ok,false);
  await assert.rejects(migration.query("insert into private.quick_registration_sessions(id,actor_id,request_hash) values($1,$2,'closed')",[randomUUID(),actor]),{code:"42501"});
  await migration.query("rollback");
  await migration.query("reset session authorization");

  await migration.query("begin");
  await migration.query("insert into private.product_registration_window(expires_at) values (now()+interval '10 minutes')");
  await migration.query("set session authorization snake_registration_login");
  assert.equal((await query(migration,"select private.production_registration_open_v1() ok"))[0].ok,true);
  await migration.query("select private.guard_product_registration_v1()");
  assert.ok((await query(migration,"select private.registration_actor_permissions_v1($1) p",[actor]))[0].p.includes("products.register"));
  const job=randomUUID();
  await migration.query("insert into private.product_registration_jobs(id,actor_id,request_hash,specification) values($1,$2,'test','{}')",[job,actor]);
  assert.equal((await query(migration,"select private.reserve_registration_sku_v1($1,'manual','P4-REHEARSAL',array[]::text[]) sku",[job]))[0].sku,"P4-REHEARSAL");
  await migration.query("insert into private.product_registration_events(job_id,state) values($1,'queued')",[job]);
  await migration.query(`insert into public.products(product_name,sku,shopify_product_id,shopify_variant_id,shopify_inventory_item_id,
    active,shopify_status,shopify_quantity,shopify_price_currency,barcode_values)
    values('Rehearsal','P4-REHEARSAL','p','v','i',true,'ACTIVE',null,'NOK',array['0001'])
    on conflict(shopify_variant_id) do nothing`);
  assert.ok((await query(migration,"select id from public.products where shopify_variant_id='v'"))[0]);
  const denied = [
    "select nextval('private.product_registration_sku_seq')",
    "update public.products set sku='invalid'",
    "update public.inventory set quantity=99",
    "select * from private.user_permissions",
    "update private.product_registration_window set expires_at=now()",
  ];
  for (const sql of denied) {
    await migration.query("savepoint denied");
    await assert.rejects(migration.query(sql),{code:"42501"});
    await migration.query("rollback to savepoint denied");
  }
  await migration.query("rollback");
  await migration.query("reset session authorization");
  assert.deepEqual(await fingerprints(),before);
  console.log("PASS: empty window, role-only gate, journal and targeted import, prohibited writes, rollback, legacy effective rights.");
} finally {
  for(const client of [migration,traffic,observer]) { await client.query("rollback").catch(()=>{}); client.release(); }
  await pool.end();
}
