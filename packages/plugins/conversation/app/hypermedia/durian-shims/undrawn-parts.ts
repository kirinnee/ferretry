/**
 * THE PARTS THE STRICT ENTRY NAMES AND THIS APP DOES NOT DRAW FROM IT. `durian-markdown/react/strict` lists every part Durian has, and some of their
 * modules are declared to have effects, so a bundler keeps them, and the 3D and stage engines behind them, whoever imports the entry for
 * one other part. Those we draw come from late chunks of our own (`late-chart.tsx`, `late-animation.tsx`, `late-diagram.tsx`), and the others are code
 * (`held-fence-parse.ts`), so `vite-durian.ts` resolves the entry's imports of them to this file.
 */
const Undrawn = (): null => null;

export const CodeWalkPart = Undrawn;
export const ChartPart = Undrawn;
export const AnimationPart = Undrawn;
export const DiagramPart = Undrawn;
export const SvgPart = Undrawn;
export const InteractiveStill = Undrawn;

// The two engines an animation was drawn by before its present one (`react/animation.tsx`): never chosen here, and as large as it.
export const Animation = Undrawn;
export const Stage = Undrawn;
