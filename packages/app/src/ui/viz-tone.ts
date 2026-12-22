/** The theme's chart colour for the n-th series (`--viz-1`..`--viz-6`, wrapping), so every chart orders colours alike. */
export const vizTone = (index: number): string => `var(--viz-${String((((index % 6) + 6) % 6) + 1)})`;
