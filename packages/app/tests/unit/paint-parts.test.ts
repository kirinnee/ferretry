/**
 * PAINT ON THE PARTS keeps its promises (owner, 2026-12-22 "Strong"; the contract is the head of `paint/style.css`): the paper is
 * four small tiles served by the app itself, every rule belongs to Paint alone, nothing paints over the text with the global grain,
 * menus and fields stay plain, and reduced transparency / more contrast / forced colours get no tiles. Static: what the browser
 * draws (contrast on real pixels, focus, the speed table) is the browser files' and the review's.
 */
import { describe, expect, it } from 'bun:test';
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const dir = join(import.meta.dir, '../../src/theme/packs/style/paint');
const css = readFileSync(join(dir, 'style.css'), 'utf8');
const TILES = ['grain-light.webp', 'mottle-light.webp', 'grain-dark.webp', 'mottle-dark.webp'] as const;

/** A selector list split at its top-level commas (a comma inside :is( ) or :where( ) belongs to that selector). */
const splitList = (head: string): string[] => {
  const out: string[] = [];
  let depth = 0;
  let cur = '';
  for (const ch of head) {
    if (ch === '(' || ch === '[') depth += 1;
    if (ch === ')' || ch === ']') depth -= 1;
    if (ch === ',' && depth === 0) {
      out.push(cur.trim());
      cur = '';
    } else cur += ch;
  }
  out.push(cur.trim());
  return out.filter(s => s !== '');
};
/** The selectors of every style rule, also inside @media / @supports / @container (comments dropped). */
const allSelectors = (text: string): string[] => {
  const plain = text.replace(/\/\*[\s\S]*?\*\//gu, '');
  const out: string[] = [];
  for (const m of plain.matchAll(/(?:^|[};{])\s*([^@\s{};][^{};]*)\{/gu)) out.push(...splitList(m[1] ?? ''));
  return out.filter(s => !/^\d+%|^from$|^to$/u.test(s));
};

describe('Paint on the parts', () => {
  it('every rule belongs to Paint alone (the other styles do not move a pixel)', () => {
    expect(allSelectors('a,b{x:y} @media (x){c{y:z}}')).toEqual(['a', 'b', 'c']);
    const stray = allSelectors(css).filter(
      s => !/^(:root)?\[data-style='paint'\]|^\[data-swatch\]\[data-style='paint'\]/u.test(s),
    );
    expect(stray).toEqual([]);
  });

  it('the four tiles weigh 70 KB together, are plain url()s of this folder, and the dark one is chosen by [data-mode]', () => {
    const bytes = TILES.map(t => statSync(join(dir, t)).size);
    expect(bytes.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(70 * 1024);
    for (const t of TILES) expect(css).toContain(`url('./${t}')`);
    expect(css).toMatch(/\[data-mode='dark'\][^{]*\{[^}]*--pp-grain: url\('\.\/grain-dark\.webp'\)/u);
    expect(css).not.toMatch(/url\(\s*['"]?(https?:|\/\/)/u);
  });

  it('never borrows the global grain or overlay layers, which lie over the text', () => {
    expect(css).not.toMatch(/--grain-|--overlay/u);
  });

  it('keeps the border width of every painted box: the edge is drawn inside it', () => {
    const edge = /\.kt-groupcard[^{]*\{([^}]*)\}/u.exec(css)?.[1] ?? '';
    expect(edge).toContain('border-color: transparent');
    expect(edge).not.toMatch(/border(-width)?:\s*\S*px/u);
  });

  it('paints no menu, popover, toast, switch or field', () => {
    const painted = allSelectors(css).filter(s => /popover|menu|toast|switch|input|textarea|select|terminal/u.test(s));
    expect(painted).toEqual([]);
  });

  it('under reduced transparency, more contrast and forced colours there are no tiles and the edges are plain', () => {
    const block =
      /@media \(prefers-reduced-transparency: reduce\), \(prefers-contrast: more\), \(forced-colors: active\) \{([\s\S]*)\n\}\n?$/u.exec(
        css,
      )?.[1];
    expect(block).toBeDefined();
    expect(block).toMatch(/body \{ background-image: none,/u);
    expect(block).toMatch(/border: 1px solid var\(--border-strong\)/u);
    expect(block).not.toContain('--pp-grain');
  });

  it('gives the message box a focus step of its own and keeps the filled button clear of grain', () => {
    expect(css).toMatch(/\.fy-composer-row, \.kt-composer\):focus-within/u);
    const primary = /\.kt-btn\[data-variant='primary'\]:not\(:disabled\)[^{]*\{([^}]*)\}/u.exec(css)?.[1] ?? '';
    expect(primary).not.toContain('--pp-grain');
  });
});
