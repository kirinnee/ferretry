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
import * as diagramScene from '../../../app/hypermedia/durian-shims/diagram-scene.ts';
import * as frameBox from '../../../app/hypermedia/durian-shims/frame-box.ts';
import * as heldEngines from '../../../app/hypermedia/durian-shims/held-engines.ts';
import * as textWidth from '../../../app/hypermedia/durian-shims/text-width.ts';
import * as undrawnParts from '../../../app/hypermedia/durian-shims/undrawn-parts.ts';
import { DRAWN_PART_WORDS } from '../../../contract/durian-fences.ts';
import { drawnStyles, LATE_PARTS, partList, redirectedImport } from '../../../app/vite-durian.ts';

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

const ENGINE = /^(?:engine\/|core\/(?:scene|stage|stage-part|stage-(?!budget)[\w-]+)\.ts$)/u;
const FIRST = ['glossary', 'math', 'references', 'spark'];
const LATE = LATE_PARTS;
/** The parts of the package `files` hold beside `drawn`, by their folder; not the plain limits every one of them states. */
const otherParts = (files: readonly string[], drawn: readonly string[]): string[] =>
  files.filter(file => {
    const folder = /^parts\/([\w-]+)\//u.exec(file)?.[1];
    return folder !== undefined && !['kit', 'generated', ...drawn].includes(folder) && !file.endsWith('/limits.ts');
  });

describe('the parser the worker holds', () => {
  const { files, used } = graph(['index.ts']);

  it('reads Markdown and the parts that are drawn', () => {
    for (const file of [
      'document.ts',
      'markdown.ts',
      'core/dh-lib.ts',
      'parts/references/part.ts',
      'parts/glossary/inline.ts',
      ...LATE.map(name => `parts/${name}/part.ts`),
    ])
      expect(files).toContain(file);
  });

  it('holds no drawing engine, and no part that is not drawn', () => {
    expect(files.filter(file => ENGINE.test(file))).toEqual([]);
    expect(otherParts(files, [...FIRST, ...LATE])).toEqual([]);
    expect(files.filter(file => /\/view\.tsx$/u.test(file))).toEqual([]);
  });

  it('finds in the stand-in every name it imports from an engine', () => {
    const names = [...(used.get(shim('held-engines.ts')) ?? [])];
    expect(names.length).toBeGreaterThan(10);
    expect(names.filter(name => !(name in heldEngines))).toEqual([]);
  });

  it('reads a state, class or ER diagram and lays none out: its reader hears no complaint from the stand-in', () => {
    for (const file of ['core/diagrams.ts', 'core/state.ts', 'core/class.ts', 'core/er.ts'])
      expect(files).toContain(file);
    expect([...(used.get(shim('diagram-scene.ts')) ?? [])].filter(name => !(name in diagramScene))).toEqual([]);
    expect(used.has(shim('diagram-scene.ts'))).toBe(true);
    expect(diagramScene.compileScene()).toEqual({ errors: [], warnings: [] });
  });
});

describe('the renderer the page holds', () => {
  const { files, used } = graph(['react/strict.tsx', 'parts/generated/react.tsx']);

  it('holds no Markdown reader, no engine and no part that is not drawn', () => {
    expect(files).toContain('react/markdown.tsx');
    expect(files.filter(file => file === 'markdown.ts' || file.startsWith('vendor/') || ENGINE.test(file))).toEqual([]);
    expect(otherParts(files, FIRST)).toEqual([]);
  });

  it('finds in the stand-ins every name it imports', () => {
    expect([...(used.get(shim('text-width.ts')) ?? [])].filter(name => !(name in textWidth))).toEqual([]);
    expect([...(used.get(shim('undrawn-parts.ts')) ?? [])].filter(name => !(name in undrawnParts))).toEqual([]);
    expect([...(used.get(shim('frame-box.ts')) ?? [])].filter(name => !(name in frameBox))).toEqual([]);
    expect(used.has(shim('undrawn-parts.ts'))).toBe(true);
    expect(used.has(shim('text-width.ts'))).toBe(true);
  });

  it('measures no room around a message: that wrote on its root and styled every message twice', () => {
    expect(files).toContain('react/table-more.ts');
    expect(files).not.toContain('ui/frame-box.ts');
    expect(used.has(shim('frame-box.ts'))).toBe(true);
    expect(frameBox.roomOf().framed).toBe(false);
    expect(frameBox.docRoomJob()()).toBeUndefined();
  });
});

describe('the drawings that come late', () => {
  const { files } = graph(['react/index.tsx']);

  it('are the ones the contract names, and hold no other part and no Markdown reader', () => {
    expect([...LATE].sort()).toEqual([...DRAWN_PART_WORDS].sort());
    for (const name of LATE) expect(files).toContain(`parts/${name}/view.tsx`);
    // The engine of the charts names one shape of a line drawn in a sentence, which is no part of a text here.
    expect(otherParts(files, LATE)).toEqual(['parts/spark/preset.ts']);
    expect(files.filter(file => file === 'markdown.ts' || file.startsWith('vendor/'))).toEqual([]);
    // The kinds of chart are drawn and moved by Durian's own engine, which has the function that moves them in the drawing of its stage. No animation is here.
    expect(files).toContain('engine/render/svg.tsx');
    expect(files).not.toContain('react/animation.tsx');
  });
});

