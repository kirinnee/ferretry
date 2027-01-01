import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { BunPlugin } from 'bun';

/**
 * WHAT THE APP SHELL'S VITE CONFIG NEEDS TO BUILD `durian-markdown` — the hypermedia renderer's package — the way
 * `vite-voice.ts` serves Voice: the shell registers {@link durianBuild}'s plugin and owns nothing else about it.
 *
 * THE PACKAGE ARRIVES AS SOURCE. It is a git dependency pinned to a tag's commit (`package.json`, `bun.lock`), its
 * `dist/` is made by a `prepare` script, and the install runs `--ignore-scripts` (`nix/ferretry.nix`), so there is no
 * `dist/`. The plugin therefore resolves every `durian-markdown` import to the file its `exports` map names under
 * the `bun` condition (its own TypeScript source), reading that map, never a copy of it; and it builds the stylesheet
 * (`durian-markdown/styles.css`) from the package's own `scripts/build-css.ts`, the script its `prepare` would have
 * run. The `bun` condition is applied to this ONE package: a global `resolve.conditions` entry would also change which
 * build of every other dependency the bundle picks.
 *
 * ONLY WHAT A MESSAGE USES, AND ONLY WHEN IT DOES. Durian is a whole publishing system since 0.7.0: 31 more parts, two chart engines, an animation
 * engine, maps, PDF, video, 3D. A plain import of it is a parser of 708 KB and a renderer of 380 KB gzip. Every part is drawn here, and three seams keep each one's weight out of the first load;
 * `packages/app/tests/integration/durian-bundle.test.ts` and `tests/perf/hypermedia-size.test.ts` hold the bundle to them:
 *  - the parser's imports of the drawing engines go to stand-ins ({@link redirectedImport});
 *  - the package's lists of parts are divided by when the page needs them ({@link partList});
 *  - its stylesheet is divided the same way ({@link drawnStyles}).
 *
 * `codehike`, `github-slugger` and the libraries its vendored markdown-it imports (`entities`, `linkify-it`, `mdurl`, `punycode.js`,
 * `uc.micro`) are Durian's alone and resolve from its install. What only one part uses (cytoscape, katex, pdfjs-dist, hls.js, lottie-web, three …)
 * comes with that part, or by an import of its own when one is on the screen. The strict React entry (`durian-markdown/react/strict`) is the one to
 * import: no module it reaches sets an HTML string.
 *
 * THE PIN IS A DECISION, NOT A RANGE (owner choice C8): a newer Durian comes in by a PR that reads its CHANGELOG and
 * re-runs the hostile and format fixtures. `DURIAN_PIN` is the record, and the build refuses an installed version
 * that is not the pinned tag's.
 *
 * THE PIN-BUMP CHECKLIST (every item is in the PR that moves `DURIAN_PIN`, `package.json` and `bun.lock` together):
 *   1. read the new tag's CHANGELOG; any API change in the slots and blocks `app/hypermedia/` uses is handled in the same PR;
 *   2. re-run `hypermedia-csp.visual.test.ts` (every format and hostile fixture: 0 violations, 0 Trusted Types errors);
 *   3. READ `scripts/build-css.ts` IN THE NEW TAG: this build runs it, as code, in a child process on every Vite build
 *      (`runStyleBuild`), with `PATH` and no other environment. A new line there that reads the environment, the network or
 *      anything outside the package is a supply-chain change: the PR names it, and the reviewer reads it as code that runs
 *      on every developer machine and CI runner;
 *   4. re-measure `tests/perf/hypermedia-size.test.ts` and say what moved;
 *   5. a NEW PART is drawn with nobody naming it. Run `tests/support/durian-parts/generate.ts` for the words the Board and Voice know;
 *      `tests/unit/app/hypermedia/new-parts.test.ts` asks one thing of it: does it fetch, run or set HTML?
 */

/** The reviewed release: tag `v0.13.5` (signed), the tag object and the commit it points at. MIT. */
const DURIAN_PIN = {
  tag: 'v0.13.5',
  tagObject: 'd4ba67b65de38f45016d7ee07633e3bae9078e42',
  commit: 'f36fcfe18af1bc735b060ece4557112b63b88ce4',
} as const;

