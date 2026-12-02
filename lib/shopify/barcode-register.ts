type Request = (query: string, variables: Record<string, string | null>) => Promise<unknown>;

const statuses = ["active", "archived", "draft", "unlisted"] as const;
const countQuery = "query CountBarcodeProducts($filter: String!) { productsCount(query: $filter) { count precision } }";
const variantsQuery = `query ScanBarcodeRegister($cursor: String, $filter: String!) {
  productVariants(first: 35, after: $cursor, sortKey: ID, query: $filter) {
    pageInfo { hasNextPage endCursor }
    nodes { id product { id status } barcodes(first: 20) { nodes { value } pageInfo { hasNextPage } } }
  }
}`;

export async function scanShopifyBarcodeRegister(request: Request) {
  const observedAt = Date.now();
  const variants = new Map<string, string[]>();
  const activeVariants = new Set<string>();
  const owners = new Map<string, string[]>();
  let pages = 0;
  for (const status of statuses) {
    const count = async () => {
      const result = await request(countQuery, { filter: "status:" + status }) as {
        productsCount?: { count: number; precision: string };
      };
      if (result.productsCount?.precision !== "EXACT" || !Number.isSafeInteger(result.productsCount.count) ||
          result.productsCount.count < 0) throw new Error("Shopify product coverage could not be verified");
      return result.productsCount.count;
    };
    const expected = await count();
    const products = new Set<string>();
    const cursors = new Set<string>();
    let cursor: string | null = null;
    do {
      if (++pages > 750) throw new Error("Shopify barcode scan exceeded its page budget");
      const data = await request(variantsQuery, { cursor, filter: "product_status:" + status }) as {
        productVariants?: {
          pageInfo: { hasNextPage: boolean; endCursor: string | null };
          nodes: Array<{ id: string; product: { id: string; status: string };
            barcodes: { nodes: Array<{ value: string }>; pageInfo: { hasNextPage: boolean } } }>;
        };
      };
      const result = data.productVariants;
      if (!Array.isArray(result?.nodes) || typeof result.pageInfo?.hasNextPage !== "boolean") {
        throw new Error("Incomplete Shopify variant page");
      }
      for (const node of result.nodes) {
        if (!/^gid:\/\/shopify\/ProductVariant\/\d+$/.test(node?.id) || variants.has(node.id) ||
            node.product?.status !== status.toUpperCase() || !/^gid:\/\/shopify\/Product\/\d+$/.test(node.product.id) ||
            node.barcodes?.pageInfo?.hasNextPage !== false || !Array.isArray(node.barcodes.nodes) ||
            node.barcodes.nodes.some(entry => typeof entry?.value !== "string")) {
          throw new Error("Incomplete or inconsistent Shopify barcode record");
        }
        products.add(node.product.id);
        const values = [...new Set(node.barcodes.nodes.map(entry => entry.value))];
        variants.set(node.id, values);
        if (status === "active") activeVariants.add(node.id);
        for (const value of values) {
          const key = value.trim().toUpperCase();
          const matches = owners.get(key) ?? [];
          matches.push(node.id);
          owners.set(key, matches);
        }
      }
      cursor = result.pageInfo.hasNextPage ? result.pageInfo.endCursor : null;
      if (result.pageInfo.hasNextPage && (!cursor || !result.nodes.length || cursors.has(cursor))) {
        throw new Error("Shopify variant pagination could not be completed");
      }
      if (cursor) cursors.add(cursor);
    } while (cursor);
    if (products.size !== expected || await count() !== expected) {
      throw new Error("Shopify product coverage changed during the barcode scan");
    }
  }
  return { complete: true as const, observedAt, codes: new Set(owners.keys()), owners, variants, activeVariants };
}
