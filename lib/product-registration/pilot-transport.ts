import "server-only";
import { createHash } from "node:crypto";
import { registrationFingerprint, normalizeRegistration, registrationIdPattern, type RegistrationInput } from "./engine.ts";
import type { FullInput } from "./full-registration.ts";
import { shopifyFullProvider } from "./full-shopify.ts";
import { shopifyRegistrationProvider } from "./shopify.ts";
import { normalizeFull } from "./full-workspace.ts";
import { productionRegistrationConfig, registrationDatabase } from "./runtime.ts";
import { requireRegistrant } from "./store.ts";
import { QUICK_REGISTRATION_LIMIT } from "./quick-registration.ts";
import { preflightStep } from "./preflight-log.ts";

const devShop = "jensendigita.myshopify.com";
const version = "2026-10";
type ApprovedFile={id:string;digest:string;mime:string;bytes:number};
type PilotApproval={
  shop:string;shopId:string;actor:string;expiresAt:string;catalogExclusive:true;
  full?:{id:string;fingerprint:string};
  quick?:{id:string;fingerprints:string[];corrections?:Record<string,string>}[];
  images?:ApprovedFile[];
  checkedUnpublished?:string[];
};

export function pilotSelected() {
  return productionRegistrationConfig() !== null ||
    (process.env.NODE_ENV==="development" && process.env.SNAKE_4E_TRANSPORT==="shopify");
}

type ProductionConfig = NonNullable<ReturnType<typeof productionRegistrationConfig>>;
let cachedToken: { value: string; expiresAt: number } | undefined;
let tokenRequest: Promise<string> | undefined;

function productionToken(config: ProductionConfig) {
  if (cachedToken && cachedToken.expiresAt > Date.now() + 120_000) return Promise.resolve(cachedToken.value);
  return tokenRequest ??= (async () => {
    const response = await fetch("https://" + config.shop + "/admin/oauth/access_token", {
      method: "POST", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(15_000),
      body: new URLSearchParams({ grant_type: "client_credentials", client_id: config.clientId, client_secret: config.clientSecret }),
    });
    if (!response.ok) throw new Error("Shopify authentication failed");
    const { access_token, expires_in } = await response.json() as { access_token?: string; expires_in?: number };
    if (!access_token || !Number.isSafeInteger(expires_in) || expires_in! < 300 || expires_in! > 86_400) {
      throw new Error("Invalid Shopify authentication response");
    }
    cachedToken = { value: access_token, expiresAt: Date.now() + expires_in! * 1_000 };
    return access_token;
  })().finally(() => { tokenRequest = undefined; });
}

const mutationOperations = new Set([
  "CreateSnakeProduct", "ConfigureSnakeVariant", "SnakeFullCreate", "SnakeFullUpdate", "SnakeFullVariant",
  "SnakeUpload", "SnakeFile", "SnakeAttach",
]);