const PACKAGE = 'durian-markdown';
/** The generated stylesheet's import name and its virtual module id. */
const STYLES = `${PACKAGE}/styles.css`;
const STYLES_ID = `\0${STYLES}`;
/** The same of the sheets of the parts that come with their own chunk (`app/hypermedia/late-parts.tsx`). */
const LATE_STYLES = `${PACKAGE}/late-styles.css`;
const LATE_STYLES_ID = `\0${LATE_STYLES}`;
/** And of the chart's (`app/hypermedia/late-chart.tsx`). */
const CHART_STYLES = `${PACKAGE}/chart-styles.css`;
const CHART_STYLES_ID = `\0${CHART_STYLES}`;
/** And of the animation's (`app/hypermedia/late-animation.tsx`), which takes the chart's beside it. */
const ANIMATION_STYLES = `${PACKAGE}/animation-styles.css`;
const ANIMATION_STYLES_ID = `\0${ANIMATION_STYLES}`;
/** And of a state, class or ER diagram's (`app/hypermedia/late-diagram.tsx`). */
const DIAGRAM_STYLES = `${PACKAGE}/diagram-styles.css`;
const DIAGRAM_STYLES_ID = `\0${DIAGRAM_STYLES}`;
/** What Durian's own files are resolved from: a file of THIS package. */
const OWNER = fileURLToPath(new URL('../package.json', import.meta.url));

interface ResolveContext {
  resolve(source: string, importer?: string, options?: { skipSelf?: boolean }): Promise<{ id: string } | null>;
}

/**
 * THE STYLESHEET'S OWN IMPORT (`app/hypermedia/dh-styles.ts`, loaded by the Conversation surfaces) HAS A SIDE EFFECT, and this
 * package declares none (`"sideEffects": false`, which the hosted-relay guard `scripts/validate/relay-config.sh` requires of every
 * workspace package a Worker could import). A bare import of a side-effect-free module is dropped, and the app shipped no Durian
 * CSS (r12 H8 review, item 3). The plugin that builds Durian says so for this one module, where the stylesheet is made.
 */
const STYLES_MODULE = /(^|\/)hypermedia\/dh-styles\.ts$/u;

interface Installed {
  readonly root: string;
  readonly exports: Record<string, string | { bun?: string }>;
  readonly version: string;
}

let installed: Installed | undefined;
/** The installed package, read once: its folder (symlinks resolved, as Vite sees importers), exports map and version. */
function installedPackage(): Installed {
  if (installed !== undefined) return installed;
  const root = dirname(createRequire(OWNER).resolve(`${PACKAGE}/package.json`));
  const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as Pick<
    Installed,
    'exports' | 'version'
  >;
  installed = { root, exports: manifest.exports, version: manifest.version };
  return installed;
}

/** `true` for a source file inside the Durian package (an importer Vite resolved to its real path). */
const insideDurian = (importer: string, root: string): boolean => importer.startsWith(root + sep);

/** Our stand-ins for Durian's own modules (`hypermedia/durian-shims/`, headers there). Each path is written whole: knip follows no built one. */
const CHART_GLIDE = fileURLToPath(new URL('./hypermedia/durian-shims/chart-glide.ts', import.meta.url));
const DOLLARS = fileURLToPath(new URL('./hypermedia/durian-shims/dollars.ts', import.meta.url));
const DIAGRAM_SCENE = fileURLToPath(new URL('./hypermedia/durian-shims/diagram-scene.ts', import.meta.url));
const FRAME_BOX = fileURLToPath(new URL('./hypermedia/durian-shims/frame-box.ts', import.meta.url));
const HELD_ENGINES = fileURLToPath(new URL('./hypermedia/durian-shims/held-engines.ts', import.meta.url));
const TEXT_WIDTH = fileURLToPath(new URL('./hypermedia/durian-shims/text-width.ts', import.meta.url));
const UNDRAWN_PARTS = fileURLToPath(new URL('./hypermedia/durian-shims/undrawn-parts.ts', import.meta.url));

