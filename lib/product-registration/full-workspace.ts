import "server-only";

import type { ProductRow } from "../../app/components/products/types.ts";
import { normalizeRegistration, normalizedSku, registrationIdPattern } from "./engine.ts";
import { categoryIdPattern, combinations, FULL_IMAGES, MAX_OPTION_AXES, variantName,
  type FullInput } from "./full-registration.ts";
import { registrationDatabase } from "./runtime.ts";
import { requireRegistrant } from "./store.ts";

export const fullDatabase = registrationDatabase;

function text(value: unknown, max: number) {
  if (typeof value !== "string" || value.length > max || /\x00/.test(value)) throw new Error("Ugyldig tekstfelt.");
  return value.trim();
}

export function imageSignature(content: Buffer) {
  if (content.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))) return "png";
  if (content.subarray(0, 3).equals(Buffer.from("ffd8ff", "hex"))) return "jpeg";
  if (content.toString("ascii", 0, 4) === "RIFF" && content.toString("ascii", 8, 12) === "WEBP") return "webp";
  return null;
}

export function normalizeFull(input: FullInput): FullInput {
  const title = text(input.title, 255);
  if (!Array.isArray(input.axes) || input.axes.length > MAX_OPTION_AXES) throw new Error("Ugyldige variantvalg.");
  const axes = input.axes.map(axis => {
    if (!Array.isArray(axis.values) || !axis.values.length || axis.values.length > 50) throw new Error("Legg inn variantverdier.");
    const name = text(axis.name, 50);
    const values = axis.values.map(value => text(value, 100));
    if (!name || values.includes("") || new Set(values.map(normalizedSku)).size !== values.length) throw new Error("Ugyldige eller doble variantverdier.");
    return { name, values };
  });
  if (new Set(axes.map(axis => normalizedSku(axis.name))).size !== axes.length) throw new Error("Variantvalgene må ha unike navn.");
  const matrix = combinations(axes);
  if (!matrix.length || !Array.isArray(input.variants) || input.variants.length !== matrix.length ||
      new Set(matrix.map(variantName)).size !== matrix.length) throw new Error("Kontroller variantmatrisen.");
  if (!Array.isArray(input.tags) || !Array.isArray(input.images) || input.images.length > FULL_IMAGES) {
    throw new Error("Kontroller tagger og produktbilder.");
  }
  const normalized = input.variants.map(variant => normalizeRegistration({ ...variant, title, tags: input.tags }));
  const skuKeys = normalized.flatMap(v => v.sku.mode === "manual" ? [normalizedSku(v.sku.value)] : []);
  const codeKeys = normalized.flatMap(v => v.barcode.mode === "manufacturer" ? [normalizedSku(v.barcode.value)] : []);
  if (new Set(skuKeys).size !== skuKeys.length || new Set(codeKeys).size !== codeKeys.length) throw new Error("SKU og strekkode må være entydige i matrisen.");
  const images = input.images.map(image => {
    if (typeof image.id !== "string" || !registrationIdPattern.test(image.id)) throw new Error("Ugyldig bildereferanse.");
    return { id: image.id, name: text(image.name, 255), alt: text(image.alt, 255) };
  });
  if (new Set(images.map(image => image.id)).size !== images.length) throw new Error("Doble bildereferanser.");
  if (input.shopifyCategoryId !== undefined && (typeof input.shopifyCategoryId !== "string" ||
      !categoryIdPattern.test(input.shopifyCategoryId))) throw new Error("Ugyldig Shopify-kategori.");
  return { title, axes, tags: normalized[0].tags, images, shopifyCategoryId: input.shopifyCategoryId,
    description: text(input.description, 10000), vendor: text(input.vendor, 255), category: text(input.category, 255),
    productType: text(input.productType, 255),
    variants: normalized.map(({ priceMinor, sku, barcode, costMinor, taxable }) => ({ priceMinor, sku, barcode, costMinor, taxable })) };
}

export async function fullRegistrationVariant(actor: string, id: string, variant: string, code?: string) {
  if (![actor,id,variant].every(value => registrationIdPattern.test(value))) return null;
  const pool = fullDatabase();
  const client = await pool.connect();
  try {
    await client.query("select private.guard_product_registration_v1()");
    await requireRegistrant(client, actor);
    const member = await client.query<Pick<FullInput, "description" | "category" | "images">>(`select
      f.specification->>'description' as description,f.specification->>'category' as category,
      f.specification->'images' as images from private.full_registration_products f,
      jsonb_array_elements(f.result->'variants') v where f.id=$1 and f.actor_id=$2 and v->>'id'=$3`, [id,actor,variant]);
    if (!member.rowCount) return null;
    if (code !== undefined) return (await client.query<{ok: boolean}>(
      "select public.validate_product_label_codes_v1($1::jsonb) as ok",
      [JSON.stringify([{ id: variant, code }])])).rows[0];
    const { rows } = await client.query<ProductRow>(`select p.id,p.product_name,p.variant_name,p.sku,p.active,p.image_url,
      p.vendor,p.product_type,p.shopify_quantity,p.shopify_price_minor::float8,p.shopify_price_currency,p.barcode_values,
      p.barcode_coverage,p.product_tags,p.product_tags_observed,array(select distinct code from unnest(p.barcode_values) code where exists(
        select from public.products other where other.id<>p.id and other.barcode_values @> array[code])) as shared_barcode_values,
      '[]'::jsonb as product_collections,'[]'::jsonb as inventory
      from public.products p where p.id=$1 and p.active`, [variant]);
    return rows[0] && { product: rows[0], details: member.rows[0] };
  } finally { client.release(); }
}
