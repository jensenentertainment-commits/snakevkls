import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import {productQuery} from '../lib/inventory/product-query.ts';
import {parseWithdrawal} from '../lib/inventory/withdrawal.ts';
import {shopifyObservation,OBSERVATION_MAX_AGE_MS} from '../lib/inventory/shopify-observation.ts';
import {getMeta} from '../app/components/products/utils.ts';
import {placementRequest} from '../lib/inventory/placement.ts';
const id=n=>'00000000-0000-0000-0000-'+String(n).padStart(12,'0');
const command={operationId:id(1),productId:id(2),inventoryId:id(3),locationId:id(4),quantity:2,reason:'waste',note:null};
test('bounded server query combines filters and does not trust invalid paging',()=>{
 const a=productQuery(new URLSearchParams({q:'last product',page:'21',zone:id(4),location:id(5),collection:'Summer',sort:'za',status:'diff'}));
 assert.equal(a.page_number,21);assert.equal(a.page_size,50);assert.equal(a.location_filter,id(5));assert.equal(a.search_text,'last product');
 for(const page of ['0','-1','1.2','NaN','1000001'])assert.throws(()=>productQuery(new URLSearchParams({page})));
 assert.throws(()=>productQuery(new URLSearchParams({zone:'invalid'})));
});
test('totals include every inventory row and all location labels',()=>{
 const row=(n,qty)=>({id:id(n),quantity:qty,locations:{id:id(n+10),code:'L'+n,active:true,zones:{id:id(n+20),code:'Z'+n,name:'Zone',active:true}},zones:null});
 const meta=getMeta({inventory:[row(1,3),row(2,50)]});assert.equal(meta.quantity,53);assert.equal(meta.locationCode,'L1, L2');assert.equal(meta.zoneId,null);
 assert.equal(getMeta({inventory:[{id:id(1),quantity:0,locations:null,zones:null}]}).status,'empty');
 assert.equal(getMeta({inventory:[row(1,3),{id:id(2),quantity:1,locations:null,zones:null}]}).status,'missing');
});
test('unknown, real zero, undated and stale observations remain distinct',()=>{
 const now=Date.parse('2026-11-29T12:00:00Z');
 assert.equal(shopifyObservation({shopify_quantity:null},now).state,'unknown');
 assert.equal(shopifyObservation({shopify_quantity:0},now).state,'undated');
 assert.equal(shopifyObservation({shopify_quantity:0,shopify_inventory_observed_at:new Date(now).toISOString()},now).state,'observed');
 assert.equal(shopifyObservation({shopify_quantity:8,shopify_inventory_observed_at:new Date(now-OBSERVATION_MAX_AGE_MS-1).toISOString()},now).state,'stale');
});
test('withdrawals require operation, physical row and exact integer quantity',()=>{
 assert.deepEqual(parseWithdrawal(command),command);
 for(const key of ['operationId','productId','inventoryId','locationId'])assert.throws(()=>parseWithdrawal({...command,[key]:null}));
 for(const quantity of [0,-1,1.5,2147483648,'2'])assert.throws(()=>parseWithdrawal({...command,quantity}));
 assert.throws(()=>parseWithdrawal({productId:id(2),quantity:1,reason:'waste'}));
});
test('placement uses selected second inventory UUID, never total',()=>{
 const second={id:id(9),quantity:7,zone_id:id(4),location_id:id(5),locations:{id:id(5)},updated_at:'2026-11-29T12:00:00Z'};
 const move=placementRequest(id(2),second,id(6),'999','place');assert.equal(move.inventoryId,id(9));assert.equal('quantity' in move,false);
 const change=placementRequest(id(2),second,id(5),'8','quantity');assert.equal(change.expectedQuantity,7);
});
function route(path,{authorized=true,error=null}={}) {
 const calls=[];const context={exports:{},require(name){
  if(name==='next/server')return {NextResponse:{json:(body,init)=>({body,status:init?.status??200})}};
  if(name.includes('require-role'))return {requireRole:async roles=>{assert.deepEqual(Array.from(roles),['admin','user','warehouse']);return authorized?{ok:true,user:{id:id(7)},profile:{}}:{ok:false,response:{status:403}};}};
  if(name.includes('/admin'))return {getSupabaseAdmin:()=>({rpc:async(name,args)=>{calls.push({name,args});return {data:{ok:true},error};}})};
  if(name.includes('product-query'))return {productQuery};if(name.includes('withdrawal'))return {parseWithdrawal};throw Error(name);
 }};
 vm.runInNewContext(ts.transpileModule(readFileSync(path,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,context);
 return {handler:context.exports,calls};
}
test('product endpoint authorization precedes RPC and errors are not empty results',async()=>{
 const req={nextUrl:{searchParams:new URLSearchParams()}};
 const denied=route('app/api/products/route.ts',{authorized:false});assert.equal((await denied.handler.GET(req)).status,403);assert.equal(denied.calls.length,0);
 const failed=route('app/api/products/route.ts',{error:{code:'network'}});assert.equal((await failed.handler.GET(req)).status,503);
 const ok=route('app/api/products/route.ts');assert.equal((await ok.handler.GET(req)).status,200);assert.equal(ok.calls[0].name,'read_product_page_v2');
});
test('product barcode preference requires authorization, JSON and a variant UUID',async()=>{
 const path='app/api/products/route.ts';
 const request={headers:{get:()=> 'application/json'},json:async()=>({id:id(2),code:'001'})};
 const denied=route(path,{authorized:false});
 assert.equal((await denied.handler.PATCH(request)).status,403);
 assert.equal(denied.calls.length,0);
 const allowed=route(path);
 assert.equal((await allowed.handler.PATCH({...request,json:async()=>({id:'sku',code:'001'})})).status,400);
 assert.equal((await allowed.handler.PATCH(request)).status,200);
 assert.equal(allowed.calls[0].name,'set_product_preferred_barcode_v1');
 assert.equal(allowed.calls[0].args.code,'001');
});
test('withdrawal authorization, rejected legacy contract, uncertain versus rollback',async()=>{
 const path='app/api/inventory/stock-movement/route.ts',request={json:async()=>command};
 const denied=route(path,{authorized:false});assert.equal((await denied.handler.POST(request)).status,403);assert.equal(denied.calls.length,0);
 const legacy=route(path);assert.equal((await legacy.handler.POST({json:async()=>({productId:id(2)})})).status,400);assert.equal(legacy.calls.length,0);
 for(const [code,uncertain] of [['22023',false],['40001',false],['network',true],['55P03',true]]){const r=route(path,{error:{code}});assert.equal((await r.handler.POST(request)).body.uncertain,uncertain);}
 const ok=route(path);assert.equal((await ok.handler.POST(request)).status,200);assert.equal(ok.calls[0].args.requested_inventory_id,id(3));assert.equal(ok.calls[0].args.requested_actor_id,id(7));
});

test('withdrawal UI persists identity before transport, freezes uncertain input and resumes after reload',async()=>{
 const storage=new Map(),sent=[];let complete=0,reply='lost',deadline;
 const row={id:command.inventoryId,quantity:7,locations:{id:command.locationId,code:'A-02',active:true}};
 const props={product:{id:command.productId,product_name:'Synthetic',inventory:[row]},movementQty:'2',movementReason:'waste',movementNote:'',movementSaving:false,onClose(){},onComplete:async()=>complete++,setMovementQty(){},setMovementReason(){},setMovementNote(){}};
 const nodes=n=>!n||typeof n!=='object'?[]:[n,...(Array.isArray(n.props?.children)?n.props.children:[n.props?.children]).flatMap(nodes)];
 async function mount(){
  let index=0,effects=[];const state=[];const react={useState(v){const i=index++;if(!(i in state))state[i]=v;return [state[i],v=>state[i]=v];},useRef(v){const i=index++;return state[i]??(state[i]={current:v});},useEffect(fn){if(!state.mounted)effects.push(fn);}};
  const context={exports:{},AbortController,setTimeout(fn,ms){assert.equal(ms,30000);deadline=fn;return 1;},clearTimeout(){},crypto:{randomUUID:()=>command.operationId},localStorage:{getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)},fetch:async(url,options)=>{const b=JSON.parse(options.body);assert.equal(JSON.parse([...storage.values()][0]).operationId,b.operationId);sent.push(b);if(reply==='lost')throw Error('Synthetic network loss');if(reply==='timeout')return new Promise((_,reject)=>options.signal.addEventListener('abort',()=>reject(Object.assign(new Error('aborted'),{name:'AbortError'}))));return {ok:true,json:async()=>reply==='malformed'?{}:{ok:true,operationId:b.operationId,movementId:id(90)}};},require(name){if(name==='react')return react;if(name==='react/jsx-runtime')return {jsx:(type,props)=>({type,props}),jsxs:(type,props)=>({type,props})};if(name.includes('withdrawal'))return {parseWithdrawal};if(name.includes('supabase'))return {supabase:{auth:{getUser:async()=>({data:{user:{id:id(7)}}})}}};throw Error(name);}};
  vm.runInNewContext(ts.transpileModule(readFileSync('app/components/products/StockMovementModal.tsx','utf8'),{compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,context);
  const render=()=>{index=0;return nodes(context.exports.default(props));};render();state.mounted=true;effects.forEach(f=>f());await new Promise(r=>setImmediate(r));return render;
 }
 let render=await mount();let select=render().find(n=>n.type==='select'&&n.props['aria-label']==='Fysisk lagerpost');select.props.onChange({target:{value:row.id}});
 let save=render().find(n=>n.type==='button'&&n.props.children==='Registrer');save.props.onClick();save.props.onClick();await new Promise(r=>setImmediate(r));assert.equal(sent.length,1);assert.equal(storage.size,1);
 render=await mount();assert.equal(render().find(n=>n.type==='select').props.disabled,true);
 reply='timeout';render().find(n=>n.type==='button'&&n.props.children==='Kontroller samme uttak').props.onClick();deadline();await new Promise(r=>setImmediate(r));assert.equal(storage.size,1);assert.equal(complete,0);assert.equal(render().find(n=>n.type==='button'&&n.props.children==='Kontroller samme uttak').props.disabled,false);
 reply='malformed';render().find(n=>n.type==='button'&&n.props.children==='Kontroller samme uttak').props.onClick();await new Promise(r=>setImmediate(r));assert.equal(storage.size,1);assert.equal(complete,0);
 reply='ok';render().find(n=>n.type==='button'&&n.props.children==='Kontroller samme uttak').props.onClick();await new Promise(r=>setImmediate(r));assert.equal(complete,1);assert.equal(storage.size,0);assert.ok(sent.every(b=>b.operationId===command.operationId&&b.inventoryId===command.inventoryId));
});
