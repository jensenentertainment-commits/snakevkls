// Two local sessions, both rolled back. New manual claim must fence old/cron claims.
import { spawn } from 'node:child_process';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
if (process.argv.length !== 3 || process.argv[2] !== '--run') throw Error('Use --run');
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.toUpperCase().startsWith('PG')));
Object.assign(env, { PGHOST: '127.0.0.1', PGPORT: '55433', PGUSER: 'snake_catalog_test', PGDATABASE: 'snake_phase2a_test_catalogfresh', PGPASSFILE: 'C:/Users/jense/AppData/Local/SnakeCatalogValidation/pgpass.conf', PGSSLMODE: 'disable', PGCONNECT_TIMEOUT: '5', PGOPTIONS: '-c snake.phase2a_isolated=on -c statement_timeout=10000 -c lock_timeout=500' });
const guard = readFileSync('tests/database/roy-phase-2a-acceptance.guard.sql', 'utf8');
const migration = readFileSync('supabase/migrations/20261130200724_catalog_sync_operations.sql', 'utf8');
const evidence = [];
function session() {
  const child = spawn('C:/Users/jense/AppData/Local/SnakeViperValidation/tools/pgsql/bin/psql.exe', ['-X', '-w', '-qAt', '-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=verbose'], { env, windowsHide: true });
  let stdout = '', stderr = '';
  child.stdout.on('data', data => { stdout += data; }); child.stderr.on('data', data => { stderr += data; });
  const timer = setTimeout(() => child.kill(), 20000);
  const finished = new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', code => { clearTimeout(timer); const result = { code, stdout, stderr }; evidence.push(result); resolve(result); });
  });
  return { child, finished, output: () => stdout };
}
const a = session();
try {
  a.child.stdin.write(guard + '\nbegin;\n' + migration + `\nselect public.claim_shopify_catalog_run_v2((public.get_shopify_catalog_status_v1()#>>'{latest,runId}')::uuid,true);\nselect 'CLAIM_LOCKED';\n`);
  const deadline = Date.now() + 10000;
  while (!a.output().includes('CLAIM_LOCKED')) { if (Date.now() > deadline) throw Error('Owner did not acquire lock'); await new Promise(r => setTimeout(r, 25)); }
  for (const source of ['manual', 'cron']) {
    const b = session();
    b.child.stdin.end(guard + `\nbegin;\nselect public.claim_shopify_sync_run('${source}');\nrollback;\n`);
    const result = await b.finished;
    assert.notEqual(result.code, 0); assert.match(result.stderr, /55P03.*lock timeout/s);
  }
  a.child.stdin.end('rollback;\n');
  assert.equal((await a.finished).code, 0);
  console.log('PASS: new manual claim blocks simultaneous manual and cron claims; all sessions rolled back');
} finally {
  if (a.child.exitCode === null) { a.child.stdin.end('rollback;\n'); await a.finished; }
  const dir = `coverage/catalog-sync/concurrency-${randomUUID()}`; mkdirSync(dir, { recursive: true });
  writeFileSync(`${dir}/result.json`, JSON.stringify(evidence, null, 2)); console.log('Evidence:', dir);
}
