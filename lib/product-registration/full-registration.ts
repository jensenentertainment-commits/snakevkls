import type { RegistrationInput } from "./engine.ts";

export const FULL_VARIANTS = 50;
export const FULL_IMAGES = 10;
export const IMAGE_BYTES = 10_000_000;
export const FULL_REQUEST_BYTES = 100_000;
export const MAX_OPTION_AXES = 3;

export type Axis = { name: string; values: string[] };
export type FullImage = { name: string; alt: string; id: string };
export type FullVariant = Omit<RegistrationInput, "title" | "tags">;
export type FullInput = {
  title: string; description: string; vendor: string; category: string; productType: string;
  shopifyCategoryId?: string; tags: string[]; axes: Axis[]; variants: FullVariant[]; images: FullImage[];
};
export type FullResult = {
  id: string; title: string;
  variants: { id: string; name: string; sku: string | null; barcode: string | null; costMinor?: number }[];
};

export function combinations(axes: Axis[]): string[][] {
  const size = axes.reduce((total, axis) => total * axis.values.length, 1);
  if (!size || size > FULL_VARIANTS || axes.length > MAX_OPTION_AXES) return [];
  return axes.reduce<string[][]>((rows, axis) => rows.flatMap(row => axis.values.map(value => [...row, value])), [[]]);
}

export const variantName = (values: string[]) => values.length ? values.join(" / ") : "Standardvariant";

export const categoryIdPattern = /^gid:\/\/shopify\/TaxonomyCategory\/[a-z0-9-]+$/;
export type CategoryChoice = { id: string; name: string };
export type FullProgress = {
  id: string; title: string; state: "running" | "waiting" | "rejected" | "synced";
  variants: { total: number; verified: number };
  images: { total: number; verified: number };
  step?: string;
};
export function resolveMatrixDefaults<T extends { cost: string; skuMode?: "none" | "manual" | "automatic" }>(
  line: T & { costMode?: "inherit" | "none" | "own" },
  defaults: { cost: string; sku: "none" | "automatic" }, canReadCost: boolean,
) {
  return { ...line, skuMode: line.skuMode ?? defaults.sku,
    cost: !canReadCost || line.costMode === "none" ? "" : line.costMode === "own" ? line.cost : defaults.cost };
}