describe('the drawing of a state, class or ER diagram', () => {
  const { files, used } = graph(['react/diagram.tsx', 'core/scene.ts']);

  it('holds the one engine that draws it, and no part, no Markdown reader and no newer engine', () => {
    expect(files).toContain('ui/anim.tsx');
    expect(files).toContain('core/scene.ts');
    expect(
      files.filter(file => file === 'markdown.ts' || file.startsWith('vendor/') || file.startsWith('engine/')),
    ).toEqual([]);
    expect(otherParts(files, [])).toEqual([]);
    expect([...used.keys()].filter(target => target === shim('diagram-scene.ts'))).toEqual([]);
  });

  it('asks for no 3D stage', () => {
    expect(readFileSync(join(src, 'ui/anim.tsx'), 'utf8')).toContain('import("./anim3d")');
    expect(redirectedImport('./anim3d', join(src, 'ui/anim.tsx'), root)).toBe(shim('undrawn-parts.ts'));
  });
});

describe('the chart', () => {
  it('moves from one state to the next by Durian’s own function: nothing of ours stands in for it', () => {
    const painter = join(src, 'engine/charts/paint.tsx');
    const taken = importsOf(readFileSync(painter, 'utf8')).filter(({ names }) => names.includes('tweenFrames'));
    expect(taken.map(({ from }) => from)).toEqual(['../render/svg']);
    expect(redirectedImport('../render/svg', painter, root)).toBeNull();
    expect(graph(['react/chart.tsx']).files).toContain('engine/render/svg.tsx');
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
    expect(heldEngines.isStagePart()).toBe(false);
    expect(heldEngines.setStageRoles()).toBeUndefined();
    expect(undrawnParts.AnimationPart()).toBeNull();
  });
});

describe('partList', () => {
  it('replaces the lists, and each still has the names Durian, or our page, reads from it', () => {
    for (const name of [
      'parts/generated/registry.ts',
      'parts/generated/inline.tsx',
      'parts/generated/react.tsx',
      'react/index.tsx',
    ]) {
      const file = join(src, name);
      const ours = partList(file) ?? '';
      const theirs = readFileSync(file, 'utf8');
      const exported = [...ours.matchAll(/^export const (\w+)/gmu)].map(match => match[1] ?? '');
      expect(exported.length).toBeGreaterThan(0);
      for (const each of exported)
        expect(theirs).toMatch(new RegExp(`export (?:const|\\{[^}]*\\b)\\s*${each}\\b`, 'u'));
      for (const { from } of importsOf(ours))
        expect(fileOf(from.startsWith('/') ? from : join(dirname(file), from)), from).toBeDefined();
    }
    // No formula is read but through our rule for dollar signs.
    const registry = partList(join(src, 'parts/generated/registry.ts')) ?? '';
    expect(registry).toContain('[glossaryInline, onlyFormulas(mathInline), referencesInline, sparkInline]');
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
    'codewalk.css (scoped)',
  ];
  const more = ['hold.css (scoped)', 'parts/kit/kit.css (scoped)', 'parts/glossary/style.css (scoped)'];
  const last = [
    'parts/math/style.css (scoped)',
    'parts/spark/style.css (scoped)',
    'parts/references/style.css (scoped)',
    'parts/gallery/style.css (scoped)',
    "dh.css (the package's own rules)",
    "motion: the reader's setting, or a host style that turns motion off",
    'phones: nothing pushes the page sideways',
    'styles/data-type.css (the data type layer, scoped)',
  ];
  const sheet = (names: readonly string[]): string =>
    names.map(name => `${mark(name)}\n.x{y:${name.length}}`).join('\n');
  const all = [...kept, ...more, ...last];

  it('keeps the sheets of what is drawn and drops the others and every font face', () => {
    const css = `${sheet(all)}\n${mark('parts/map/style.css (scoped)')}\n.atlas{a:b}\n${mark('stage.css (scoped)')}\n.stage{a:b}`;
    const drawn = drawnStyles(css.replace('.x{', '@font-face { font-family: X; src: local("X"); }\n.x{'));
    expect(drawn).not.toContain('atlas');
    expect(drawn).not.toContain('.stage');
    expect(drawn).not.toContain('@font-face');
    expect(drawn.match(/\.x\{/gu)).toHaveLength(all.length);
  });

  it('makes the stylesheet that comes late of the sheets of those parts alone', () => {
    const late = LATE.map(name => `parts/${name}/style.css (scoped)`).filter(name => !all.includes(name));
    const css = `${sheet(all)}\n${sheet(late)}\n${mark('refs.css (scoped)')}\n.atlas{a:b}`;
    const drawn = drawnStyles(css, 'late');
    expect(drawn.match(/\.x\{/gu)).toHaveLength(late.length);
    expect(drawn).not.toContain('atlas');
    expect(drawnStyles(css).match(/\.x\{/gu)).toHaveLength(all.length);
    expect(() => drawnStyles(sheet(all), 'late')).toThrow('missing sheets [parts/audio/style.css (scoped)');
  });

  it('holds a sheet that a release adds, and refuses a stylesheet that one is gone from', () => {
    const more = `${sheet(all)}\n${mark('brand-new.css (scoped)')}\n.new{a:b}\n${mark('refs.css (scoped)')}\n.ref{a:b}`;
    expect(drawnStyles(more)).toContain('.new{a:b}');
    expect(drawnStyles(more)).not.toContain('.ref');
    expect(
      drawnStyles(`${more}\n${sheet(LATE.map(name => `parts/${name}/style.css (scoped)`))}`, 'late'),
    ).not.toContain('.new');
    expect(() => drawnStyles(sheet(all.slice(1)))).toThrow('missing sheets [theme.css (scoped)]');
  });
});
