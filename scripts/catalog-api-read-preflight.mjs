// Explicit, bounded READ ONLY probe. Never runs the sync worker or writes to Snake.
// Credentials stay in process memory; only contract booleans/counts are reported.
import nextEnv from '@next/env';
import { createClient } from '@supabase/supabase-js';
import { createCatalogRequest, fetchShopifyCatalogPage } from '../lib/shopify/catalog-source.ts';
import { mkdirSync, writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';
if (process.argv[2] !== '--read-only-2026-10') throw Error('Explicit read-only flag required');
nextEnv.loadEnvConfig(process.cwd(), false, { info() {}, error() {} });
const shop = process.env.SHOPIFY_STORE_DOMAIN;
assert.equal(shop, '245830-2.myshopify.com');
assert.equal(new URL(process.env.NEXT_PUBLIC_SUPABASE_URL).hostname, 'gcjvaeqjkrrrzrdccrrv.supabase.co');
const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY,
  { auth: { persistSession: false, autoRefreshToken: false } });
const { data: connection, error } = await db.from('shopify_connections')
  .select('access_token,inventory_location_id').eq('shop', shop).single();
if (error || !connection?.access_token || !connection.inventory_location_id) throw Error('Read-only connection lookup failed');
let calls = 0;
const versions = new Set();
const request = createCatalogRequest({ shop, apiVersion: '2026-10', accessToken: connection.access_token,
  deadlineMs: Date.now() + 90000, fetch: async (url, options) => {
    const body = JSON.parse(options.body);
    assert.match(body.query.trim(), /^(query\b|\{)/);
    assert.doesNotMatch(body.query, /\bmutation\b/);
    if (++calls > 12) throw Error('Read-only request budget exhausted');
    const response = await fetch(url, options);
    const served = response.headers.get('x-shopify-api-version');
    assert.equal(served, '2026-10', 'Actual served API version must match');
    versions.add(served);
    return response;
  } });
assert.equal(connection.inventory_location_id, 'gid://shopify/Location/85909340466');
const identity = await request('query { shop { myshopifyDomain } }', {});
assert.equal(identity.shop.myshopifyDomain, shop);
const first = await fetchShopifyCatalogPage({ cursor: null, locationId: connection.inventory_location_id, apiVersion: '2026-10', request });
let second = null;
if (first.hasNextPage) second = await fetchShopifyCatalogPage({ cursor: first.endCursor, locationId: connection.inventory_location_id, apiVersion: '2026-10', request });
if (second) assert.ok(second.variants.every(v => !first.variants.some(p => p.shopifyVariantId === v.shopifyVariantId)));
const schema = await request('query { __type(name: "ProductVariant") { fields { name type { kind name ofType { kind name } } } } products(first: 1, query: "status:active") { nodes { tags } } }', {});
const sampled = [...first.variants, ...(second?.variants ?? [])];
const codes = sampled.flatMap(variant => variant.barcodeValues ?? []);
const taggedVariants = sampled.filter(variant => variant.productTags?.length).length;
const multiBarcodeVariants = sampled.filter(variant => (variant.barcodeValues?.length ?? 0) > 1).length;
const barcode = schema.__type.fields.find(f => f.name === 'barcodes');
const report = { observedAt: new Date().toISOString(), readOnly: true, shopIdentityVerified: true,
  apiVersions: [...versions], calls, catalogPages: second ? 2 : 1,
  variantsValidated: first.variants.length + (second?.variants.length ?? 0),
  barcodeValuesObserved: codes.length, taggedVariants, multiBarcodeVariants,
  leadingZeroValues: codes.filter(code => /^0[0-9]/.test(code)).length,
  tagsReadable: Array.isArray(schema.products.nodes[0]?.tags),
  barcodeConnection: barcode?.type ?? null,
  limitations: ['Bounded catalog read, not a full sync', 'No barcode or tag import or writes', 'No database mutation'] };
mkdirSync('coverage/catalog-sync', { recursive: true });
writeFileSync('coverage/catalog-sync/api-2026-10-read.json', JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
assert.ok(codes.length && taggedVariants, 'Sample must contain real barcodes and product tags');