export async function pilotContext(actor:string) {
  if(!pilotSelected()) return null;
  const production = productionRegistrationConfig();
  const shop = production?.shop ?? devShop;
  const approval=await preflightStep("configuration", () =>
    JSON.parse(production?.manifest ?? process.env.SNAKE_4E_APPROVAL ?? "null") as PilotApproval|null);
  const developmentToken=process.env.SNAKE_4E_ACCESS_TOKEN;
  function gate(){
    if (!approval || approval.actor!==actor || !registrationIdPattern.test(actor) || approval.shop!==shop ||
        !/^gid:\/\/shopify\/Shop\/\d+$/.test(approval.shopId) || approval.catalogExclusive !== true ||
        (production ? approval.shopId !== production.shopId ||
          Date.parse(approval.expiresAt) > Date.now() + 2 * 60 * 60 * 1000 : !developmentToken) ||
        !(Date.parse(approval.expiresAt)>Date.now()) ||
        (approval.quick??[]).reduce((n,s)=>n+s.fingerprints.length,0)>(production ? QUICK_REGISTRATION_LIMIT : 3) ||
        (approval.images?.length??0)>10) throw new Error("No authorized registration window");
    return approval;
  }
  const manifest=gate();
  async function verifyDatabase() {
    if (!production) return;
    const client = await preflightStep("database_connect", () => registrationDatabase().connect());
    try {
      await preflightStep("database_guard", async () => {
        await client.query("select private.guard_product_registration_v1()");
        await requireRegistrant(client, actor);
      });
    } finally { client.release(); }
  }
  await verifyDatabase();
  async function request(query:string,variables:Record<string,unknown>){
    gate();
    const token = production ? await preflightStep("shopify_auth", () => productionToken(production)) : developmentToken!;
    gate();
    const response=await fetch("https://"+shop+"/admin/api/"+version+"/graphql.json",{
      method:"POST",redirect:"error",cache:"no-store",signal:AbortSignal.timeout(20_000),
      headers:{"Content-Type":"application/json","X-Shopify-Access-Token":token},body:JSON.stringify({query,variables}),
    });
    if (!response.ok || response.headers.get("x-shopify-api-version")!==version) throw new Error("Shopify pilot transport error");
    const envelope=await response.json() as {data?:unknown;errors?:unknown[]};
    if(!envelope.data || envelope.errors?.length) throw new Error("Incomplete Shopify response");
    return envelope.data;
  }
  async function read(query: string, variables: Record<string, unknown>) {
    if (!/^query\s+\w+\b/.test(query)) throw new Error("Expected a Shopify query");
    return request(query, variables);
  }
  async function mutate(query: string, variables: Record<string, unknown>) {
    const operation = /^mutation\s+(\w+)\s*\(/.exec(query)?.[1];
    if (!operation || !mutationOperations.has(operation)) throw new Error("Unexpected Shopify mutation");
    if (!production) return request(query, variables);
    const client = await registrationDatabase().connect();
    try {
      await client.query("begin");
      const { rows } = await client.query<{ locked: boolean }>(
        "select pg_try_advisory_xact_lock(hashtextextended('snake_shopify_sync',0)) as locked",
      );
      if (!rows[0]?.locked) throw new Error("Catalog sync is busy");
      await client.query("select private.guard_product_registration_v1()");
      await requireRegistrant(client, actor, /"cost":/.test(JSON.stringify(variables)));
      return await request(query, variables);
    } finally {
      try { await client.query("rollback"); } finally { client.release(); }
    }
  }
  await preflightStep("shopify_preflight", async () => {
    const verification=await read(`query SnakePilotPreflight {
      shop {id myshopifyDomain currencyCode} currentAppInstallation {accessScopes{handle}}
    }`,{}) as {shop:{id:string;myshopifyDomain:string;currencyCode:string};currentAppInstallation:{accessScopes:{handle:string}[]}};
    const scopes=new Set(verification.currentAppInstallation.accessScopes.map(scope=>scope.handle));
    if(verification.shop.id!==manifest.shopId || verification.shop.myshopifyDomain!==shop ||
        verification.shop.currencyCode!=="NOK" || !scopes.has("write_products") ||
        ((production || manifest.images?.length) && !scopes.has("write_files")) ||
        (production && !(scopes.has("read_publications") || scopes.has("read_channels")))) {
      throw new Error("Shopify pilot preflight failed");
    }
    if(production || manifest.images?.length) await read("query SnakeFilePreflight { files(first:1){pageInfo{hasNextPage}} }",{});
    if (production) {
      const { metafieldDefinitions } = await read(`query SnakeRegistrationDefinition {
        metafieldDefinitions(first:2,ownerType:PRODUCT,namespace:"$app:snake_4a",key:"registration_id"){
          nodes{type{name} capabilities{uniqueValues{enabled}}} pageInfo{hasNextPage}
        }
      }`, {}) as { metafieldDefinitions: {
        nodes: {type:{name:string};capabilities:{uniqueValues:{enabled:boolean}}}[]; pageInfo:{hasNextPage:boolean};
      } };
      if (metafieldDefinitions.nodes.length !== 1 || metafieldDefinitions.pageInfo.hasNextPage !== false ||
          metafieldDefinitions.nodes[0].type.name !== "id" ||
          metafieldDefinitions.nodes[0].capabilities.uniqueValues.enabled !== true) {
        throw new Error("Shopify registration identity definition missing");
      }
    }
  });
  const verifyUnpublished=async(product:string)=>{
    if (!production) {
      if(!gate().checkedUnpublished?.includes(product)) throw new Error("Manual channel confirmation pending");
      return;
    }
    const catalogs = ["APP", "MARKET", "COMPANY_LOCATION", "NONE"] as const;
    const fields = catalogs.map(type => `channel_${type}: resourcePublicationsV2(first:1,onlyPublished:false,catalogType:${type}){
      nodes{isPublished} pageInfo{hasNextPage}
    }`).join("\n");
    const result = await read(`query SnakePublicationCheck($id:ID!){product(id:$id){id ${fields}}}`, {id:product}) as {
      product: ({id:string} & Record<`channel_${typeof catalogs[number]}`, {nodes:unknown[];pageInfo:{hasNextPage:boolean}}>) | null;
    };
    const verified = result.product;
    if (!verified || verified.id !== product || catalogs.some(type => {
      const channel = verified[`channel_${type}`];
      return !channel || channel.nodes.length || channel.pageInfo.hasNextPage !== false;
    })) throw new Error("Shopify channel state differs");
  };
  const quick=shopifyRegistrationProvider({
    read,mutate,verifyUnpublished,namespace:"$app:snake_4a",
    withExclusiveCatalogEdits:async run=>{gate();await run();},
  });
  const full=shopifyFullProvider({read,mutate,register:quick.register,verifyUnpublished});
  const fingerprint=(input:FullInput)=>createHash("sha256").update(JSON.stringify(normalizeFull(input))).digest("hex");
  const quickDigest=(line:RegistrationInput)=>registrationFingerprint(normalizeRegistration(line));
  return {
    full,quick,
    fullId:manifest.full?.id,
    authorizeFull(id:string,input:FullInput){
      const approved=gate().full;
      if(!approved||approved.id!==id||approved.fingerprint!==fingerprint(input)||(!production && input.variants.length!==4)) {
        throw new Error("Unapproved product specification");
      }
    },
    resolveQuick(lines:RegistrationInput[]){
      const found=gate().quick?.find(session=>JSON.stringify(session.fingerprints)===JSON.stringify(lines.map(quickDigest)));
      if(!found||!registrationIdPattern.test(found.id)) throw new Error("Unapproved quick registration");
      return found.id;
    },
    authorizeQuick(id:string,index:number,line:RegistrationInput){
      const session=gate().quick?.find(session=>session.id===id); const fingerprint=quickDigest(line); if(!session || (session.fingerprints[index]!==fingerprint && session.corrections?.[String(index)]!==fingerprint)) throw new Error("Unapproved quick registration line");
    },
    approveImage(input:Omit<ApprovedFile,"id">){
      const approved=gate().images?.find(file=>file.digest===input.digest && file.mime===input.mime && file.bytes===input.bytes);
      if(!approved||!registrationIdPattern.test(approved.id)) throw new Error("Unapproved pilot image");
      return approved;
    },
  };
}