/** The files of the parser, and the drawing engines they import. */
const PARSER_FILES = ['core/dh-lib.ts', 'document.ts', 'core/doccheck.ts', 'core/narration.ts'];
const ENGINES = ['core/scene', 'core/stage', 'core/stage-part', 'engine/page', 'engine/bridge'];

/** Every import of Durian's that is resolved to a stand-in: its importers, what they import (under `src/`), and the stand-in. */
const REDIRECTS: readonly (readonly [importers: readonly string[], targets: readonly string[], standIn: string])[] = [
  [PARSER_FILES, ENGINES, HELD_ENGINES],
  // A state, class or ER diagram is read here and laid out on the page (header of the stand-in).
  [['core/diagram.ts'], ['core/scene'], DIAGRAM_SCENE],
  // The page of an interactive part (it parses author HTML in a frame of its own) belongs to a reference nobody resolves here.
  [['refs.ts'], ['core/interactive'], HELD_ENGINES],
  // The alignment grid's chip widths import the scene compiler for ONE function (+81 KB gzip of every first load without this).
  [['core/chipw.ts', 'core/stage-core.ts'], ['core/scene'], TEXT_WIDTH],
  // The chart takes one function of the stage renderer, which holds the whole animation engine.
  [['engine/charts/paint.tsx'], ['engine/render/svg'], CHART_GLIDE],
  // The room inside a bordered box, measured and written again for every message: it styled each one twice (header of the stand-in).
  [['react/table-more.ts'], ['ui/frame-box'], FRAME_BOX],
  // The strict entry names every part, and the package says some of them have effects: a bundler keeps them, with the 3D engine.
  [
    ['react/strict.tsx'],
    ['react/codewalk', 'react/chart', 'react/animation', 'react/diagram', 'react/reference'],
    UNDRAWN_PARTS,
  ],
  // The animation is drawn by the one engine; the two before it are named beside it and never chosen.
  [['react/animation.tsx'], ['ui/anim', 'ui/stage'], UNDRAWN_PARTS],
  // The first of those two draws the diagrams, which have no 3D view: its 3D stage is asked for by nothing.
  [['ui/anim.tsx'], ['ui/anim3d'], UNDRAWN_PARTS],
];

/**
 * WHICH DURIAN IMPORTS ARE REDIRECTED (r12 H8 fix): {@link REDIRECTS}. Matched on the importer's and the imported file's path under
 * Durian's `src/`, so a Durian release that moves one fails the build tests (`tests/unit/app/vite-durian-redirects.test.ts`, which finds
 * every pair in the installed source, and the size test) rather than silently shipping it again.
 */
export function redirectedImport(source: string, importer: string | undefined, root: string): string | null {
  if (importer === undefined || !source.startsWith('.') || !insideDurian(importer, root)) return null;
  const src = join(root, 'src');
  const from = relative(src, importer);
  const target = relative(src, join(dirname(importer), source));
  return REDIRECTS.find(([importers, targets]) => importers.includes(from) && targets.includes(target))?.[2] ?? null;
}

/** The folders of Durian's parts that hold each of `files`, in name order. */
const partFolders = (...files: readonly string[]): readonly string[] => {
  const parts = join(installedPackage().root, 'src/parts');
  return readdirSync(parts)
    .filter(name => files.every(file => existsSync(join(parts, name, file))))
    .sort();
};
/** The parts that stand in a sentence, so in any text: with the page from the start. */
const INLINE_PARTS = partFolders('inline.ts', 'inline-view.tsx');
/**
 * THE PARTS DURIAN KEEPS IN FOLDERS OF THEIR OWN, by their fence word: every one the installed release has, so one that a release adds is drawn. The
 * parser holds the reading of each; the page holds none until a text has one. The list of references is the one that comes with the page: it
 * stands under the marks of a sentence.
 */
export const LATE_PARTS: readonly string[] = partFolders('part.ts', 'view.tsx').filter(name => name !== 'references');
/** The name a part has in the lists below: its folder's may hold a dash. */
const named = (part: string): string => part.replace(/-(\w)/gu, (_, letter: string) => letter.toUpperCase());

