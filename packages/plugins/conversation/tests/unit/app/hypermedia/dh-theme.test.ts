/**
 * r12 H5 — THE THEME FILE, READ AS TEXT (the browser proof is `tests/integration/app/hypermedia-theme.visual.test.ts`).
 *
 *  - NO LITERAL COLOUR in the hypermedia folder (the owner's theme audit scanned for them: the terminal window dots were the
 *    last): a hex, `rgb()`, `rgba()`, `hsl()`, `oklch()` or a named colour in a stylesheet or a component is a colour the
 *    palette cannot change.
 *  - EVERY COLOUR TOKEN DURIAN DEFINES IS SET BY `dh-theme.css`: a token it does not name would keep the package's own fixed
 *    value under every palette. A package bump that adds one fails here, naming it, instead of shipping a stray colour.
 *  - NO CYCLE: a token both sides name is never set to itself (`--surface: var(--surface)` is invalid CSS).
 *  - `look.ts` reads the style's shape and header keywords once per change of the root's theme attributes.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { RENDER_OPTIONAL_STYLE_TOKENS, RENDER_PALETTE_TOKENS, RENDER_STYLE_TOKENS } from '@ferretry/app';
import { ensureDom } from '@ferretry/app/testing';

ensureDom();
import { readLook, variantOf } from '../../../../app/hypermedia/look.ts';
import { DRAWN_SHEETS } from '../../../../app/vite-durian.ts';

const folder = join(import.meta.dir, '../../../../app/hypermedia');
const durian = dirname(
  createRequire(join(import.meta.dir, '../../../../package.json')).resolve('durian-markdown/package.json'),
);

const withoutComments = (text: string): string => text.replace(/\/\*[\s\S]*?\*\//gu, '').replace(/^\s*\/\/.*$/gmu, '');
const theme = withoutComments(readFileSync(join(folder, 'dh-theme.css'), 'utf8'));

/** The named CSS colours a stylesheet could use instead of a token (the system ones, `transparent` and `currentColor` are not hues). */
const NAMED =
  /(?<![\w-])(?:white|black|red|green|blue|yellow|orange|purple|pink|gr[ae]y|silver|maroon|navy|teal|aqua|lime|olive|fuchsia|brown|gold|indigo|violet|crimson|cyan|magenta)(?![\w-])/u;
const LITERAL = /#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\(/u;

describe('how long a movement takes', () => {
  it('is Durian’s own in every style: the theme names none of its times', () => {
    const times = /--(?:dur(?:-fast|-slow)?|ease(?:-in-out)?|stagger)\s*:/gu;
    expect(readFileSync(join(durian, 'src/ui/theme.css'), 'utf8').match(times)?.length ?? 0).toBeGreaterThan(4);
    expect(theme.match(times)).toBeNull();
  });
});

