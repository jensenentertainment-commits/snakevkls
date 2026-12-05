import "server-only";
import { Pool } from "pg";
import { registrationDatabaseCa } from "./database-ca.ts";

export const productionShop = "245830-2.myshopify.com";
const productionOrigin = "https://snakevkls-yh9b.vercel.app";
const project = "gcjvaeqjkrrrzrdccrrv";

function productionRegistrationEnabled() {
  return process.env.NODE_ENV === "production" && process.env.VERCEL_ENV === "production" &&
    process.env.SNAKE_4_REGISTRATION_ENABLED === "1";
}

export function productionPreflightHost(request: Pick<Request, "headers">) {
  return productionRegistrationEnabled() && request.headers.get("host") === new URL(productionOrigin).host;
}

export function productionRegistrationConfig() {
  if (!productionRegistrationEnabled() ||
      process.env.NEXT_PUBLIC_SUPABASE_URL !== "https://" + project + ".supabase.co" ||
      process.env.SNAKE_4_SHOPIFY_SHOP !== productionShop) return null;
  const shopId = process.env.SNAKE_4_SHOPIFY_SHOP_ID;
  const clientId = process.env.SNAKE_4_SHOPIFY_CLIENT_ID;
  const clientSecret = process.env.SNAKE_4_SHOPIFY_CLIENT_SECRET;
  const manifest = process.env.SNAKE_4_REGISTRATION_APPROVAL;
  const ca = registrationDatabaseCa(process.env.SNAKE_4_REGISTRATION_DATABASE_CA_PEM);
  if (!shopId || !/^gid:\/\/shopify\/Shop\/\d+$/.test(shopId) || !clientId || !clientSecret || !manifest || !ca) return null;
  try {
    const database = new URL(process.env.SNAKE_4_REGISTRATION_DATABASE_URL ?? "");
    if (database.protocol !== "postgresql:" || database.hostname !== "aws-0-eu-west-1.pooler.supabase.com" ||
        database.port !== "5432" || database.pathname !== "/postgres" || database.hash || database.search ||
        database.username !== "snake_registration_login." + project || !database.password) return null;
    return { databaseUrl: database.href, origin: productionOrigin, shop: productionShop, shopId, clientId, clientSecret, manifest, ca };
  } catch { return null; }
}

export function localRegistrationConfigured() {
  if (process.env.NODE_ENV !== "development" || process.env.QUICK_REGISTRATION_SIMULATOR !== "1") return false;
  try {
    const url = new URL(process.env.QUICK_REGISTRATION_DATABASE_URL ?? "");
    return ["postgres:", "postgresql:"].includes(url.protocol) && url.hostname === "127.0.0.1" &&
      url.pathname === "/snake_phase4b_test" && !!url.port && !url.search && !url.hash;
  } catch { return false; }
}

export function registrationConfigured() {
  return localRegistrationConfigured() || productionRegistrationConfig() !== null;
}

export function registrationRequestAllowed(request: Pick<Request, "headers">, sameOrigin = true) {
  const host = request.headers.get("host");
  const production = productionRegistrationConfig();
  if (production) return host === new URL(production.origin).host &&
    (!sameOrigin || request.headers.get("origin") === production.origin);
  return localRegistrationConfigured() && !!host && /^(localhost|127[.]0[.]0[.]1)(:\d{1,5})?$/.test(host) &&
    (!sameOrigin || request.headers.get("origin") === "http://" + host);
}
let pool: Pool | undefined;
export function registrationDatabase() {
  const production = productionRegistrationConfig();
  if (!production && !localRegistrationConfigured()) throw new Error("Registrering er sperret.");
  return pool ??= new Pool({
    connectionString: production?.databaseUrl ?? process.env.QUICK_REGISTRATION_DATABASE_URL,
    ssl: production ? { ca: production.ca, rejectUnauthorized: true } : undefined,
    max: 5, connectionTimeoutMillis: 5000, statement_timeout: 8000, allowExitOnIdle: true,
    options: "-c client_encoding=UTF8",
  });
}
