/**
 * Paper grain: a small tile of short fibres, one light and one dark. Plain strokes, no filter and no bitmap, so it
 * costs a pattern fill and nothing else. The numbers come from a fixed seed, so the tile is the same on every machine
 * (a test and the generated icons rely on that).
 */
const TILE = 96;

const fibres = (count: number, next: () => number): string => {
  let d = 'M0 0';
  let px = 0;
  let py = 0;
  for (let i = 0; i < count; i++) {
    const x = Math.round(next() * TILE);
    const y = Math.round(next() * TILE);
    const dx = Math.round(3 + next() * 7);
    const dy = Math.round((next() - 0.5) * 5);
    d += `m${x - px} ${y - py}l${dx} ${dy}`;
    px = x + dx;
    py = y + dy;
  }
  return d.replace(/ -/g, '-');
};

let cached: { readonly light: string; readonly dark: string } | undefined;

/** The two stroke paths of the paper tile (a Park-Miller generator, seed 7). */
export function paperFibres(): { readonly light: string; readonly dark: string } {
  if (cached === undefined) {
    let seed = 7;
    const next = (): number => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    cached = { light: fibres(170, next), dark: fibres(170, next) };
  }
  return cached;
}

export const PAPER_TILE = TILE;
