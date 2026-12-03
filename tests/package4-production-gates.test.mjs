import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";

function load(file, env, deps = {}, extra = {}) {
  const exports = {};
  vm.runInNewContext(ts.transpileModule(readFileSync(file, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, { exports, process:{env}, URL, URLSearchParams, AbortSignal,
    require(name) {
      if (name === "server-only") return {};
      if (Object.hasOwn(deps,name)) return deps[name];
      throw Error(name);
    }, ...extra });
  return exports;
}

const origin = "https://snakevkls-yh9b.vercel.app";
const shop = "245830-2.myshopify.com";
const shopId = "gid://shopify/Shop/1";
const project = "gcjvaeqjkrrrzrdccrrv";
const actor = "982d933c-53ed-454c-ae57-d46b487465b2";
const env = {
  NODE_ENV:"production", VERCEL_ENV:"production", SNAKE_4_REGISTRATION_ENABLED:"1",
  NEXT_PUBLIC_SUPABASE_URL:`https://${project}.supabase.co`, SNAKE_4_SHOPIFY_SHOP:shop, SNAKE_4_SHOPIFY_SHOP_ID:shopId,
  SNAKE_4_SHOPIFY_CLIENT_ID:"fixture-id", SNAKE_4_SHOPIFY_CLIENT_SECRET:"fixture-secret",
  SNAKE_4_REGISTRATION_APPROVAL:JSON.stringify({actor,shop,shopId,catalogExclusive:true,expiresAt:new Date(Date.now()+60000).toISOString()}),
  SNAKE_4_REGISTRATION_DATABASE_URL:`postgresql://snake_registration_login.${project}:fixture@aws-0-eu-west-1.pooler.supabase.com:5432/postgres`,
};
const runtimePath = "lib/product-registration/runtime.ts";
const transportPath = "lib/product-registration/pilot-transport.ts";

test("registration requires explicit production config, concrete database and correct origin", () => {
  for (const patch of [
    {SNAKE_4_REGISTRATION_ENABLED:"0"}, {VERCEL_ENV:"preview"}, {SNAKE_4_SHOPIFY_SHOP:"jensendigita.myshopify.com"},
    {NEXT_PUBLIC_SUPABASE_URL:"https://other.supabase.co"},
    {SNAKE_4_REGISTRATION_DATABASE_URL:env.SNAKE_4_REGISTRATION_DATABASE_URL+"?sslmode=disable"},
    {SNAKE_4_REGISTRATION_DATABASE_URL:env.SNAKE_4_REGISTRATION_DATABASE_URL.replace("snake_registration_login","postgres")},
  ]) assert.equal(load(runtimePath,{...env,...patch},{pg:{}}).productionRegistrationConfig(),null);
  const { registrationRequestAllowed } = load(runtimePath,env,{pg:{}});
  const headers = (host, from) => ({headers:new Headers({host,origin:from})});
  assert.equal(registrationRequestAllowed(headers(new URL(origin).host,origin)),true);
  assert.equal(registrationRequestAllowed(headers(new URL(origin).host,"https://other.example")),false);
  assert.equal(registrationRequestAllowed(headers("other.vercel.app",origin)),false);
});

test("production transport checks database before token exchange and rechecks before a mutation", async () => {
  const state={databaseOpen:false,locked:true,published:false,badVersion:false, activeScopes:["write_products","write_files","read_publications"]};
  const calls=[];
  const client={
    async query(sql) {
      if (sql.includes("guard_product_registration") && !state.databaseOpen) throw Error("closed");
      return {rows:[{locked:state.locked}]};
    },
    release() {},
  };
  const runtime=load(runtimePath,env,{pg:{}});
  const transport=load(transportPath,env,{
    "node:crypto":{},"./engine.ts":{registrationIdPattern:/^[0-9a-f-]{36}$/},"./full-workspace.ts":{},
    "./full-shopify.ts":{shopifyFullProvider:options=>options},
    "./shopify.ts":{shopifyRegistrationProvider:options=>options},
    "./store.ts":{requireRegistrant:async()=>{}},
    "./quick-registration.ts":{QUICK_REGISTRATION_LIMIT:50},
    "./runtime.ts":{...runtime,registrationDatabase:()=>({connect:async()=>client})},
  },{
    fetch:async(url, init)=>{
      if (url.endsWith("/oauth/access_token")) {
        calls.push("token");
        assert.equal(init.body.get("grant_type"),"client_credentials");
        return Response.json({access_token:"synthetic",expires_in:86399});
      }
      const {query}=JSON.parse(init.body);
      const name=query.match(/^(?:query|mutation) (\w+)/)[1];
      calls.push(name);
      const channels=Object.fromEntries(["APP","MARKET","COMPANY_LOCATION","NONE"].map(type=>["channel_"+type,
        {nodes:state.published&&type==="APP"?[{isPublished:true}]:[],pageInfo:{hasNextPage:false}}]));
      const data={
        SnakePilotPreflight:{shop:{id:shopId,myshopifyDomain:shop,currencyCode:"NOK"},
          currentAppInstallation:{accessScopes:state.activeScopes.map(handle=>({handle}))}},
        SnakeFilePreflight:{files:{pageInfo:{hasNextPage:false}}},
        SnakeRegistrationDefinition:{metafieldDefinitions:{nodes:[{type:{name:"id"},capabilities:{uniqueValues:{enabled:true}}}],pageInfo:{hasNextPage:false}}},
        SnakePublicationCheck:{product:{id:"product",...channels}},
        SnakeFullCreate:{productCreate:{userErrors:[]}},
      }[name];
      return Response.json({data},{headers:{"x-shopify-api-version":state.badVersion?"2026-07":"2026-10"}});
    },
  });
  await assert.rejects(transport.pilotContext(actor),/closed/);
  assert.deepEqual(calls,[]);
  state.databaseOpen=true;
  const {full}=await transport.pilotContext(actor);
  await full.verifyUnpublished("product");
  state.published=true;
  await assert.rejects(full.verifyUnpublished("product"),/channel state/);
  await assert.rejects(full.mutate("mutation Publish($id:ID!) { publishablePublish(id:$id){userErrors {message}} }",{}),/Unexpected/);
  state.locked=false;
  await assert.rejects(full.mutate("mutation SnakeFullCreate($input:ProductCreateInput!){productCreate(product:$input){userErrors{message}}}",{}),/Catalog sync/);
  assert.ok(!calls.includes("SnakeFullCreate"));
  state.locked=true;
  await full.mutate("mutation SnakeFullCreate($input:ProductCreateInput!){productCreate(product:$input){userErrors{message}}}",{});
  assert.equal(calls.filter(name=>name==="SnakeFullCreate").length,1);
  state.badVersion=true;
  await assert.rejects(transport.pilotContext(actor),/transport error/);
  state.badVersion=false;
  state.activeScopes=["write_products","write_files"];
  await assert.rejects(transport.pilotContext(actor),/preflight failed/);
  assert.equal(calls.filter(name=>name==="token").length,1);
});
