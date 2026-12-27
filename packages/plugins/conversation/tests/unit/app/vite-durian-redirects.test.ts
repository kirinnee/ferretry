/**
 * r12 H8 fix — WHAT THE BUILD LEAVES OUT OF DURIAN. The parser's drawing engines, the scene compiler behind the chip widths and the
 * Markdown reader behind the renderer are resolved to our stand-ins (`app/hypermedia/durian-shims/`), the package's lists of its parts
 * name only ours, and its stylesheet keeps only the sheets of what is drawn. Everything here reads the INSTALLED source: the pin-bump
 * checklist (`app/vite-durian.ts`) is only as good as a test that fails when a new Durian moves one of these imports, which would put an
 * engine back into every first load unseen.
 */
import { describe, expect, it } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative } from 'node:path';
import * as tableMore from '../../../app/hypermedia/durian-shims/table-more.ts';
import * as heldEngines from '../../../app/hypermedia/durian-shims/held-engines.ts';
import * as pageMarkdown from '../../../app/hypermedia/durian-shims/page-markdown.ts';
import * as textWidth from '../../../app/hypermedia/durian-shims/text-width.ts';
import * as undrawnParts from '../../../app/hypermedia/durian-shims/undrawn-parts.ts';
import { drawnStyles, partList, redirectedImport } from '../../../app/vite-durian.ts';
import { anyButEndings, KEPT_ANY_BUT } from '../../support/css-endings.ts';

const root = dirname(
  createRequire(join(import.meta.dir, '../../../package.json')).resolve('durian-markdown/package.json'),
);
const src = join(root, 'src');
const shims = join(import.meta.dir, '../../../app/hypermedia/durian-shims');
const shim = (name: string): string => join(shims, name);