describe('the hypermedia folder draws no colour of its own', () => {
  const sources = readdirSync(folder).filter(name => /\.(?:css|tsx?)$/u.test(name));
  it('has the files it is checking', () => {
    expect(sources).toContain('dh-theme.css');
    expect(sources).toContain('hypermedia.css');
  });
  for (const name of sources)
    it(`${name} has no hex, rgb(), hsl() or named colour`, () => {
      const text = withoutComments(readFileSync(join(folder, name), 'utf8'))
        // A `#anchor`, a CSS id selector or an entity is not a colour: only declarations and string literals are read.
        .split('\n')
        .filter(line => /:\s|['"`]/u.test(line));
      const found = text.filter(line => LITERAL.test(line) || (name.endsWith('.css') && NAMED.test(line)));
      expect(found).toEqual([]);
    });
});

describe('dh-theme.css names every colour Durian defines', () => {
  /** The sheets of the package that are drawn (`drawnStyles`), as its source files. */
  const sheets = DRAWN_SHEETS.flatMap(name => /^\S+\.css/u.exec(name) ?? []).map(file => {
    const path = file === 'dh.css' ? 'styles/dh.css' : file.includes('/') ? file : `ui/${file}`;
    return withoutComments(readFileSync(join(durian, 'src', path), 'utf8'));
  });
  const defined = new Map<string, string[]>();
  for (const sheet of sheets)
    for (const [, name = '', value = ''] of sheet.matchAll(/(--[\w-]+)\s*:\s*([^;}]+)[;}]/gu))
      defined.set(name, [...(defined.get(name) ?? []), value.trim()]);
  /** Every custom property a drawn rule reads, followed through the ones that read another. (The theme sheet names a hundred more, for parts that are not drawn.) */
  const read = new Set<string>();
  const follow = (text: string): void => {
    for (const [, name = ''] of text.matchAll(/var\(\s*(--[\w-]+)/gu)) {
      if (read.has(name)) continue;
      read.add(name);
      for (const value of defined.get(name) ?? []) follow(value);
    }
  };
  for (const sheet of sheets) follow(sheet.replace(/--[\w-]+\s*:[^;}]+[;}]/gu, ''));
  const tokens = [...read].filter(name => (defined.get(name) ?? []).some(value => LITERAL.test(value)));

  /** The tokens of type (a face, a size, a weight) that hold a value of the package's own, not another token's. */
  const type = [...read].filter(
    name => /^--(?:font|fs|w)-/u.test(name) && (defined.get(name) ?? []).some(value => !value.startsWith('var(')),
  );
  it('sets every face, size and weight too: a table or a card never falls to a font of the package', () => {
    expect(type).toContain('--font-sans');
    expect(type).toContain('--font-data');
    expect(type.filter(token => !new RegExp(`${token}\\s*:`, 'u').test(theme))).toEqual([]);
  });

  it('finds the package tokens it is checking', () => {
    expect(sheets).toHaveLength(49);
    expect(tokens.length).toBeGreaterThan(40);
    expect(tokens).toContain('--acc');
    expect(tokens).toContain('--term');
    expect(tokens).toContain('--tip-shadow');
  });

  /** The same in every theme, light and dark, so they stay the package's: a picture and a film's words stand on a dark ground, and what is written on a PDF stands on white paper. */
  const FIXED = [
    ...['--gallery-lightbox-bg', '--video-cue-bg', '--pdf-focus', '--pdf-tick'],
    ...['--pdf-note-ink', '--pdf-note-focus', '--pdf-acc', '--pdf-danger'],
  ];
  // Tokens that are not a colour a part paints with: the page-level glow (set transparent) is named all the same. Nothing else is exempt.
  const missing = tokens.filter(token => !new RegExp(`${token}\\s*:`, 'u').test(theme));
  it('sets every one of them but those that are the same in every theme', () => {
    expect([...missing].sort()).toEqual([...FIXED].sort());
  });
});

