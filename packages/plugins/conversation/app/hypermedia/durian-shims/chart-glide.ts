/**
 * HOW A CHART GOES FROM ONE STATE TO THE NEXT (a slider moved, a step), WITHOUT DURIAN'S STAGE. Its chart takes one function for this from the
 * stage renderer (`engine/render/svg.tsx`), and that import brings the whole animation engine with it: 130 KB gzip for a chart that has none.
 * `vite-durian.ts` resolves that import, and only that one, to this module: what is the same in both states stands still, what changed
 * fades out where it was and in where it goes. Under reduced motion the chart never asks.
 */
interface Shape {
  readonly key: string;
}
interface Shown<Drawn extends Shape> {
  readonly p: Drawn;
  /** How visible it is, 0 to 1. */
  readonly o: number;
  readonly key: string;
  readonly side?: 'out' | 'in';
}

/** A drawing is compared on every frame of a change, so what it is made of is written down once. */
const written = new WeakMap<Shape, string>();
function textOf(shape: Shape): string {
  const known = written.get(shape) ?? JSON.stringify(shape);
  written.set(shape, known);
  return known;
}

/** What is drawn `t` (0 to 1) of the way from the shapes `from` to the shapes `to`. */
export function tweenFrames<Drawn extends Shape>(
  from: readonly Drawn[],
  to: readonly Drawn[],
  t: number,
): readonly Shown<Drawn>[] {
  if (t >= 1 || from === to) return to.map(p => ({ p, o: 1, key: p.key }));
  const before = new Map(from.map(p => [p.key, textOf(p)]));
  const after = new Map(to.map(p => [p.key, textOf(p)]));
  return [
    ...from
      .filter(p => after.get(p.key) !== textOf(p))
      .map(p => ({ p, o: 1 - t, key: `${p.key}~out`, side: 'out' as const })),
    ...to.map(p =>
      before.get(p.key) === textOf(p) ? { p, o: 1, key: p.key } : { p, o: t, key: p.key, side: 'in' as const },
    ),
  ];
}
