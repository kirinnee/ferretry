import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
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
 * ONLY WHAT A MESSAGE USES. Durian is a whole publishing system since 0.7.0: 31 more parts, two chart engines, an animation engine, maps,
 * PDF, video, 3D. A plain import of it is a parser of 708 KB and a renderer of 380 KB gzip. Three seams keep to what this app draws, and
 * `packages/app/tests/integration/durian-bundle.test.ts` and `tests/perf/hypermedia-size.test.ts` hold the bundle to them:
 *  - the parser's imports of the drawing engines go to stand-ins ({@link redirectedImport});
 *  - the package's three generated lists of parts name only ours ({@link partList});
 *  - its stylesheet keeps only the sheets of what is drawn ({@link drawnStyles}).
 *
 * `codehike`, `github-slugger` and the libraries its vendored markdown-it imports (`entities`, `linkify-it`, `mdurl`, `punycode.js`,
 * `uc.micro`) are Durian's alone and resolve from its install. What only its other parts use (cytoscape, katex, pdfjs-dist, hls.js,
 * lottie-web, d3-sankey, three …) is installed and in no bundle. The strict React entry (`durian-markdown/react/strict`) is the one to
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
 *   5. a NEW PART is a new fence word, and old messages use such words for code: `tests/unit/app/hypermedia/plain-fences.test.ts` fails
 *      until the word is in `contract/durian-fences.ts` (shown as code, as before) or the part is drawn on purpose.
 */

/** The reviewed release: tag `v0.12.0` (signed), the commit it points at, and the tag object. MIT. */
const DURIAN_PIN = {
  tag: 'v0.12.0',
  tagObject: 'cde51832a6dd99555a3b970444f1bff1f8266dda',
  commit: '56613efea79a7ab231654dfc2b1debee4b513e94',
} as const;

const PACKAGE = 'durian-markdown';
/** The generated stylesheet's import name and its virtual module id. */
const STYLES = `${PACKAGE}/styles.css`;
const STYLES_ID = `\0${STYLES}`;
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
const TABLE_MORE = fileURLToPath(new URL('./hypermedia/durian-shims/table-more.ts', import.meta.url));
const HELD_ENGINES = fileURLToPath(new URL('./hypermedia/durian-shims/held-engines.ts', import.meta.url));
const PAGE_MARKDOWN = fileURLToPath(new URL('./hypermedia/durian-shims/page-markdown.ts', import.meta.url));
const TEXT_WIDTH = fileURLToPath(new URL('./hypermedia/durian-shims/text-width.ts', import.meta.url));
const UNDRAWN_PARTS = fileURLToPath(new URL('./hypermedia/durian-shims/undrawn-parts.ts', import.meta.url));

/** The files of the parser, and the drawing engines they import: every one of those parts is held as code before the parser reads it. */
const PARSER_FILES = ['core/dh-lib.ts', 'document.ts', 'core/doccheck.ts', 'core/narration.ts'];
const ENGINES = [
  ...['core/chart', 'core/chart-llm', 'core/chart11', 'core/scene', 'core/diagrams', 'core/stage', 'core/stage-part'],
  ...['engine/page', 'engine/bridge'],
];

