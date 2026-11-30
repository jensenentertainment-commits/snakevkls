// Fixed isolated target; install candidate only here, preserve evidence on failure.
import {spawn} from 'node:child_process';
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {randomUUID,createHash} from 'node:crypto';
import assert from 'node:assert/strict';
const resume=process.argv[2]==='--resume'?process.argv[3]:null;
if(resume ? !/^coverage\/operational-quality\/concurrency-[0-9a-f-]{36}$/.test(resume) : process.argv.length!==3||process.argv[2]!=='--run')throw Error('Use --run or --resume <evidence directory>');
const saved=resume?JSON.parse(readFileSync(resume+'/manifest.json','utf8')):null;
const bin='C:/Users/jense/AppData/Local/SnakeViperValidation/tools/pgsql/bin/psql.exe';
const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!k.toUpperCase().startsWith('PG')));
Object.assign(env,{PGHOST:'127.0.0.1',PGPORT:'55433',PGUSER:'snake_catalog_test',PGDATABASE:'snake_phase2a_test_catalogfresh',PGPASSFILE:'C:/Users/jense/AppData/Local/SnakeCatalogValidation/pgpass.conf',PGSSLMODE:'disable',PGCONNECT_TIMEOUT:'5',PGOPTIONS:'-c snake.phase2a_isolated=on -c statement_timeout=15000'});
const run=saved?.run??randomUUID(),dir=resume??'coverage/operational-quality/concurrency-'+run;mkdirSync(dir,{recursive:true});
const migration=readFileSync('supabase/migrations/20261129204816_operational_product_quality.sql','utf8'),guard=readFileSync('tests/database/roy-phase-2a-acceptance.guard.sql','utf8');
const sessions=[];
function session(name) {
  const child = spawn(bin, ['-X', '-w', '-qAt', '-v', 'ON_ERROR_STOP=1', '-f', '-'],
    { env: { ...env, PGAPPNAME: `warehouse-concurrency-${name}-${run}` }, windowsHide: true });
  let pending, output = '', errors = '', seq = 0;
  child.stdout.on('data', data => {
    output += data.toString().replaceAll('\r', '');
    if (pending && output.includes(pending.marker + '\n')) {
      const result = output.slice(0, output.indexOf(pending.marker)).trim();
      output = ''; const resolve = pending.resolve; pending = null; resolve(result);
    }
  });
  child.stderr.on('data', data => { errors += data; });
  child.on('error', error => { if (pending) pending.reject(error); });
  child.on('exit', code => { if (pending) { pending.reject(Error(`${name} exited ${code}: ${errors}`)); pending = null; } });
  const s = { child, pid: null, async sql(sql) {
    assert(!pending, 'One command per session');
    const marker = `DONE_${name}_${++seq}`;
    const promise = new Promise((resolve, reject) => { pending = { marker, resolve, reject }; });
    // Attach immediately so a blocked command failure cannot become unhandled.
    promise.catch(() => {});
    child.stdin.write(sql + '\n;\n\\echo ' + marker + '\n');
    return promise;
  }};
  sessions.push(s); return s;
}