/**
 * DURIAN'S LISTS OF ITS PARTS, divided by when the page needs them. The three it generates (`src/parts/generated/`) hold what stands in a sentence, the list of
 * references and, for the parser, {@link LATE_PARTS}: the files are lists and nothing else, so each is given these lines in its place, where the code of
 * every part would come with the first load. The fourth is the package's entry with every part of it (`durian-markdown/react`): the page asks it for {@link LATE_PARTS}.
 * A formula in dollar signs is read through our own rule (`durian-shims/dollars.ts`).
 */
const inlineOf = (name: string): string => `${named(name)}Inline`;
const PART_LISTS: Readonly<Record<string, string>> = {
  'registry.ts': `import references from '../references/part';
${LATE_PARTS.map(name => `import ${named(name)} from '../${name}/part';`).join('\n')}
${INLINE_PARTS.map(name => `import ${inlineOf(name)} from '../${name}/inline';`).join('\n')}
import { onlyFormulas } from ${JSON.stringify(DOLLARS)};
export const FOLDER_PARTS = { references, ${LATE_PARTS.map(name => `'${name}': ${named(name)}`).join(', ')} };
export const FOLDER_PART_DEFS = FOLDER_PARTS;
export const FOLDER_PART_NAMES = ['references', ${LATE_PARTS.map(name => `'${name}'`).join(', ')}];
export const INLINE_PARTS = [${INLINE_PARTS.map(name => (name === 'math' ? 'onlyFormulas(mathInline)' : inlineOf(name))).join(', ')}];
export const INLINE_PART_NAMES = [${INLINE_PARTS.map(name => `'${name}'`).join(', ')}];
`,
  'inline.tsx': `import { inlineComponent } from '../inline-react';
${INLINE_PARTS.map(name => `import ${inlineOf(name)} from '../${name}/inline-view';`).join('\n')}
export const FOLDER_INLINE_COMPONENTS = {
${INLINE_PARTS.map(name => `  '${name}': inlineComponent('${name}', ${inlineOf(name)}),`).join('\n')}
};
`,
  'react.tsx': `import { partComponent } from '../react';
import References from '../references/view';
export const ReferencesPart = partComponent('references', References);
export const FOLDER_PART_COMPONENTS = { references: ReferencesPart };
`,
  'index.tsx': `import { partComponent } from '../parts/react';
${LATE_PARTS.map(name => `import ${named(name)} from '../parts/${name}/view';`).join('\n')}
export const ALL_PARTS = {
${LATE_PARTS.map(name => `  '${name}': partComponent('${name}', ${named(name)}),`).join('\n')}
};
`,
};
const PART_LIST =
  /[\\/]durian-markdown[\\/]src[\\/](?:parts[\\/]generated[\\/](registry\.ts|inline\.tsx|react\.tsx)|react[\\/](index\.tsx))$/u;

/** What `file` holds in our builds when it is one of the lists, else `null`. */
export function partList(file: string): string | null {
  const [, generated, entry] = PART_LIST.exec(file) ?? [];
  return PART_LISTS[generated ?? entry ?? ''] ?? null;
}

/**
 * THE SHEETS, divided the same way. Durian's one stylesheet is 85 KB gzip; it marks each sheet it was made of with a comment line, and these are the marks. One that
 * comes late stands in a map of its own below, {@link LEFT_OUT} names the few nobody needs, and EVERY OTHER IS IN THE FIRST, so a sheet that a release adds
 * is there. A mark that is gone fails the build: what it held would be missing in silence.
 */
