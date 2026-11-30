// Catalogue-only override. Other Shopify consumers retain their own configuration.
export function catalogApiVersion(env: Record<string, string | undefined>) {
  const version = env.SHOPIFY_CATALOG_API_VERSION ?? env.SHOPIFY_API_VERSION ?? "2026-04";
  if (!["2026-04", "2026-10"].includes(version)) {
    throw new Error("Katalogens Shopify API-versjon må være 2026-04 eller 2026-10");
  }
  return version;
}
