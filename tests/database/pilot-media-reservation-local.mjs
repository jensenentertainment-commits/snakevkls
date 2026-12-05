import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { spawn } from "node:child_process";
import pg from "pg";
import { stagePilotImage } from "../../lib/product-registration/pilot-media-journal.ts";

const connectionString = process.env.SNAKE_MEDIA_TEST_DATABASE_URL;
const url = new URL(connectionString);
assert.equal(url.hostname, "127.0.0.1");
assert.equal(url.pathname, "/snake_pilot_media_test");
assert.ok(url.port && !url.search && !url.hash);

const actor = randomUUID();
const image = () => ({ id: randomUUID(), digest: "a".repeat(64), mime: "image/png", bytes: 310 });
const target = { resourceUrl: "https://example.test/temporary" };
const cfg = { connectionString };
if (process.argv[2] === "--interrupt") {
  const client = new pg.Client(cfg);
  await client.connect();
  await stagePilotImage(client, process.argv[3], JSON.parse(process.argv[4]), () => process.exit(73));
  assert.fail("Process should have exited after reserving");
}

const pool = new pg.Pool(cfg);
const first = await pool.connect();
const other = await pool.connect();
let calls = 0;
const stage = async () => { calls++; return target; };
try {
  const migration = readFileSync(new URL("../../supabase/migrations/20261202090300_full_registration_journal.sql", import.meta.url), "utf8");
  const table = migration.match(/create table private\.full_registration_staged_uploads \([\s\S]+?\n\);/i)?.[0];
  assert.ok(table);
  await pool.query("create schema private");
  await pool.query(table);

  const approved = image();
  let entered;
  let release;
  const started = new Promise(resolve => { entered = resolve; });
  const pause = new Promise(resolve => { release = resolve; });
  const winner = stagePilotImage(first, actor, approved, async () => {
    entered();
    await pause;
    return stage();
  });
  await started;
  try {
    const duplicates = await Promise.allSettled(Array.from({ length: 12 }, async () => {
      const client = await pool.connect();
      try { return await stagePilotImage(client, actor, approved, stage); }
      finally { client.release(); }
    }));
    assert.ok(duplicates.every(result => result.status === "rejected" && /already reserved/.test(result.reason.message)));
    assert.equal(calls, 0);
  } finally { release(); }
  assert.deepEqual(await winner, { id: approved.id, target });
  await assert.rejects(stagePilotImage(other, actor, approved, stage), /already reserved/);
  await assert.rejects(stagePilotImage(other, actor, approved, stage, "https://example.test/wrong"), /target changed/);
  assert.deepEqual(await stagePilotImage(other, actor, approved, stage, target.resourceUrl), { id: approved.id });
  assert.deepEqual(await stagePilotImage(first, actor, approved, stage), { id: approved.id });
  await assert.rejects(stagePilotImage(other, randomUUID(), approved, stage), /already reserved/);
  assert.equal(calls, 1);

  const lost = image();
  await assert.rejects(stagePilotImage(first, actor, lost, async () => {
    calls++;
    throw new Error("Lost Shopify response");
  }), /Lost Shopify response/);
  await assert.rejects(stagePilotImage(other, actor, lost, stage), /already reserved/);
  await assert.rejects(stagePilotImage(other, actor, lost, stage, ""), /target changed/);
  assert.equal(calls, 2);

  const interrupted = image();
  const exitCode = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [process.argv[1], "--interrupt", actor, JSON.stringify(interrupted)], {
      stdio: ["ignore", "ignore", "inherit"],
    });
    child.once("error", reject);
    child.once("exit", resolve);
  });
  assert.equal(exitCode, 73);
  await assert.rejects(stagePilotImage(other, actor, interrupted, stage), /already reserved/);
  assert.equal(calls, 2);

  const legacy = image();
  await first.query(
    "insert into private.full_registration_staged_uploads values ($1,$2,$3,$4,$5,$6,true,default)",
    [legacy.id, actor, legacy.mime, legacy.digest, legacy.bytes, target.resourceUrl],
  );
  assert.deepEqual(await stagePilotImage(other, actor, legacy, stage), { id: legacy.id });
  assert.equal(calls, 2);
  console.log("PASS: concurrent claims, repeated requests, lost response, process exit and completed upload reuse");
} finally {
  first.release();
  other.release();
  await pool.end();
}