const SHEETS: ReadonlyMap<string, boolean> = new Map(
  [
    ...[
      'theme.css (scoped)',
      'base.css (scoped)',
      'controls.css (scoped)',
      'parts.css (scoped)',
      'tiers.css (scoped)',
      'hold.css (scoped)',
    ],
    'parts/kit/kit.css (scoped)',
    ...INLINE_PARTS.map(name => `parts/${name}/style.css (scoped)`),
    // The full-screen view of a picture in a sentence is the gallery's.
    'parts/gallery/style.css (scoped)',
    ...["dh.css (the package's own rules)"],
    ...[
      "motion: the reader's setting, or a host style that turns motion off",
      'phones: nothing pushes the page sideways',
    ],
    ...['styles/data-type.css (the data type layer, scoped)'],
  ].map((name): [string, boolean] => [name, true]),
);
const SHEET_MARK = /^\/\* ---- (.*?) ---- \*\/$/gmu;
/** The sheets of the parts that come late, in a stylesheet of their own; not those a text needs from the start. */
const LATE_SHEETS: ReadonlyMap<string, boolean> = new Map(
  LATE_PARTS.map((name): [string, boolean] => [`parts/${name}/style.css (scoped)`, true]).filter(
    ([name]) => !SHEETS.has(name),
  ),
);
/**
 * The sheets of the chart, in a stylesheet of their own. The data type layer is in it once more: Durian keeps it last, so no sheet of a part
 * out-ranks it, and this sheet is loaded after the first one.
 */
const CHART_SHEETS: ReadonlyMap<string, boolean> = new Map(
  [
    ...['chartprims.css (scoped)', 'charts11.css (scoped)', 'pagecharts.css (scoped)', 'colours.css (scoped)'],
    ...['engine/render/engine.css and its imports (scoped)', 'engine/render/atoms.ts (scoped)'],
    ...['styles/data-type.css (the data type layer, scoped)'],
  ].map((name): [string, boolean] => [name, true]),
);
const ANIMATION_SHEETS: ReadonlyMap<string, boolean> = new Map([
  ['stage.css (scoped)', true],
  ['inline-marks.css (scoped)', true],
]);
const DIAGRAM_SHEETS: ReadonlyMap<string, boolean> = new Map([
  ['diagrams.css (scoped)', true],
  ['inline-marks.css (scoped)', true],
]);
/** Which of the sheets each stylesheet of ours holds. */
const STYLESHEETS = {
  first: SHEETS,
  late: LATE_SHEETS,
  chart: CHART_SHEETS,
  animation: ANIMATION_SHEETS,
  diagram: DIAGRAM_SHEETS,
} as const;
/** The sheets left out: of the code walk and of a reference to a part, which are not drawn, and of a library the parts do not use. */
const LEFT_OUT = /^(?:(?:codewalk|refs)\.css|diff\/style\.css) /u;

/** Every sheet that has a place of its own. */
export const DRAWN_SHEETS: readonly string[] = [
  ...new Set(Object.values(STYLESHEETS).flatMap(sheets => [...sheets.keys()])),
];
/** `css` with only the sheets of one stylesheet, and without the package's font faces (it names fonts of the machine we never ask for). */
export function drawnStyles(css: string, sheets: keyof typeof STYLESHEETS = 'first'): string {
  const kept = STYLESHEETS[sheets];
  const marks = [...css.matchAll(SHEET_MARK)];
  const names = marks.map(mark => mark[1] ?? '');
  const gone = [...kept.keys()].filter(name => !names.includes(name));
  if (gone.length > 0)
    throw new Error(
      `Durian's stylesheet changed: missing sheets [${gone.join(', ')}]. Say in app/vite-durian.ts where what they held stands now.`,
    );
  const holds = (name: string): boolean =>
    kept.has(name) || (sheets === 'first' && !DRAWN_SHEETS.includes(name) && !LEFT_OUT.test(name));
  return marks
    .flatMap((mark, at) => (holds(names[at] ?? '') ? [css.slice(mark.index, marks[at + 1]?.index)] : []))
    .join('')
    .replace(/@font-face\s*\{[^}]*\}\s*/gu, '');
}

/**
 * What the stylesheet child may see of the build's environment: `PATH` (to find `bun`) and nothing else. The child runs a
 * script that arrives from a git dependency, in every Vite build, in a process that inherits whatever the build was started
 * with (a CI job's tokens, a developer's credentials); it needs none of it, so it is handed none (r12 H8, Opus review of H1).
 */