/** Every import of Durian's that is resolved to a stand-in: its importers, what they import (under `src/`), and the stand-in. */
const REDIRECTS: readonly (readonly [importers: readonly string[], targets: readonly string[], standIn: string])[] = [
  [PARSER_FILES, ENGINES, HELD_ENGINES],
  // The page of an interactive part (it parses author HTML in a frame of its own) belongs to a reference nobody resolves here.
  [['refs.ts'], ['core/interactive'], HELD_ENGINES],
  // The alignment grid's chip widths import the scene compiler for ONE function (+81 KB gzip of every first load without this).
  [['core/chipw.ts'], ['core/scene'], TEXT_WIDTH],
  // The renderer runs on the page and the reader in the worker: this one import put markdown-it on the page as well.
  [['react/markdown.tsx'], ['markdown', 'parts/gallery/open-image'], PAGE_MARKDOWN],
  // Durian's own marks on a wide table (data-more, the swipe line, the room of a frame): the work ours does once for the page (header of the stand-in).
  [['react/document.tsx'], ['react/table-more'], TABLE_MORE],
  // The strict entry names every part, and the package says some of them have effects: a bundler keeps them, with the 3D engine.
  [
    ['react/strict.tsx'],
    ['react/codewalk', 'react/chart', 'react/animation', 'react/diagram', 'react/reference'],
    UNDRAWN_PARTS,
  ],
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

/**
 * THE THREE LISTS DURIAN GENERATES OF ITS PARTS (`src/parts/generated/`), with only the parts of a message in them: the words of our word
 * list (`glossary`) and the list of references with its citations. The files are lists and nothing else, so each is given these lines in
 * its place, where every other part's code would be imported by its first line.
 */
const PART_LISTS: Readonly<Record<string, string>> = {
  'registry.ts': `import references from '../references/part';
import glossaryInline from '../glossary/inline';
import referencesInline from '../references/inline';
export const FOLDER_PARTS = { references };
export const FOLDER_PART_DEFS = FOLDER_PARTS;
export const FOLDER_PART_NAMES = ['references'];
export const INLINE_PARTS = [glossaryInline, referencesInline];
export const INLINE_PART_NAMES = ['glossary', 'references'];
`,
  'inline.tsx': `import { inlineComponent } from '../inline-react';
import Glossary from '../glossary/inline-view';
import References from '../references/inline-view';
export const FOLDER_INLINE_COMPONENTS = {
  glossary: inlineComponent('glossary', Glossary),
  references: inlineComponent('references', References),
};
`,
  'react.tsx': `import { partComponent } from '../react';
import References from '../references/view';
export const ReferencesPart = partComponent('references', References);
export const FOLDER_PART_COMPONENTS = { references: ReferencesPart };
`,
};
const PART_LIST = /[\\/]durian-markdown[\\/]src[\\/]parts[\\/]generated[\\/](registry\.ts|inline\.tsx|react\.tsx)$/u;

/** What `file` holds in our builds when it is one of the three lists, else `null`. */
export const partList = (file: string): string | null => PART_LISTS[PART_LIST.exec(file)?.[1] ?? ''] ?? null;

/**
 * THE SHEETS OF WHAT IS DRAWN. Durian's one stylesheet is 85 KB gzip, most of it for parts that are not drawn here. It marks each sheet it
 * was made of with a comment line, and these are the marks: `true` is kept. A mark this map does not hold, or one that is gone, fails the
 * build, so a release that adds or moves a sheet is decided about and never dropped, or shipped, in silence.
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
    ...['parts/kit/kit.css (scoped)', 'parts/glossary/style.css (scoped)', 'parts/references/style.css (scoped)'],
    ...["dh.css (the package's own rules)"],
    ...[
      "motion: the reader's setting, or a host style that turns motion off",
      'phones: nothing pushes the page sideways',
    ],
    ...['styles/data-type.css (the data type layer, scoped)'],
  ].map((name): [string, boolean] => [name, true]),
);
// MEASURING ONLY: the sheets of text, code, tables and links (theme, base, dh.css, motion, phones); the rest left out
for (const name of ['controls.css (scoped)', 'parts.css (scoped)', 'tiers.css (scoped)', 'hold.css (scoped)', 'parts/kit/kit.css (scoped)', 'parts/glossary/style.css (scoped)', 'parts/references/style.css (scoped)', 'styles/data-type.css (the data type layer, scoped)']) (SHEETS as Map<string, boolean>).delete(name);
const SHEET_MARK = /^\/\* ---- (.*?) ---- \*\/$/gmu;
/** Sheets that are left out: every other part's, the drawing engines', and a reference to a part. */
const LEFT_OUT =
  /^(?:(?:controls|parts|tiers|hold)\.css|parts\/kit\/kit\.css|styles\/data-type\.css|(?:chartprims|charts11|codewalk|colours|diagrams|inline-marks|pagecharts|refs|stage)\.css|parts\/[a-z-]+\/style\.css|diff\/style\.css|engine\/.*) ?/u;

/** `css` with only the sheets a message needs, and without the package's font faces (it names fonts of the machine we never ask for). */
export const DRAWN_SHEETS: readonly string[] = [...SHEETS.keys()];

/**
 * THE BLOCK "HOLD, THEN SHOW" OF `parts.css` IS LEFT OUT, WHOLE (new in 0.12.0). Its rules end in "any child but `.dh-turn`", which can be
 * any element, so from 768 px on, where the app's own layout looks below a chat's row with `:has()`, each row put in or taken out made the
 * browser style the whole chat again: scrolling up through 20,000 rows took 6.0 s of style work instead of 0.6 s.
 * It hides a drawing the SERVER made until the page has redrawn it. Nothing here is drawn on a server, and a fence still arriving is code
 * (`fence-boundaries.ts`): a terminal or an alignment grid stands there at once, as in the release before. Whole, because one of its
 * rules is the safety net of the others. The five pieces are matched as they stand, once: a release that changes them stops the build.
 */
const HOLD_THEN_SHOW =
  /^@media \(scripting: enabled\) \{\n(?:(?!\}$).*\n)*\}\n@media print \{\n(?:(?!\}$).*\n)*\}\n@media \(prefers-reduced-motion: reduce\) \{\n(?:(?!\}$).*\n)*\}\n@keyframes dh-late \{.*\}\n@keyframes dh-show \{.*\}$/gmu;

