// Fixed isolated target, no app env files, no provisioning/reset. Everything rolls back.
import { spawnSync } from 'node:child_process';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
if (process.argv.length !== 3 || !['--preflight', '--rollback-test'].includes(process.argv[2])) throw Error('Use --preflight or --rollback-test');
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.toUpperCase().startsWith('PG')));
Object.assign(env, { PGHOST: '127.0.0.1', PGPORT: '55433', PGUSER: 'snake_catalog_test', PGDATABASE: 'snake_phase2a_test_catalogfresh', PGPASSFILE: 'C:/Users/jense/AppData/Local/SnakeCatalogValidation/pgpass.conf', PGSSLMODE: 'disable', PGCONNECT_TIMEOUT: '5', PGOPTIONS: '-c snake.phase2a_isolated=on -c statement_timeout=30000 -c lock_timeout=3000' });
const migration = 'supabase/migrations/20261130200724_catalog_sync_operations.sql';
const source = readFileSync(migration, 'utf8');
const guard = readFileSync('tests/database/roy-phase-2a-acceptance.guard.sql', 'utf8');
const baseline = `select json_build_object('inventory',(select md5(coalesce(string_agg(md5(to_jsonb(t)::text),'' order by id),'')) from public.inventory t),'products',(select md5(coalesce(string_agg(md5(to_jsonb(t)::text),'' order by id),'')) from public.products t),'runs',(select md5(coalesce(string_agg(md5(to_jsonb(t)::text),'' order by id),'')) from private.sync_runs t),'movements',(select count(*) from public.stock_movements),'activity',(select count(*) from public.activity_log));`;
const helpers = readFileSync('tests/database/roy-phase-2a-sync-persistence.helpers.sql', 'utf8').replaceAll('phase2a_test.', 'package2_test.').replaceAll('schema phase2a_test', 'schema package2_test');
const fixture = readFileSync('tests/database/catalog-sync-operations.sql', 'utf8').replaceAll('phase2a_test.', 'package2_test.');
const sql = guard + baseline + (process.argv[2] === '--rollback-test' ? '\nbegin;\n' + source + '\n' + helpers + '\n' + fixture + '\nrollback;\n' + baseline : '');
const result = spawnSync('C:/Users/jense/AppData/Local/SnakeViperValidation/tools/pgsql/bin/psql.exe', ['-X', '-w', '-qAt', '-v', 'ON_ERROR_STOP=1', '-f', '-'], { env, input: sql, encoding: 'utf8', windowsHide: true, timeout: 120000, maxBuffer: 4 * 1024 * 1024 });
const dir = `coverage/catalog-sync/${randomUUID()}`; mkdirSync(dir, { recursive: true });
writeFileSync(`${dir}/result.json`, JSON.stringify({ migration, sha256: createHash('sha256').update(source).digest('hex'), exit: result.status, stdout: result.stdout, stderr: result.stderr }, null, 2));
console.log(result.stdout, result.stderr, 'Evidence:', dir);
if (result.status !== 0 || result.error) throw Error('Stopped; preserve evidence, no reset');
if (process.argv[2] === '--rollback-test') { const lines = result.stdout.trim().split(/\r?\n/); if (lines[0] !== lines.at(-1)) throw Error('Rollback mismatch'); console.log('PASS: original local state preserved'); }
