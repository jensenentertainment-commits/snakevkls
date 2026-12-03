import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import pg from "pg";

if (process.argv[2] !== "--disposable-local-database") throw new Error("Explicit local test required");
const pool = new pg.Pool({ connectionString: "postgresql://postgres@127.0.0.1:55445/snake_phase4b_test" });
const admin = randomUUID(), warehouse = randomUUID(), user = randomUUID(), inactive = randomUUID();
const register = "products.register", read = "products.cost.read", write = "products.cost.write";
const all = [read, write, register];

const client = await pool.connect();
const actor = async (id, role = "authenticated") => {
  await client.query("reset role");
  await client.query(role === "anon" ? "set local role anon" : "set local role authenticated");
  await client.query("select set_config('request.jwt.claim.sub',$1,true)", [id ?? ""]);
};
const mine = async () => (await client.query("select public.my_permissions_v1() as permissions")).rows[0].permissions;
const adminSet = async (subject, desired, expected) => (await client.query(
  "select public.set_user_permissions_admin_v1($1,$2,$3) as access", [subject, desired, expected],
)).rows[0].access;
const deny = async (work, code = "42501") => {
  await client.query("savepoint expected_failure");
  await assert.rejects(work, { code });
  await client.query("rollback to savepoint expected_failure");
  await client.query("release savepoint expected_failure");
};

try {
  await client.query("begin");
  await client.query("select private.guard_product_registration_v1()");
  for (const [id, role, active] of [[admin,"admin",true],[warehouse,"warehouse",true],[user,"user",true],[inactive,"admin",false]]) {
    await client.query("insert into auth.users(id) values($1)", [id]);
    await client.query("insert into public.profiles(id,role,active) values($1,$2,$3) on conflict(id) do update set role=$2,active=$3",
      [id,role,active]);
  }
  await actor(admin);
  assert.deepEqual(await mine(), all);
  await actor(warehouse);
  assert.deepEqual(await mine(), [register]);
  await actor(user);
  assert.deepEqual(await mine(), []);
  await deny(() => adminSet(user, all, []));
  await deny(() => client.query("select public.user_permissions_admin_v1($1)", [admin]));
  await deny(() => client.query("insert into private.user_permissions values ($1,$2)", [user,register]));
  await deny(() => client.query("select * from private.user_permission_events"));
  await deny(() => client.query("select private.effective_permissions_v1($1)", [admin]));
  await actor(inactive);
  assert.deepEqual(await mine(), []);
  await deny(() => adminSet(user, all, []));
  await actor(null, "anon");
  await deny(mine);
  await actor(admin);
  await deny(() => adminSet(user, [write], []), "22023");
  await deny(() => adminSet(user, ["settings.admin"], []), "22023");
  const granted = await adminSet(user, all, []);
  assert.deepEqual(granted.inherited, []);
  assert.deepEqual(granted.effective, all);
  assert.equal(granted.events.filter(event => event.granted && event.actor_id === admin).length, 3);
  assert.equal((await adminSet(user, all, all)).events.length, 3);
  await deny(() => adminSet(user, [register], []), "40001");
  await actor(user);
  assert.deepEqual(await mine(), all);
  await actor(admin);
  const revoked = await adminSet(user, [register, read], all);
  assert.equal(revoked.events[0].permission, write);
  assert.equal(revoked.events[0].granted, false);
  await actor(user);
  assert.deepEqual(await mine(), [read, register]);
  await actor(admin);
  await adminSet(user, [], [register,read]);
  await actor(user);
  assert.deepEqual(await mine(), []);
  await actor(admin);
  assert.deepEqual((await adminSet(warehouse, [], [])).effective, [register]);
  console.log("PASS: inherited roles, active profile, private grants, direct RPC rejection, audit, stale update and revocation");
} finally {
  await client.query("rollback");
  client.release();
  await pool.end();
}