function withoutHoldThenShow(css: string): string {
  const pieces = css.split(HOLD_THEN_SHOW);
  const rest = pieces.join('');
  if (pieces.length === 1) return css;
  if (pieces.length !== 2 || /data-dh-shown|\bdh-(?:late|show)\b/u.test(rest))
    throw new Error(
      `Durian's block "hold, then show" (parts.css) changed: found ${pieces.length - 1} times. Read it again and decide in app/vite-durian.ts.`,
    );
  return rest;
}

export function drawnStyles(css: string): string {
  const marks = [...css.matchAll(SHEET_MARK)];
  const names = marks.map(mark => mark[1] ?? '');
  const unknown = names.filter(name => !SHEETS.has(name) && !LEFT_OUT.test(name));
  const gone = [...SHEETS.keys()].filter(name => !names.includes(name));
  if (unknown.length > 0 || gone.length > 0)
    throw new Error(
      `Durian's stylesheet changed: new sheets [${unknown.join(', ')}], missing sheets [${gone.join(', ')}]. Decide about each in app/vite-durian.ts.`,
    );
  const kept = marks.flatMap((mark, at) =>
    SHEETS.has(names[at] ?? '') ? [css.slice(mark.index, marks[at + 1]?.index)] : [],
  );
  return withoutHoldThenShow(kept.join('')).replace(/@font-face\s*\{[^}]*\}\s*/gu, '');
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

/** The file an import of the package, or one of its own that is redirected, is read from; `null` for every other import. */
function durianModule(source: string, importer: string | undefined): string | null {
  const { root, exports } = installedPackage();
  const redirected = redirectedImport(source, importer, root);
  if (redirected !== null) return redirected;
  if (source !== PACKAGE && !source.startsWith(`${PACKAGE}/`)) return null;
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
    if (STYLES_MODULE.test(source)) {
      const resolved = await this.resolve(source, importer, { skipSelf: true });
      return resolved === null ? null : { id: resolved.id, moduleSideEffects: true };
    }
    return durianModule(source, importer);
  },
  load(id: string): string | null {
    return id === STYLES_ID ? drawnStyles(buildStyles(installedPackage().root)) : partList(id);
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
 * WHAT THE DURIAN WORKER ADDS (r12 H11): no DOM. micromark (which reads every message's fences) decodes character references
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
const GENERATED_LISTS = /durian-markdown[\\/]src[\\/]parts[\\/]generated[\\/](?:registry\.ts|inline\.tsx|react\.tsx)$/u;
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
        const file = path === STYLES ? null : durianModule(path, importer);
        return file === null ? undefined : { path: file };
      });
      bunPartLists.setup(build);
    },
  } satisfies BunPlugin,
} as const;
