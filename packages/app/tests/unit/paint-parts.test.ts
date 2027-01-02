/**
 * PAINT ON THE PARTS keeps its promises (owner, 2026-12-22): the painted parts are only the message box, cards, dialogs, the code box's
 * edge, the chosen and Needs-you rows, Mine/All/Agents, the filled button and the send button; menus, popovers, toasts, fields, switches
 * and terminals stay plain; the message box has a focus step of its own; the filled button has no grain under its words; and under
 * reduced transparency / more contrast / forced colours the parts are plain. Static: what the browser draws is the browser file's.
 */
import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const dir = join(import.meta.dir, '../../src/theme/packs/style/paint');
const css = readFileSync(join(dir, 'style.css'), 'utf8');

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
  it('paints no menu, popover, toast, switch, field or terminal', () => {
    const painted = allSelectors(css).filter(s =>
      /popover|menu|toast|switch|input|textarea|\bselect\b|terminal/u.test(s),
    );
    expect(painted).toEqual([]);
  });

  it('the painted boxes share the one edge, and only the message box sets a border width of its own', () => {
    const head = /\[data-style='paint'\]\s*:is\(\s*\.pp-edge,\s*([^)]*)\):where/u.exec(css)?.[1] ?? '';
    for (const part of ['.kt-groupcard', '.fy-dialog__panel', '.fy-composer-row', '.code-block', '.kt-bubble'])
      expect(head).toContain(part);
    // only the message box takes the edge's width as its border (and gives the same width back from its padding), so the whole brush shows
    const widths = css.match(/[^}]*border(-width)?:\s*var\(--pp-ew\)[^}]*\}/gu) ?? [];
    expect(widths.length).toBe(2);
    expect(widths.join('\n')).toContain('.fy-composer-row');
    expect(widths.join('\n')).toContain('.code-block');
    // the code box gives the same width back from the code's padding and the language label's place, and the plain look restores all three
    expect(css).toMatch(
      /\.code-block \.ch-pre:where[^{]*\{\s*padding:\s*calc\(14px - \(var\(--pp-ew\) - var\(--hm-stroke, 1px\)\)\)/u,
    );
    expect(css).toMatch(/\.code-block \.code-lang:where[^{]*\{\s*right:\s*calc\(10px/u);
    expect(css.lastIndexOf('padding: 14px 16px')).toBeGreaterThan(css.indexOf('border-width: var(--pp-ew)'));
    // today's plain edge stays under the brush as ONE 1px outline (it follows the rounded corners) while nothing inside has focus ...
    const line = /\.fy-composer-row:not\(:focus-within\):where\([^{]*\{([^}]*)\}/u.exec(css)?.[1] ?? '';
    expect(line).toMatch(/outline:\s*1px solid var\(--border-strong\)/u);
    expect(line).toMatch(/outline-offset:\s*-1px/u);
    // ... and the plain look has ONE line, its own border, not a second one
    const plain =
      /@media \(prefers-reduced-transparency: reduce\)[\s\S]*?\.fy-composer-row:not\(:focus-within\):where\([^{]*\{([^}]*)\}/u.exec(
        css.slice(css.indexOf('THE PARTS')),
      )?.[1] ?? '';
    expect(plain).toMatch(/outline:\s*none/u);
    expect(widths[0]).toMatch(/padding:\s*calc\(var\(--composer-inset-y\) - var\(--pp-ew\)/u);
  });

  it('puts the message box’s words as far from its 3px brush as they are from a plain frame', () => {
    const px = (sheet: string, name: string): number =>
      Number(new RegExp(`${name}:\\s*(\\d+)px`, 'u').exec(sheet)?.[1] ?? Number.NaN);
    const base = readFileSync(join(import.meta.dir, '../../src/styles/tokens/base-style.css'), 'utf8');
    expect(px(base, '--pad-message-x')).toBe(14);
    expect(px(css, '--pad-message-x') - px(css, '--pp-ew')).toBe(px(base, '--pad-message-x') - 1);
  });

  it('gives the message box a focus step of its own, and keeps the filled button clear of grain', () => {
    expect(css).toMatch(/\.fy-composer-row, \.kt-composer\):focus-within/u);
    const primary = /\.kt-btn\[data-variant='primary'\]:not\(:disabled\)[^{]*\{([^}]*)\}/u.exec(css)?.[1] ?? '';
    expect(primary).not.toContain('--pp-grain');
    expect(primary).not.toContain('--pp-mottle');
  });

  it('the dialog panel lays the four strips before the paper (the whole brush shows inside the border it has today), never the full-screen dialog, and the card is not in it', () => {
    const rule = /:is\(\.fy-dialog__panel\)[^{]*\{([^}]*)\}/u.exec(css);
    expect(rule?.[0]).toContain('fullscreen');
    expect(rule?.[0]).not.toContain('kt-groupcard');
    const body = rule?.[1] ?? '';
    expect(body.indexOf('var(--pp-br)')).toBeLessThan(body.indexOf('var(--pp-fill)'));
    expect(body).not.toMatch(/border-width|padding:/u);
  });

  it("the code box gives back its border from the four numbers of the hypermedia theme's css, and that css still says them", () => {
    // Paint widens the code box's border to the edge's width and takes the same width off the code's padding (14px 16px) and off
    // the language label's place (10px right, 6px top). If the theme changes one of these, the code would move in Paint only.
    const parts = readFileSync(
      join(
        dirname(
          createRequire(new URL('../../../plugins/conversation/package.json', import.meta.url).pathname).resolve(
            'durian-markdown/package.json',
          ),
        ),
        'src/ui/parts.css',
      ),
      'utf8',
    );
    expect(parts).toMatch(/\.code-block \.ch-pre \{ padding: 14px 16px; \}/u);
    expect(parts).toMatch(/\.code-lang \{[^}]*right: 10px; top: 6px;/u);
    expect(css).toContain(
      'calc(14px - (var(--pp-ew) - var(--hm-stroke, 1px))) calc(16px - (var(--pp-ew) - var(--hm-stroke, 1px)))',
    );
    expect(css).toContain('right: calc(10px - (var(--pp-ew) - var(--hm-stroke, 1px)));');
    expect(css).toContain('top: calc(6px - (var(--pp-ew) - var(--hm-stroke, 1px)));');
  });

  it('the dark Needs-you rule has its plain twin, as specific as itself (the plain look must win in dark too)', () => {
    const plainBlock = css.slice(css.indexOf('PLAIN WHERE ASKED, for the parts'));
    expect(plainBlock).toMatch(
      /\[data-style='paint'\]\[data-mode='dark'\]\s*\.fy-sbar__session\[data-sbar-needs-you\][^{]*\{\s*background-image:\s*none;/u,
    );
  });

  it('holds no colour literal and no pseudo-element of its own', () => {
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b|\brgba?\(\s*[\d.]/iu);
    expect(css.replace(/\/\*[\s\S]*?\*\//gu, '')).not.toMatch(/\.(?:kt-|fy-)[a-z_-]+::(?:before|after)/u);
  });

  it('gives nothing that takes focus a box-shadow of its own, except where a focus ring or a press is excluded', () => {
    // the ring of a control is a box-shadow: a painted shadow replaces it. Every box-shadow in the parts stands behind :not(:focus-visible) (and :not(:active)), or on the fieldset around the Mine/All/Agents buttons.
    const shadows = [
      ...css.slice(css.indexOf('THE PARTS')).matchAll(/([^\x7b\x7d]+)\x7b[^\x7b\x7d]*box-shadow:[^\x7b\x7d]*\x7d/gu),
    ].map(m => (m[1] ?? '').replace(/\s+/gu, ' '));
    for (const selector of shadows)
      expect(/:not\(\s*:focus-visible\s*\)|\.fy-sbar__segment/u.test(selector), selector).toBe(true);
    expect(shadows.length).toBeGreaterThan(0);
  });

  it('under reduced transparency, more contrast and forced colours the parts have no marks, tiles or fills of their own', () => {
    const block =
      /@media \(prefers-reduced-transparency: reduce\), \(prefers-contrast: more\), \(forced-colors: active\) \{([\s\S]*?)\n\}\n/u.exec(
        css.slice(css.indexOf('THE PARTS')),
      )?.[1];
    expect(block).toBeDefined();
    for (const part of [
      '.fy-sbar__session[aria-current]',
      ".kt-btn[data-variant='primary']",
      ".fy-sbar__seg[aria-pressed='true']",
    ])
      expect(block).toContain(part);
    expect(block).toMatch(/background-image: none/u);
  });

  it('in the plain look the message box goes back to its own 1px border and padding, and its focus colour stands on the border', () => {
    const block =
      /@media \(prefers-reduced-transparency: reduce\), \(prefers-contrast: more\), \(forced-colors: active\) \{([\s\S]*?)\n\}\n/u.exec(
        css.slice(css.indexOf('THE PARTS')),
      )?.[1] ?? '';
    const rest = /\.fy-composer-row:where\([^{]*\{([^}]*)\}/u.exec(block)?.[1] ?? '';
    expect(rest).toMatch(/border-width:\s*var\(--stroke-control, 1px\)/u);
    expect(rest).toMatch(/padding:\s*var\(--composer-inset-y\) var\(--composer-inset-x\)/u);
    const focus = /\.fy-composer-row:focus-within:where\([^{]*\{([^}]*)\}/u.exec(block)?.[1] ?? '';
    expect(focus).toMatch(/border-color:\s*var\(--focus-color/u);
    // and the plain block stands AFTER the rule that gives the box its 3px edge: the later rule of equal weight wins
    expect(css.lastIndexOf('border-width: var(--stroke-control, 1px)')).toBeGreaterThan(
      css.indexOf('border-width: var(--pp-ew)'),
    );
  });
});