export const styleBuildEnvironment = (env: NodeJS.ProcessEnv): Record<string, string> =>
  env.PATH === undefined ? {} : { PATH: env.PATH };

/**
 * The stylesheet, built by the package's own script (`prepare` would write it to `dist/styles.css`). The script is
 * TypeScript inside `node_modules`, which Node will not import and Bun will, so it runs in a `bun` child that prints
 * the CSS; nothing is written into the package. The child gets {@link styleBuildEnvironment}, not the build's environment.
 */
export function runStyleBuild(root: string, env: NodeJS.ProcessEnv = process.env): string {
  const script = `import { buildCss } from ${JSON.stringify(join(root, 'scripts/build-css.ts'))}; process.stdout.write(buildCss());`;
  return execFileSync('bun', ['--eval', script], {
    encoding: 'utf8',
    env: styleBuildEnvironment(env),
    maxBuffer: 16 * 1024 * 1024,
  });
}

let styles: string | undefined;
function buildStyles(root: string): string {
  styles ??= runStyleBuild(root);
  return styles;
}

/** What draws a state, class or ER diagram, and what lays one out: its `exports` map names no entry for them, so they are these files (a release that moves one fails the build). */
const UNNAMED: Readonly<Record<string, string>> = {
  [`${PACKAGE}/react/diagram`]: 'src/react/diagram.tsx',
  [`${PACKAGE}/scene`]: 'src/core/scene.ts',
};

/** The file an import of the package, or one of its own that is redirected, is read from; `null` for every other import. */
function durianModule(source: string, importer: string | undefined): string | null {
  const { root, exports } = installedPackage();
  const redirected = redirectedImport(source, importer, root);
  if (redirected !== null) return redirected;
  if (source !== PACKAGE && !source.startsWith(`${PACKAGE}/`)) return null;
  const unnamed = UNNAMED[source];
  if (unnamed !== undefined) return join(root, unnamed);
  const entry = exports[source === PACKAGE ? '.' : `.${source.slice(PACKAGE.length)}`];
  return typeof entry !== 'object' || entry.bun === undefined ? null : join(root, entry.bun);
}

const plugin = {
  name: 'fy-durian-markdown',
  // Before Vite's own resolver, which would follow the `import` condition to a `dist/` that does not exist.
  enforce: 'pre' as const,
  buildStart(): void {
    const { version } = installedPackage();
    const wanted = DURIAN_PIN.tag.slice(1);
    if (version !== wanted)
      throw new Error(
        `durian-markdown ${version} is installed but ${DURIAN_PIN.tag} (commit ${DURIAN_PIN.commit}) is pinned: ` +
          'move the pin only by a PR that reads its CHANGELOG and re-runs the Durian fixtures (docs/hypermedia.md).',
      );
  },
  async resolveId(
    this: ResolveContext,
    source: string,
    importer?: string,
  ): Promise<string | { id: string; moduleSideEffects?: boolean } | null> {
    if (source === STYLES) return STYLES_ID;
    if (source === LATE_STYLES) return LATE_STYLES_ID;
    if (source === CHART_STYLES) return CHART_STYLES_ID;
    if (source === ANIMATION_STYLES) return ANIMATION_STYLES_ID;
    if (source === DIAGRAM_STYLES) return DIAGRAM_STYLES_ID;
    if (STYLES_MODULE.test(source)) {
      const resolved = await this.resolve(source, importer, { skipSelf: true });
      return resolved === null ? null : { id: resolved.id, moduleSideEffects: true };
    }
    return durianModule(source, importer);
  },
  load(id: string): string | null {
    if (id === STYLES_ID) return drawnStyles(buildStyles(installedPackage().root));
    if (id === CHART_STYLES_ID) return drawnStyles(buildStyles(installedPackage().root), 'chart');
    if (id === ANIMATION_STYLES_ID) return drawnStyles(buildStyles(installedPackage().root), 'animation');
    if (id === DIAGRAM_STYLES_ID) return drawnStyles(buildStyles(installedPackage().root), 'diagram');
    return id === LATE_STYLES_ID ? drawnStyles(buildStyles(installedPackage().root), 'late') : partList(id);
  },
};

