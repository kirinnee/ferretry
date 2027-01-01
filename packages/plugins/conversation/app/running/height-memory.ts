/**
 * THE HEIGHT AN INTERACTIVE PART LAST HAD, so one that comes back takes its place at once and the text under it does not jump. Most are seen more than
 * once (a tab switched, a chat opened again), each time as a new frame. Kept by what the part says, not by where it stands; it is a guess for another
 * width, and the page's own report takes its place. In memory only, the oldest out first.
 */

/** How many heights are kept. A few kilobytes. */
const HEIGHTS_KEPT = 256;

const heights = new Map<string, number>();

/** FNV-1a over UTF-16 code units: a cheap, stable key for a source of up to a few hundred KiB. */
const hash = (text: string): string => {
  let value = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    value ^= text.charCodeAt(index);
    value = Math.imul(value, 0x01000193);
  }
  return (value >>> 0).toString(36);
};

/** What a page is remembered by: its length and its hash. */
export const heightKey = (page: string): string => `${page.length}:${hash(page)}`;

/** The height `key` last drew at, or null when it has not drawn this session. */
export function recallHeight(key: string): number | null {
  return heights.get(key) ?? null;
}

/** Record a drawn height. A non-finite or non-positive one is not a height and is ignored. */
export function rememberHeight(key: string, height: number): void {
  if (!Number.isFinite(height) || height <= 0) return;
  const rounded = Math.round(height);
  heights.delete(key);
  heights.set(key, rounded);
  while (heights.size > HEIGHTS_KEPT) {
    const oldest = heights.keys().next().value;
    if (oldest === undefined) break;
    heights.delete(oldest);
  }
}
