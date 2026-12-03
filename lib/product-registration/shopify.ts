import { scanShopifyBarcodeRegister } from "../shopify/barcode-register.ts";
import { normalizedSku, type ObservedRegistration, type RegistrationShopify } from "./engine.ts";

type Request = (query: string, variables: Record<string, unknown>) => Promise<unknown>;
type Variant = {
  id: string; sku: string | null; price: string; taxable: boolean;
  barcodes: { nodes: { value: string }[]; pageInfo: { hasNextPage: boolean } };
  inventoryItem: { id: string; unitCost: { amount: string; currencyCode: string } | null };
};
type Product = {
  id: string; handle: string; title: string; status: string; onlineStoreUrl: string | null; tags: string[];
  metafield: { type: string; value: string } | null;
  variantsCount: { count: number; precision: string };
  variants: { nodes: Variant[]; pageInfo: { hasNextPage: boolean } };
};


const key = "registration_id";
const handleFor = (id: string) => "snake-registration-" + id;
function money(minor: number) {
  const amount = String(minor).padStart(3, "0");
  return amount.slice(0, -2) + "." + amount.slice(-2);
}

export function shopifyRegistrationProvider(options: {
  read: Request;
  namespace?: string;
  mutate: Request;
  withExclusiveCatalogEdits: RegistrationShopify["withExclusiveCatalogEdits"];
  // Verifies all channels with a read-only mechanism. Missing coverage must reject.
  verifyUnpublished: (productId: string) => Promise<void>;
}): RegistrationShopify {
  const namespace = options.namespace ?? "$app:snake_registration";
  async function mutate(query: string, variables: Record<string, unknown>) {
    try {
      return await options.mutate(query, variables);
    } catch {
      // External diagnostics may echo prices or other submitted fields.
      throw new Error("Shopify write outcome requires reconciliation");
    }
  }
  return {
    withExclusiveCatalogEdits: options.withExclusiveCatalogEdits,
    async register() {
      const skuOwners = new Map<string, string[]>();
      const registry = await scanShopifyBarcodeRegister(async (query, variables) => {
        if (!query.startsWith("query ScanBarcodeRegister(")) return options.read(query, variables);
        const selection = "nodes { id product";
        if (!query.includes(selection)) throw new Error("Barcode register selection changed");
        const data = await options.read(query.replace(selection, "nodes { id sku product"), variables) as {
          productVariants?: { nodes: { id: string; sku: string | null }[] };
        };
        for (const row of data.productVariants?.nodes ?? []) {
          if (row.sku !== null && typeof row.sku !== "string") throw new Error("Shopify SKU coverage is incomplete");
          const sku = row.sku && normalizedSku(row.sku);
          if (sku) {
            const entries = skuOwners.get(sku) ?? [];
            entries.push(row.id);
            skuOwners.set(sku, entries);
          }
        }
        return data;
      });
      if (Date.now() - registry.observedAt > 90_000) throw new Error("Shopify catalog snapshot expired");
      return { skuOwners, barcodeOwners: registry.owners };
    },
    async find(id): Promise<ObservedRegistration | null> {
      const data = await options.read(`query RegistrationLookup($identifier: ProductIdentifierInput!, $ns: String!, $key: String!) {
        shop { currencyCode }
        productByIdentifier(identifier:$identifier) {
          id handle title status onlineStoreUrl tags metafield(namespace:$ns,key:$key){ type value }
          variantsCount { count precision }
          variants(first:2) {
            pageInfo { hasNextPage }
            nodes { id sku price taxable inventoryItem { id unitCost { amount currencyCode } }
              barcodes(first:20){ nodes { value } pageInfo { hasNextPage } } }
          }
        }
      }`, { identifier: { customId: { namespace, key, value: id } }, ns: namespace, key }) as {
        shop?: { currencyCode: string }; productByIdentifier?: Product | null;
      };
      if (data.productByIdentifier === null) {
        const byHandle = await options.read(
          "query RegistrationHandle($identifier:ProductIdentifierInput!){productByIdentifier(identifier:$identifier){id}}",
          { identifier: { handle: handleFor(id) } },
        ) as { productByIdentifier?: { id: string } | null };
        if (byHandle.productByIdentifier !== null) throw new Error("Registration handle needs reconciliation");
        return null;
      }
      const product = data.productByIdentifier;
      const variant = product?.variants?.nodes?.[0];
      if (!product || product.handle !== handleFor(id) || product.metafield?.type !== "id" ||
          product.variantsCount?.count !== 1 || product.variantsCount.precision !== "EXACT" ||
          product.variants.pageInfo?.hasNextPage !== false || product.variants.nodes.length !== 1 || !variant ||
          variant.barcodes?.pageInfo?.hasNextPage !== false || !Array.isArray(variant.barcodes.nodes) ||
          variant.barcodes.nodes.some(entry => typeof entry?.value !== "string") ||
          !Array.isArray(product.tags) || product.tags.some(tag => typeof tag !== "string") ||
          !variant.inventoryItem || (variant.inventoryItem.unitCost !== null &&
            variant.inventoryItem.unitCost?.currencyCode !== data.shop?.currencyCode) ||
          typeof variant.price !== "string" || typeof variant.taxable !== "boolean" ||
          (variant.sku !== null && typeof variant.sku !== "string") || !data.shop?.currencyCode) {
        throw new Error("Incomplete or inconsistent Shopify registration readback");
      }
      await options.verifyUnpublished(product.id);
      return {
        registrationId: product.metafield.value, productId: product.id, variantId: variant.id,
        inventoryItemId: variant.inventoryItem.id, title: product.title, status: product.status,
        variantCount: 1, currency: data.shop.currencyCode, tags: product.tags,
        sku: variant.sku || null, barcodes: variant.barcodes.nodes.map(entry => entry.value),
        price: variant.price, taxable: variant.taxable, cost: variant.inventoryItem.unitCost?.amount ?? null,
        onlineStoreUrl: product.onlineStoreUrl,
      };
    },
    async create(job) {
      const data = await mutate(`mutation CreateSnakeProduct($product: ProductCreateInput!) {
        productCreate(product:$product){ product { id } userErrors { field message } }
      }`, { product: { title: job.specification.title, handle: handleFor(job.id), status: "ACTIVE",
        tags: job.specification.tags, metafields: [{ namespace, key, type: "id", value: job.id }] } }) as {
        productCreate?: { product?: { id: string }; userErrors?: unknown[] };
      };
      if (!data.productCreate?.product?.id || data.productCreate.userErrors?.length !== 0) {
        throw new Error("Shopify creation was not acknowledged");
      }
    },
    async configure(job) {
      const { priceMinor, taxable, costMinor, barcode } = job.specification;
      if (!job.remoteProductId || !job.remoteVariantId) throw new Error("Missing verified Shopify variant");
      const variant = {
        id: job.remoteVariantId, price: money(priceMinor),

        ...(taxable !== undefined ? { taxable } : {}),
        ...(job.sku !== null || costMinor !== undefined ? { inventoryItem: {
          ...(job.sku === null ? {} : { sku: job.sku }),
          ...(costMinor === undefined ? {} : { cost: money(costMinor) }),
        } } : {}),
        ...(barcode.mode === "manufacturer" ? { barcodes: [{ value: barcode.value }] } : {}),
      };
      const data = await mutate(`mutation ConfigureSnakeVariant($id:ID!, $variants:[ProductVariantsBulkInput!]!) {
        productVariantsBulkUpdate(productId:$id,variants:$variants,allowPartialUpdates:false) {
          productVariants { id } userErrors { field message }
        }
      }`, { id: job.remoteProductId, variants: [variant] }) as {
        productVariantsBulkUpdate?: { productVariants?: { id: string }[]; userErrors?: unknown[] };
      };
      const result = data.productVariantsBulkUpdate;
      if (result?.userErrors?.length !== 0 || result.productVariants?.length !== 1 ||
          result.productVariants[0].id !== job.remoteVariantId) {
        throw new Error("Shopify variant configuration was not acknowledged");
      }
    },
  };
}
