export type BarcodeCandidate = { productId: string; code: string };
export type BarcodePreviewRow = BarcodeCandidate & { available: boolean };

/** Dry run over a catalog snapshot. The reservation transaction rechecks availability. */
export function previewBarcodeCandidates(
  variants: { id: string; active: boolean; barcodeValues: readonly string[] }[],
  candidates: readonly BarcodeCandidate[],
  reservedCodes: ReadonlySet<string>,
): BarcodePreviewRow[] {
  const byId = new Map(variants.map(variant => [variant.id, variant]));
  const busyCodes = new Set([...reservedCodes, ...variants.flatMap(variant => variant.barcodeValues)]);
  const variantCounts = new Map<string, number>();
  const codeCounts = new Map<string, number>();
  for (const { productId, code } of candidates) {
    variantCounts.set(productId, (variantCounts.get(productId) ?? 0) + 1);
    codeCounts.set(code, (codeCounts.get(code) ?? 0) + 1);
  }
  return candidates.map(candidate => {
    const variant = byId.get(candidate.productId);
    return {
      ...candidate,
      available: Boolean(variant?.active && variant.barcodeValues.every(code => !code.trim()) &&
        candidate.code.trim() && !busyCodes.has(candidate.code) &&
        codeCounts.get(candidate.code) === 1 && variantCounts.get(candidate.productId) === 1),
    };
  });
}
