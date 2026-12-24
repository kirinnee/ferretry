/**
 * PAINT, THE PAPER keeps its promises (owner, 2026-12-22 "Strong"; the contract is the head of `paint/style.css`): the paper is four small
 * tiles served by the app itself, every rule belongs to Paint alone, nothing paints over the text with the global grain, and reduced
 * transparency / more contrast / forced colours get no tiles. Static: what the browser draws (contrast on real pixels, the speed table)
 * is the browser files' and the review's.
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

describe('Paint, the paper', () => {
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
    expect(css).not.toMatch(/var\(--(?:grain|overlay)|^\s*--(?:grain|overlay)[a-z-]*:/mu);
  });

  it('keeps the border width of every painted box: the edge is drawn inside it', () => {
    const edge = /\.pp-edge[^{]*\{([^}]*)\}/u.exec(css)?.[1] ?? '';
    expect(edge).toContain('border-color: transparent');
    expect(edge).not.toMatch(/border(-width)?:\s*\S*px/u);
  });

  it('under reduced transparency, more contrast and forced colours there are no tiles and the edges are plain', () => {
    const block =
      /@media \(prefers-reduced-transparency: reduce\), \(prefers-contrast: more\), \(forced-colors: active\) \{([\s\S]*?)\n\}\n/u.exec(
        css,
      )?.[1];
    expect(block).toBeDefined();
    expect(block).toMatch(/body\s*\{\s*background-image: none,/u);
    expect(block).toMatch(/\.pp-edge[^{]*\{\s*border: 1px solid var\(--border-strong\)/u);
    expect(block).not.toContain('--pp-grain');
  });
  it('the first run: edges inside the box, calm fill under words, grain at the rim, plain where asked, disabled left alone', () => {
    const rules = (head: RegExp): string[] =>
      [...css.replace(/\/\*[\s\S]*?\*\//gu, '').matchAll(/([^{}]+)\{([^{}]*)\}/gu)]
        .filter(m => head.test(m[1] ?? ''))
        .map(m => m[2] ?? '');
    const cards = rules(/fy-cc__card, \.fy-cl__list/u)[0] ?? '';
    // the card's edge is its own border, made transparent: the width is never written, so nothing moves
    expect(cards).toContain('border-color: transparent');
    expect(cards).not.toMatch(/border(-width)?:\s*\S*px/u);
    // the plain control edge is the floor under the brush; no tile is in the edge (at 1px it read as a broken dashed line)
    expect(cards).toContain('linear-gradient(var(--border-strong), var(--border-strong)) border-box');
    expect(cards).not.toContain('--pp-grain');
    expect(cards).not.toMatch(/var\(--pp-(?:grain|mottle)\)[^,]*padding-box/u);
    // a disabled card and a disabled or busy button get no paint, and the pills are not in this block at all
    expect(css).toMatch(/\.fy-cc__card, \.fy-cl__list\):not\(\[aria-disabled='true'\]\)/u);
    expect(css).toMatch(/\.kt-btn\[data-variant='primary'\]:not\(:disabled\):not\(\[aria-disabled='true'\]\)/u);
    expect(css).not.toMatch(/fy-cl__pill[^{]*\{[^}]*pp-/u);
    // the button is the parts slice's one filled brush-stroke button: the stroke corners, no tile under the words
    const button = rules(/\.kt-btn\[data-variant='primary'\]/u).find(body => body.includes('--pp-stroke')) ?? '';
    expect(button).toContain('border-radius: var(--pp-stroke)');
    expect(button).not.toContain('--pp-grain');
    // the keyboard ring's surface band and the pressed shadow are the button's own box-shadow: the brush shade never overrides them
    const flat = css.replace(/\s+/gu, ' ').replace(/\( /gu, '(').replace(/ \)/gu, ')');
    expect(flat).toMatch(
      /\.kt-btn\[data-variant='primary'\][^{]*:not\(:focus-visible\):not\(:active\)[^{]*\{ box-shadow: inset/u,
    );
    expect(flat).not.toMatch(/\.fy-spf__footer \.kt-btn[^{]*\{[^}]*box-shadow: none/u);
    expect(flat).toMatch(
      /\.kt-btn\[data-variant='primary'\]:not\(:disabled\):not\(\[aria-disabled='true'\]\):not\(\[aria-busy='true'\]\)/u,
    );
    // plain under reduced transparency / more contrast / forced colours, written last in the file
    const tail = css.slice(css.lastIndexOf('PLAIN WHERE ASKED'));
    expect(tail).toMatch(/fy-cc__card, \.fy-cl__list[\s\S]*border-color: var\(--border-strong\)/u);
    expect(tail).toMatch(/fy-sp-progress__segment[\s\S]*background-image: none/u);
  });
});
