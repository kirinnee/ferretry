/**
 * THE DIFF DRAWS NO PART. Durian's diff view imports `ALL_PARTS` (every part: terminal, charts, 3D, maps, video) from its
 * `react/index`; `vite-durian-diff.ts` points that one import here. A part with no component is drawn as its plain words,
 * which is also how a stranger's part is kept dead: nothing in it runs, asks or presses.
 */
export const ALL_PARTS: Record<string, never> = {};
