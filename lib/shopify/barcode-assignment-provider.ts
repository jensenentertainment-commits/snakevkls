import { AssignmentRejected, type BarcodeAssignmentProvider } from "../inventory/barcode-assignment.ts";

const barcodeSelection = "barcodes(first:20){nodes{value} pageInfo{hasNextPage}}";
const variantSelection = "id product{id status} " + barcodeSelection;
type Variant = {
  id: string;
  product: { id: string; status: string };
  barcodes: { nodes: { value: string }[]; pageInfo: { hasNextPage: boolean } };
};
type ShopifyRequest = (query: string, variables: Record<string, unknown>) => Promise<unknown>;

function barcodeValues(variant: Variant) {
  if (!Array.isArray(variant.barcodes?.nodes) || variant.barcodes.nodes.length > 20 ||
      variant.barcodes.pageInfo?.hasNextPage !== false ||
      variant.barcodes.nodes.some(entry => typeof entry?.value !== "string")) {
    throw new Error("Incomplete Shopify barcode list");
  }
  return variant.barcodes.nodes.map(entry => entry.value);
}

/** Only wired with an approved exclusive catalog editing window. */
export function shopifyBarcodeAssignmentProvider(
  request: ShopifyRequest,
  withExclusiveCatalogEdits: (run: () => Promise<void>) => Promise<void>,
  authoritativeLookup?: (code: string) => Promise<readonly string[]>,
): BarcodeAssignmentProvider {
  async function readVariant(id: string) {
    const data = await request("query ReadBarcodeVariant($id:ID!){productVariant(id:$id){" + variantSelection + "}}", { id }) as {
      productVariant?: Variant;
    };
    const variant = data.productVariant;
    if (variant?.id !== id || !/^gid:\/\/shopify\/Product\/\d+$/.test(variant.product?.id)) {
      throw new Error("Unexpected Shopify variant identity");
    }
    return { productId: variant.product.id, active: variant.product.status === "ACTIVE", values: barcodeValues(variant) };
  }

  async function findCode(code: string) {
    if (authoritativeLookup) return authoritativeLookup(code);
    const escaped = code.replaceAll("\\","\\\\").replaceAll('"','\\"');
    const query = 'barcode:"' + escaped + '" product_status:active,archived,draft,unlisted';
    const data = await request("query FindBarcode($query:String!){productVariants(first:30,query:$query){nodes{" +
      variantSelection + "} pageInfo{hasNextPage}}}", { query }) as {
      productVariants?: { nodes: Variant[]; pageInfo: { hasNextPage: boolean } };
    };
    const result = data.productVariants;
    if (!Array.isArray(result?.nodes) || result.pageInfo?.hasNextPage !== false) {
      throw new Error("Barcode search could not prove catalog coverage");
    }
    return result.nodes.filter(variant => barcodeValues(variant).includes(code)).map(variant => variant.id);
  }

  return {
    async read(id) { return { ...await readVariant(id), complete: true }; },
    findCode,
    async addIfEmpty(variantId, code) {
      await withExclusiveCatalogEdits(async () => {
        const variant = await readVariant(variantId);
        if (!variant.active || variant.values.length || (await findCode(code)).length) {
          throw new AssignmentRejected("conflict");
        }
        const data = await request(
          "mutation AssignBarcode($product:ID!,$variants:[ProductVariantsBulkInput!]!){" +
          "productVariantsBulkUpdate(productId:$product,variants:$variants,allowPartialUpdates:false){" +
          "productVariants{id} userErrors{field message}}}",
          { product: variant.productId, variants: [{ id: variantId, barcodes: [{ value: code }] }] },
        ) as { productVariantsBulkUpdate?: { productVariants: { id: string }[]; userErrors: unknown[] } };
        const result = data.productVariantsBulkUpdate;
        if (Array.isArray(result?.userErrors) && result.userErrors.length &&
            (result.productVariants == null || result.productVariants.length === 0)) {
          throw new AssignmentRejected("error");
        }
        if (!Array.isArray(result?.userErrors) || result.userErrors.length ||
            result.productVariants?.length !== 1 || result.productVariants[0].id !== variantId) {
          throw new Error("Shopify barcode write was not acknowledged");
        }
      });
    },
  };
}
