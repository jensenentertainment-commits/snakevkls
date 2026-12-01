import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";

const psql = process.argv[2];
if (!psql) throw new Error("Supply the local psql executable as the first argument.");
const connection = ["-w", "-X", "-qAt", "-h", "127.0.0.1", "-p", "55439", "-U", "postgres",
  "-d", "snake_phase2a_test_barcode", "-v", "ON_ERROR_STOP=1", "-v", "VERBOSITY=verbose"];
const run = promisify(execFile);
const sql = async (statement, application = "package3-observer") => {
  const { stdout } = await run(psql, [...connection, "-c", statement], {
    timeout: 10_000, env: { ...process.env, PGCLIENTENCODING: "UTF8", PGAPPNAME: application },
  });
  return stdout.trim();
};

const identity = JSON.parse(await sql(`select json_build_object(
  'data',current_setting('data_directory'),'host',host(inet_server_addr()),
  'port',inet_server_port(),'database',current_database(),'user',session_user)`));
assert.equal(resolve(identity.data), resolve("coverage/package3-pg"));
assert.equal(identity.host, "127.0.0.1");
assert.equal(identity.port, 55439);
assert.equal(identity.database, "snake_phase2a_test_barcode");
assert.equal(identity.user, "postgres");

const [first, second, request, conflicting, actor, suffix] = Array.from({ length: 6 }, randomUUID);
const candidate = "fixture-" + suffix;
const reserve = (operation, variant) =>
  `select (private.reserve_product_barcode_v1('${operation}','${variant}','${candidate}','${actor}')).product_id;`;
const writerName = "package3-first-" + suffix;
const contenderName = "package3-second-" + suffix;
await sql(`insert into public.products(id,product_name) values ('${first}','Fixture first'),('${second}','Fixture second')`);

async function waitFor(condition) {
  for (let attempt = 0; attempt < 80; attempt++) {
    if (await sql("select exists(select from pg_stat_activity where " + condition + ")") === "t") return;
    await delay(50);
  }
  throw new Error("Timed out waiting for PostgreSQL concurrency barrier");
}

const writer = spawn(psql, connection, {
  stdio: ["pipe", "ignore", "inherit"],
  env: { ...process.env, PGAPPNAME: writerName, PGCLIENTENCODING: "UTF8" },
});
const writerDone = once(writer, "exit");
try {
  writer.stdin.write("set statement_timeout='10s'; begin; " + reserve(request, first) + "\n");
  await waitFor(`application_name='${writerName}' and state='idle in transaction'`);
  const contender = sql(reserve(conflicting, second), contenderName).then(
    () => ({ error: "" }), error => ({ error: error.stderr ?? error.message }),
  );
  await waitFor(`application_name='${contenderName}' and wait_event_type='Lock' and wait_event='advisory'`);
  writer.stdin.end("commit;\n");
  assert.equal((await writerDone)[0], 0);
  assert.match((await contender).error, /23505/);
  // Discard the original acknowledgement and retry using a separate connection.
  assert.equal(await sql(reserve(request, first)), first);
  assert.equal(await sql(`select count(*) from private.barcode_reservations where raw_code='${candidate}'`), "1");
  await sql(`delete from private.barcode_reservations where operation_id='${request}';
    delete from public.products where id in ('${first}','${second}')`);
  console.log("PASS: concurrent same-code reservation and replay after a discarded acknowledgement");
} finally {
  if (writer.exitCode === null) writer.kill();
}