/** Only the dev server imports Vite's own worker URL into the shell's policy. A release build never adds the import. */
const devWorkerUrlPlugin = {
  name: 'fy-durian-dev-worker-url',
  apply: 'serve' as const,
  enforce: 'pre' as const,
  transform(code: string): string | null {
    const marker = 'import.meta.env.FY_DURIAN_DEV_WORKER_URL';
    if (!code.includes(marker)) return null;
    const module = fileURLToPath(new URL('./hypermedia/durian-worker-url.ts', import.meta.url));
    return `import __fyDurianDevWorkerUrl from ${JSON.stringify(module)};\n${code.replaceAll(marker, '__fyDurianDevWorkerUrl')}`;
  },
};

/**
 * WHAT THE DURIAN WORKER ADDS (r12 H11): no DOM. micromark decodes character references
 * through `decode-named-character-reference`, whose `browser` condition is a build that makes a `<i>` element and reads its text;
 * a worker has no `document`, so that build throws the moment the worker loads. The worker is given the same package's table
 * build (`index.js`), the one the page's own build is already redirected to for Trusted Types
 * (`app/scripts/trusted-types-plugins.ts`, which a plugin may not import). Anything but `index.js` or `index.dom.js` fails the build.
 */
const ENTITY_DECODER = 'decode-named-character-reference';
const workerPlugin = {
  name: 'fy-durian-worker-no-dom',
  enforce: 'pre' as const,
  async resolveId(this: ResolveContext, source: string, importer?: string): Promise<{ id: string } | null> {
    if (source !== ENTITY_DECODER) return null;
    const resolved = await this.resolve(source, importer, { skipSelf: true });
    if (resolved === null) return null;
    const match = /^(.*[\\/]decode-named-character-reference[\\/])index(?:\.dom)?\.js(\?.*)?$/u.exec(resolved.id);
    if (match === null)
      throw new Error(`${ENTITY_DECODER} resolved to ${resolved.id}, not index.js or index.dom.js: re-audit it`);
    return { ...resolved, id: `${match[1]}index.js${match[2] ?? ''}` };
  },
};

/** What the shell's `vite.config.ts` registers (`plugins`, and `workerPlugin` for the Durian worker's own build), and the pin record the build test reads. */
export const durianBuild = { plugin, workerPlugin, devWorkerUrlPlugin, pin: DURIAN_PIN } as const;

/** What a file of the package's lists holds, for a Bun build ({@link partList}). A release that moves one fails the build. */
const GENERATED_LISTS =
  /durian-markdown[\\/]src[\\/](?:parts[\\/]generated[\\/](?:registry\.ts|inline\.tsx|react\.tsx)|react[\\/]index\.tsx)$/u;
const bunPartLists: BunPlugin = {
  name: 'fy-durian-parts',
  setup(build) {
    build.onLoad({ filter: GENERATED_LISTS }, ({ path }) => ({
      contents: partList(path) ?? '',
      loader: path.endsWith('x') ? 'tsx' : 'ts',
    }));
  },
};

/**
 * THE SAME PACKAGE FOR BUN'S BUNDLER. `partLists` is for the `fy` program: `fy render check` imports the parser, and Durian's whole list of
 * parts would bring each one's own libraries (a maths engine among them) into it; the drawing engines stay, because the check reads an
 * animation. `source` is for a browser scene of a test: every seam the Vite plugin has, so a scene draws with what the app ships.
 */
export const durianBun = {
  partLists: bunPartLists,
  source: {
    name: 'fy-durian-source',
    setup(build) {
      build.onResolve({ filter: /^(?:\.\.?\/|durian-markdown(?:\/|$))/u }, ({ path, importer }) => {
        const file = [STYLES, LATE_STYLES, CHART_STYLES, ANIMATION_STYLES, DIAGRAM_STYLES].includes(path)
          ? null
          : durianModule(path, importer);
        return file === null ? undefined : { path: file };
      });
      bunPartLists.setup(build);
    },
  } satisfies BunPlugin,
} as const;
