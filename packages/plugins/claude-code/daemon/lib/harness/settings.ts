/** Copied from fleet's settings merger: objects merge; arrays, null and scalars replace. */
const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export function deepMergeSettings(
  base: Record<string, unknown>,
  overlay: Record<string, unknown>,
): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...base };
  for (const [key, overlayValue] of Object.entries(overlay)) {
    const baseValue = merged[key];
    merged[key] =
      isPlainObject(baseValue) && isPlainObject(overlayValue)
        ? deepMergeSettings(baseValue, overlayValue)
        : overlayValue;
  }
  return merged;
}

/** What a document says once, as the key an array element is de-duplicated by. */
const elementKey = (value: unknown): string => JSON.stringify(value);

/**
 * Claude's own rule for settings that come from several sources, measured on 2.1.327 (docs/repo-trust.md): an object merges key
 * by key, a scalar is taken from the higher source, and an ARRAY is the lower source's elements followed by the higher one's
 * with duplicates removed (hooks of every source run; permission lists add up). `top` wins.
 */
export function layerSettings(base: Record<string, unknown>, top: Record<string, unknown>): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...base };
  for (const [key, topValue] of Object.entries(top)) {
    const baseValue = merged[key];
    if (isPlainObject(baseValue) && isPlainObject(topValue)) merged[key] = layerSettings(baseValue, topValue);
    else if (Array.isArray(baseValue) && Array.isArray(topValue)) {
      const seen = new Set<string>();
      merged[key] = [...baseValue, ...topValue].filter(element => {
        const id = elementKey(element);
        if (seen.has(id)) return false;
        seen.add(id);
        return true;
      });
    } else merged[key] = topValue;
  }
  return merged;
}

/** The project documents (lowest precedence first) merged, then the launch's own overlay on top: the overlay always wins. */
export const pinnedOverlay = (
  documents: readonly unknown[],
  overlay: Record<string, unknown>,
): Record<string, unknown> =>
  layerSettings(
    documents.reduce<Record<string, unknown>>(
      (merged, document) => (isPlainObject(document) ? layerSettings(merged, document) : merged),
      {},
    ),
    overlay,
  );