describe('dh-theme.css breaks no token into a cycle', () => {
  it('never sets a token to a var() of the same name', () => {
    const cycles = [...theme.matchAll(/(--[\w-]+)\s*:\s*var\(\s*(--[\w-]+)/gu)]
      .filter(match => match[1] === match[2])
      .map(match => match[1]);
    expect(cycles).toEqual([]);
  });

  it('reads the names both sides use through the wrapper copies', () => {
    for (const shared of ['surface', 'surface-2', 'surface-3', 'muted', 'faint', 'bg', 'warn'])
      expect(theme).toContain(`--${shared}: var(--fyhm-${shared})`);
  });
});

describe('look.ts', () => {
  const root = document.documentElement;
  const saved = ['data-style', 'data-palette', 'data-mode', 'data-theme'].map(
    name => [name, root.getAttribute(name)] as const,
  );
  // `readLook` keeps its last answer under the root's axes, in module state every file of one process shares: a look another file
  // read under the same axes would be answered here as it was then. A sentinel axis value no test uses makes the next read real,
  // before this file reads and after it, so it neither sees nor leaves a stale look.
  const forgetLook = (): void => {
    root.setAttribute('data-style', 'zz-forget-the-last-look');
    readLook();
  };
  beforeEach(forgetLook);
  afterEach(() => {
    root.style.removeProperty('--hm-shape');
    forgetLook();
    root.style.removeProperty('--hm-header');
    for (const [name, value] of saved) {
      if (value === null) root.removeAttribute(name);
      else root.setAttribute(name, value);
    }
  });

  it('names no variant for the default shape and the keyword for the others', () => {
    expect(variantOf('shaped')).toBeUndefined();
    expect(['flat', 'ink', 'block'].map(shape => variantOf(shape as 'flat'))).toEqual(['flat', 'ink', 'block']);
  });

  it('reads the style keywords again when an axis of the theme changes, and not between', () => {
    root.setAttribute('data-style', 'studio');
    root.style.setProperty('--hm-shape', 'flat');
    root.style.setProperty('--hm-header', 'label');
    root.setAttribute('data-mode', 'light');
    const first = readLook();
    expect(first).toEqual({ mode: 'light', shape: 'flat', header: 'label' });
    expect(readLook()).toBe(first);

    root.style.setProperty('--hm-shape', 'block');
    expect(readLook(), 'nothing changed on the root: nothing is read').toBe(first);

    root.setAttribute('data-style', 'neo');
    expect(readLook()).toEqual({ mode: 'light', shape: 'block', header: 'label' });
    root.setAttribute('data-mode', 'dark');
    expect(readLook().mode).toBe('dark');
  });

  it('falls back to the default drawing for a keyword it does not know', () => {
    root.setAttribute('data-style', 'odd');
    root.style.setProperty('--hm-shape', 'wobbly');
    root.style.setProperty('--hm-header', 'huge');
    expect(readLook()).toMatchObject({ shape: 'shaped', header: 'band' });
  });
});

describe('the hypermedia stylesheets read the app only through the renderer contract', () => {
  const contract: ReadonlySet<string> = new Set([
    ...RENDER_PALETTE_TOKENS,
    ...RENDER_STYLE_TOKENS,
    ...RENDER_OPTIONAL_STYLE_TOKENS,
  ]);
  const sheets = ['dh-theme.css', 'hypermedia.css'].map(name =>
    withoutComments(readFileSync(join(folder, name), 'utf8')),
  );
  const text = sheets.join('\n');
  /** Every custom property either stylesheet declares. */
  const own = new Set([...text.matchAll(/(--[\w-]+)\s*:/gu)].map(match => (match[1] as string).slice(2)));
  const read = [...new Set([...text.matchAll(/var\(\s*--([\w-]+)/gu)].map(match => match[1] as string))];
  const foreign = read.filter(name => !own.has(name) && !name.startsWith('stage-'));

  it('finds what it is checking', () => {
    expect(read.length).toBeGreaterThan(100);
    expect(foreign.length).toBeGreaterThan(70);
  });

  it('reads no app token the theme is not required to resolve', () => {
    expect(foreign.filter(name => !contract.has(name))).toEqual([]);
  });

  it('copies only contract tokens onto the wrapper (`--fyhm-<x>: var(--<x>)`), which is how a name both sides use gets read', () => {
    const copied = [...text.matchAll(/--fyhm-[\w-]+\s*:\s*var\(\s*--([\w-]+)\s*\)/gu)].map(match => match[1] as string);
    expect(copied.length).toBeGreaterThan(10);
    expect(copied.filter(name => !contract.has(name))).toEqual([]);
  });
});

describe('the "swipe the table" line stays under its table (the browser proof is `tests/realworld/table-hint-in-flow.realworld.test.ts`)', () => {
  // Durian draws the line out of the flow and moves it by a transform its script sets only when the table scrolls or changes size, so a
  // line whose place moved otherwise lay over the next heading or list. The theme puts it in the flow and turns the transform off, in the
  // chat and in the file viewer. When Durian places the line itself, this rule and this row go.
  const rule = /:is\(\.fy-hm, \.fy-dh12\) \.dh-doc \.table-more\s*\{([^}]*)\}/u.exec(theme)?.[1] ?? '';
  it('has one rule for the chat and the file viewer', () => {
    expect(rule.length).toBeGreaterThan(10);
  });
  it('puts the line in the flow and takes its transform off for good', () => {
    expect(rule).toMatch(/position:\s*static/u);
    expect(rule).toMatch(/transform:\s*none\s*!important/u);
  });
});

describe('a list a part draws with no marker keeps none', () => {
  // The app takes the markers off every list and a message gives them back to Markdown's own, which have no class. A part's list may have none either,
  // and stand in a box whose sheet takes its marker off: each such box has to be named, or its rows get a second bullet.
  const sheets = [...new Bun.Glob('src/**/*.css').scanSync(durian)].map(name =>
    withoutComments(readFileSync(join(durian, name), 'utf8')),
  );
  const boxes = [
    ...new Set(
      sheets.flatMap(sheet =>
        [...sheet.matchAll(/(?:^|[}\s])(\.[\w-]+) (?:ul|ol)\s*\{[^}]*list-style:\s*none/gu)].map(
          found => found[1] as string,
        ),
      ),
    ),
  ];
  it('finds the boxes it checks', () => {
    expect(boxes).toEqual(expect.arrayContaining(['.gr-list', '.map-values', '.chart-note-key']));
  });
  for (const name of ['hypermedia.css', 'md-diff.css'])
    it(`${name} leaves every one of them alone`, () => {
      const rules = [
        ...withoutComments(readFileSync(join(folder, name), 'utf8')).matchAll(
          /[uo]l:not\(\s*\[class\],\s*:is\(([^)]*)\)/gu,
        ),
      ];
      expect(rules).toHaveLength(2);
      for (const [, named = ''] of rules)
        expect(boxes.filter(box => !named.trim().split(/,\s*/u).includes(box))).toEqual([]);
    });
});