const a=session('a'),b=session('b'),control=session('control');
const z=saved?.z??randomUUID(),l=saved?.l??randomUUID(),p=saved?.p??randomUUID(),i=saved?.i??randomUUID(),actor=saved?.actor??randomUUID();
for(const id of [z,l,p,i,actor])assert.match(id,/^[0-9a-f-]{36}$/);
if(saved)assert.equal(saved.sha256,createHash("sha256").update(migration).digest("hex"));
const q=x=>"'"+x+"'";
const call=(op,qty)=>'select public.withdraw_inventory_v1('+[q(op),q(p),q(i),q(l),qty,"'waste'",'null',q(actor),'null',"'Synthetic'"].join(',')+');';
const state="select json_build_object('inventory',(select md5(coalesce(string_agg(row_to_json(i)::text,'' order by id),'')) from public.inventory i),'products',(select count(*) from public.products),'movements',(select count(*) from public.stock_movements),'activity',(select count(*) from public.activity_log));";
const results=[];
async function check(label,sql){assert.equal(await control.sql(sql),'t',label);results.push(label);console.log('PASS:',label);}
async function blocked(){for(let n=0;n<60;n++){if(await control.sql('select '+a.pid+'=any(pg_blocking_pids('+b.pid+'));')==='t')return;await new Promise(r=>setTimeout(r,25));}throw Error('Lock wait not observed');}
if(!resume)writeFileSync(dir+'/manifest.json',JSON.stringify({run,z,l,p,i,actor,sha256:createHash('sha256').update(migration).digest('hex')},null,2));
try {
 for(const s of sessions){await s.sql(guard);s.pid=Number(await s.sql('select pg_backend_pid();'));}
 if(!resume)await control.sql("do $$ begin if to_regclass('public.manual_inventory_operations') is not null then raise exception 'Existing candidate; no reset'; end if; end; $$;");
 const movementSignature='public.apply_stock_movement(uuid,integer,text,text,integer,uuid,text,text)';
 const originalMovement=resume?readFileSync(dir+'/original-movement.sql','utf8'):await control.sql("select pg_get_functiondef('"+movementSignature+"'::regprocedure);");if(!resume)writeFileSync(dir+'/original-movement.sql',originalMovement);
 const before=resume?readFileSync(dir+'/before.json','utf8'):await control.sql(state);if(!resume)writeFileSync(dir+'/before.json',before);
 if(!resume)await control.sql('begin;'+migration+"insert into public.zones(id,code,name,pick_priority) values ("+q(z)+",'PKG1C-'||"+q(z)+",'Synthetic',9999);".replace("'PKG1C-'+","'PKG1C-'||")+"insert into public.locations(id,code,zone_id,active,pick_sequence) values("+[q(l),q('PKG1C-'+l),q(z),'true','1'].join(',')+");insert into public.products(id,product_name,sku) values("+q(p)+",'Synthetic concurrency',null);insert into public.inventory(id,product_id,location_id,zone_id,quantity) values("+[q(i),q(p),q(l),q(z),10].join(',')+");commit;");
 const op=resume?await control.sql('select operation_id from public.manual_inventory_operations where actor_id='+q(actor)+';'):randomUUID();assert.match(op,/^[0-9a-f-]{36}$/);await a.sql('begin;'+call(op,2));let pending=b.sql(call(op,2));await blocked();await a.sql('commit;');await pending;
 await check('same operation across sessions withdraws once',"select quantity=8 from public.inventory where id="+q(i));
 await check('same operation logs once',"select count(*)=1 from public.stock_movements where inventory_id="+q(i));
 await a.sql('begin;'+call(randomUUID(),5));
 pending=b.sql("do $$ begin begin "+call(randomUUID(),5).replace('select ','perform ')+"raise exception 'accepted excess'; exception when invalid_parameter_value then null; end; end; $$;");await blocked();await a.sql('commit;');await pending;
 await check('distinct concurrent withdrawals cannot overdraw',"select quantity=3 from public.inventory where id="+q(i));
 await a.sql("begin; select public.apply_stock_movement("+q(i)+",-1,'correction',null,3,"+q(actor)+",null,null);");pending=b.sql(call(randomUUID(),1));await blocked();await a.sql('commit;');await pending;
 await check('withdrawal uses latest quantity after ordinary movement',"select quantity=1 from public.inventory where id="+q(i));
 await a.sql('begin;update public.inventory set location_id=null where id='+q(i)+';');pending=b.sql("do $$ begin begin "+call(randomUUID(),1).replace('select ','perform ')+"raise exception 'accepted stale location'; exception when serialization_failure then null; end; end; $$;");await blocked();await a.sql('commit;');await pending;
 await check('concurrent relocation rejects stale withdrawal',"select quantity=1 from public.inventory where id="+q(i));
 // Delete only manifest-owned synthetic data and candidate objects installed by this run.
 await control.sql("begin;delete from public.activity_log where metadata->>'productId'="+q(p)+";delete from public.stock_movements where inventory_id="+q(i)+";delete from public.inventory where id="+q(i)+";delete from public.products where id="+q(p)+";delete from public.locations where id="+q(l)+";delete from public.zones where id="+q(z)+";drop function public.withdraw_inventory_v1(uuid,uuid,uuid,uuid,integer,text,text,uuid,text,text);drop table public.manual_inventory_operations;drop function public.read_product_page_v1(text,text,uuid,uuid,text,text,integer,integer,uuid);commit;");
 await control.sql(originalMovement);assert.equal(await control.sql("select pg_get_functiondef('"+movementSignature+"'::regprocedure);"),originalMovement);
 const after=await control.sql(state);assert.equal(after,before,'baseline preserved');results.push('baseline preserved');writeFileSync(dir+'/result.json',JSON.stringify({results,before,after},null,2));console.log('PASS: baseline preserved. Evidence:',dir);
} catch(error){writeFileSync(dir+'/failure.txt',String(error));throw error;} finally {for(const s of sessions)s.child.stdin.end();}