/** The import and re-export statements of a file that a bundler follows: not the type-only ones. */
function importsOf(code: string): readonly { readonly from: string; readonly names: readonly string[] }[] {
  const found: { from: string; names: string[] }[] = [];
  for (const [, clause = '', from = ''] of code.matchAll(
    /^\s*(?:import|export)\s+((?!type\b)[^;'"]*?)\s*from\s*["']([^"']+)["']/gmu,
  )) {
    const braces = /\{([^}]*)\}/u.exec(clause)?.[1];
    const names = (braces ?? '')
      .split(',')
      .map(name => name.trim())
      .filter(name => name !== '' && !name.startsWith('type '))
      .map(name => (name.split(/\s+as\s+/u)[0] ?? '').trim());
    if (braces !== undefined && names.length === 0 && !/^[\w$]/u.test(clause)) continue;
    found.push({ from, names });
  }
  return found;
}

const fileOf = (path: string): string | undefined =>
  [path, `${path}.ts`, `${path}.tsx`, `${path}.js`, join(path, 'index.ts')].find(
    file => /\.(?:tsx?|js)$/u.test(file) && existsSync(file),
  );

/** Every Durian module a build holds that starts from `entries`, with our redirects and lists in place, and each redirect it used. */
function graph(entries: readonly string[]) {
  const seen = new Set<string>();
  const used = new Map<string, Set<string>>();
  const next = entries.map(entry => join(src, entry));
  for (let file = next.pop(); file !== undefined; file = next.pop()) {
    if (seen.has(file)) continue;
    seen.add(file);
    for (const { from, names } of importsOf(partList(file) ?? readFileSync(file, 'utf8'))) {
      if (!from.startsWith('.')) continue;
      const target = redirectedImport(from, file, root);
      if (target !== null) {
        used.set(target, new Set([...(used.get(target) ?? []), ...names]));
        continue;
      }
      const resolved = fileOf(join(dirname(file), from));
      expect(resolved, `${relative(src, file)} imports ${from}`).toBeDefined();
      if (resolved !== undefined) next.push(resolved);
    }
  }
  return { files: [...seen].map(file => relative(src, file)), used };
}

const ENGINE =
  /^(?:engine\/|core\/(?:chart|chart-llm|chart11|diagrams|scene|stage|stage-part|stage-(?!budget)[\w-]+)\.ts$)/u;
/** The parts of the package a build may hold, by their folder: the two we draw, and the plain limits every one of them states. */
const otherParts = (files: readonly string[]): string[] =>
  files.filter(
    file => /^parts\/(?!glossary\/|references\/|kit\/|generated\/)[\w-]+\//u.test(file) && !/\/limits\.ts$/u.test(file),
  );

describe('the parser the worker holds', () => {
  const { files, used } = graph(['index.ts']);

  it('reads Markdown and the parts that are drawn', () => {
    for (const file of [
      'document.ts',
      'markdown.ts',
      'core/dh-lib.ts',
      'parts/references/part.ts',
      'parts/glossary/inline.ts',
    ])
      expect(files).toContain(file);
  });

  it('holds no drawing engine, and no part that is not drawn', () => {
    expect(files.filter(file => ENGINE.test(file))).toEqual([]);
    expect(otherParts(files)).toEqual([]);
  });

  it('finds in the stand-in every name it imports from an engine', () => {
    const names = [...(used.get(shim('held-engines.ts')) ?? [])];
    expect(names.length).toBeGreaterThan(20);
    expect(names.filter(name => !(name in heldEngines))).toEqual([]);
  });
});

describe('the renderer the page holds', () => {
  const { files, used } = graph(['react/strict.tsx', 'parts/generated/react.tsx']);

  it('holds no Markdown reader, no engine and no part that is not drawn', () => {
    expect(files).toContain('react/markdown.tsx');
    expect(files.filter(file => file === 'markdown.ts' || file.startsWith('vendor/') || ENGINE.test(file))).toEqual([]);
    expect(otherParts(files)).toEqual([]);
  });

  it('finds in the stand-ins every name it imports', () => {
    expect([...(used.get(shim('page-markdown.ts')) ?? [])].filter(name => !(name in pageMarkdown))).toEqual([]);
    expect([...(used.get(shim('text-width.ts')) ?? [])].filter(name => !(name in textWidth))).toEqual([]);
    expect([...(used.get(shim('undrawn-parts.ts')) ?? [])].filter(name => !(name in undrawnParts))).toEqual([]);
    expect([...(used.get(shim('table-more.ts')) ?? [])].filter(name => !(name in tableMore))).toEqual([]);
    expect(used.has(shim('undrawn-parts.ts'))).toBe(true);
    expect(used.has(shim('page-markdown.ts'))).toBe(true);
    expect(used.has(shim('text-width.ts'))).toBe(true);
  });

  it('holds no table marks of Durian (they measured every table a second time, and a frame twice): ours stand alone', () => {
    expect(files).toContain('react/document.tsx');
    expect(files).not.toContain('react/table-more.ts');
    expect(files).not.toContain('ui/frame-box.ts');
    expect(used.has(shim('table-more.ts'))).toBe(true);
    expect([...(used.get(shim('table-more.ts')) ?? [])]).toEqual(['useTableMore']);
    expect(tableMore.useTableMore()).toBeUndefined();
  });
});

describe('redirectedImport', () => {
  it('touches no import of another module, of another package or of a file outside Durian', () => {
    expect(redirectedImport('./scene', join(src, 'core/dh-lib.ts'), root)).toBe(shim('held-engines.ts'));
    expect(redirectedImport('./scene', join(src, 'core/chipw.ts'), root)).toBe(shim('text-width.ts'));
    expect(redirectedImport('./other', join(src, 'core/chipw.ts'), root)).toBeNull();
    expect(redirectedImport('../core/scene', join(src, 'ui/anim.tsx'), root)).toBeNull();
    expect(redirectedImport('./scene', undefined, root)).toBeNull();
    expect(redirectedImport('./scene', '/elsewhere/core/dh-lib.ts', root)).toBeNull();
  });

  it('a stand-in for an engine throws, and what every parse calls does nothing', () => {
    expect(() => heldEngines.compileScene()).toThrow('held as code');
    expect(heldEngines.withEngine('new', () => 7)).toBe(7);
    expect(heldEngines.isDiagram()).toBe(false);
    expect(heldEngines.isStagePart()).toBe(false);
    expect(heldEngines.setStageRoles()).toBeUndefined();
    expect(pageMarkdown.inlineText()).toBe('');
    expect(pageMarkdown.default()).toBeNull();
    expect(undrawnParts.AnimationPart()).toBeNull();
  });
});

describe('partList', () => {
  it('replaces the three generated lists, and each still has the names Durian reads from it', () => {
    for (const name of ['registry.ts', 'inline.tsx', 'react.tsx']) {
      const file = join(src, 'parts/generated', name);
      const ours = partList(file) ?? '';
      const theirs = readFileSync(file, 'utf8');
      const exported = [...ours.matchAll(/^export const (\w+)/gmu)].map(match => match[1] ?? '');
      expect(exported.length).toBeGreaterThan(0);
      for (const each of exported)
        expect(theirs).toMatch(new RegExp(`export (?:const|\\{[^}]*\\b)\\s*${each}\\b`, 'u'));
      for (const { from } of importsOf(ours)) expect(fileOf(join(dirname(file), from)), from).toBeDefined();
    }
    expect(partList(join(src, 'parts/generated/limits.ts'))).toBeNull();
    expect(partList('/elsewhere/registry.ts')).toBeNull();
  });
});

describe('drawnStyles', () => {
  const mark = (name: string): string => `/* ---- ${name} ---- */`;
  const kept = [
    'theme.css (scoped)',
    'base.css (scoped)',
    'controls.css (scoped)',
    'parts.css (scoped)',
    'tiers.css (scoped)',
  ];
  const more = ['hold.css (scoped)', 'parts/kit/kit.css (scoped)', 'parts/glossary/style.css (scoped)'];
  const last = [
    'parts/references/style.css (scoped)',
    "dh.css (the package's own rules)",
    "motion: the reader's setting, or a host style that turns motion off",
    'phones: nothing pushes the page sideways',
    'styles/data-type.css (the data type layer, scoped)',
  ];
  /** The block "hold, then show" in the shape the package's own script prints it. */
  const hold = [
    '@media (scripting: enabled) {',
    '.dh-doc figure.part:not([data-dh-shown]) .dh-hold { visibility: hidden; }',
    '.dh-doc figure.part:not([data-dh-shown]) > :not(.dh-turn) { animation: dh-late 0s 8s forwards; }',
    '}',
    '@media print {',
    '.dh-doc figure.part > :not(.dh-turn) { visibility: visible !important; }',
    '}',
    '@media (prefers-reduced-motion: reduce) {',
    '.dh-doc figure.part[data-dh-shown] > :not(.dh-turn) { animation: none; }',
    '}',
    '@keyframes dh-late { to { visibility: visible; } }',
    '@keyframes dh-show { from { opacity: 0; } to { opacity: 1; } }',
  ].join('\n');
  const sheet = (names: readonly string[], held = hold): string =>
    names
      .map(name => `${mark(name)}\n.x{y:${name.length}}${name === 'parts.css (scoped)' ? `\n${held}` : ''}`)
      .join('\n');
  const all = [...kept, ...more, ...last];

  it('keeps the sheets of what is drawn and drops the others and every font face', () => {
    const css = `${sheet(all)}\n${mark('parts/gantt/style.css (scoped)')}\n.gantt{a:b}\n${mark('stage.css (scoped)')}\n.stage{a:b}`;
    const drawn = drawnStyles(css.replace('.x{', '@font-face { font-family: X; src: local("X"); }\n.x{'));
    expect(drawn).not.toContain('gantt');
    expect(drawn).not.toContain('.stage');
    expect(drawn).not.toContain('@font-face');
    expect(drawn.match(/\.x\{/gu)).toHaveLength(all.length);
  });

  it('refuses a sheet it was never told about, and one that is gone', () => {
    expect(() => drawnStyles(`${sheet(all)}\n${mark('brand-new.css (scoped)')}\n`)).toThrow(
      'new sheets [brand-new.css (scoped)]',
    );
    expect(() => drawnStyles(sheet(all.slice(1)))).toThrow('missing sheets [theme.css (scoped)]');
  });

  it('leaves the block "hold, then show" out whole, and what stands around it in', () => {
    const drawn = drawnStyles(sheet(all, `@media print {\n.a{b:c}\n}\n${hold}\n.after{a:b}`));
    expect(drawn).toContain('@media print {\n.a{b:c}\n}\n');
    expect(drawn).toContain('.after{a:b}');
    expect(drawn).not.toMatch(/scripting|dh-turn|dh-shown|dh-late|dh-show|visibility/u);
  });

  it('stops the build when that block is gone, comes twice, or has a rule more outside it', () => {
    for (const held of ['', `${hold}\n${hold}`, `${hold}\n.dh-doc figure[data-dh-shown] { opacity: 1; }`])
      expect(() => drawnStyles(sheet(all, held))).toThrow('"hold, then show" (parts.css) changed');
  });

  it('finds the rules that can match any element but one, and only those', () => {
    const rules = [
      '.dh-doc figure > :not(.dh-turn)',
      '.dh-doc figure:is([a="x"], [b]) > *:not(.a, .b):not(:first-child)',
      '.dh-doc .named:not(.b)',
      '.dh-doc li > p:not(.b)',
      '.dh-doc .stack > [data-x]:not(.b)',
      '.other > :not(.b)',
    ];
    expect(anyButEndings(`@media print { ${rules.join(', ')} { a: b } }`)).toEqual([
      '.dh-doc figure>:not(.dh-turn)',
      '.dh-doc figure:is([a=""], [b])>:not(.a, .b):not(:first-child)',
    ]);
  });

  it('holds no new rule that can match any element but one, in the stylesheet the installed package makes', async () => {
    const { buildCss } = (await import(join(root, 'scripts/build-css.ts'))) as { buildCss: () => string };
    const whole = buildCss();
    expect(anyButEndings(whole).some(each => each.endsWith('>:not(.dh-turn)'))).toBe(true);
    expect(anyButEndings(drawnStyles(whole))).toEqual([...KEPT_ANY_BUT]);
    // The repository guard (packages/app/tests/unit/css/no-has-any-but.test.ts) reads our own sheets; this is its row for the built one: no kept rule stands under a :has().
    expect(KEPT_ANY_BUT.filter(each => each.includes(':has('))).toEqual([]);
    expect(anyButEndings(drawnStyles(whole)).filter(each => each.includes(':has('))).toEqual([]);
  });
});
