// Fixed disposable target. No application env files, no remote fallback, no reset.
import {spawnSync} from 'node:child_process';
import {readFileSync,mkdirSync,writeFileSync} from 'node:fs';
import {randomUUID,createHash} from 'node:crypto';
const mode=process.argv[2];if(process.argv.length!==3||!['--preflight','--rollback-test'].includes(mode))throw Error('Use --preflight or --rollback-test');
const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!k.toUpperCase().startsWith('PG')));
Object.assign(env,{PGHOST:'127.0.0.1',PGPORT:'55433',PGUSER:'snake_catalog_test',PGDATABASE:'snake_phase2a_test_catalogfresh',PGPASSFILE:'C:/Users/jense/AppData/Local/SnakeCatalogValidation/pgpass.conf',PGSSLMODE:'disable',PGCONNECT_TIMEOUT:'5',PGOPTIONS:'-c snake.phase2a_isolated=on -c statement_timeout=30000 -c lock_timeout=3000'});
const migration='supabase/migrations/20261129204816_operational_product_quality.sql',source=readFileSync(migration,'utf8');
const state=`select json_build_object('inventory',(select md5(coalesce(string_agg(row_to_json(i)::text,'' order by id),'')) from public.inventory i),'products',(select count(*) from public.products),'movements',(select count(*) from public.stock_movements),'activity',(select count(*) from public.activity_log));`;
const guard=readFileSync('tests/database/roy-phase-2a-acceptance.guard.sql','utf8')+`\ndo $$ begin if to_regclass('public.manual_inventory_operations') is not null then raise exception 'Candidate already installed; stop without resetting'; end if; end; $$;\n`;
const sql=guard+state+(mode==='--rollback-test'?'\nbegin;\n'+source+'\n'+readFileSync('tests/database/operational-quality.sql','utf8')+'\nrollback;\n'+state:'');
const result=spawnSync('C:/Users/jense/AppData/Local/SnakeViperValidation/tools/pgsql/bin/psql.exe',['-X','-w','-qAt','-v','ON_ERROR_STOP=1','-f','-'],{env,input:sql,encoding:'utf8',windowsHide:true,timeout:120000,maxBuffer:4*1024*1024});
const dir=`coverage/operational-quality/${mode.slice(2)}-${randomUUID()}`;mkdirSync(dir,{recursive:true});
writeFileSync(`${dir}/result.json`,JSON.stringify({migration,sha256:createHash('sha256').update(source).digest('hex'),exit:result.status,stdout:result.stdout,stderr:result.stderr},null,2));
console.log(result.stdout,result.stderr,'Evidence:',dir);
if(result.status!==0||result.error)throw Error('Test stopped. Evidence preserved; no reset or automatic retry.');
if(mode==='--rollback-test'){const lines=result.stdout.trim().split(/\r?\n/);if(lines[0]!==lines.at(-1))throw Error('Rollback mismatch');console.log('PASS: baseline preserved by rollback');}
