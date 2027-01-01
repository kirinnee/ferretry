import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { durianBuild } from '../../app/vite-durian.ts';
import { DRAWN_PART_WORDS } from '../../contract/durian-fences.ts';
import { type BundleSize, measureBundle } from './support/bundle-size.ts';

/**
 * THE SIZE HALF of "an assistant message is read as Hypermedia" (r12 H8): what the chat's transcript costs a phone to download,
 * in gzip, before and after Durian. One production Vite build of the transcript entry (with the stylesheet the Conversation
 * surfaces load beside it), built with the shell's own Durian plugin:
 *
 *   FIRST LOAD  the entry and every chunk it imports without a dynamic `import()`, with the stylesheets they name.
 *   LAZY        everything else: the animation's engine and Durian's 3D stage, fetched when a message first needs them.
 *
 * THE BASELINE IS MEASURED, NOT GUESSED. The same entry built the same way on the commit before the Durian work (`6489f24531`,
 * with no Durian plugin) is {@link BASE_FIRST_LOAD_GZ}. The plan estimated "+65 KB first load, +110 KB budget". The first real
 * build of H4 measured +144 KB; the review's breakdown (r12 H8) found what a first load did not need, and it is no longer in it:
 *   - Durian's chart and its engine: a chunk of its own, fetched with the first text that holds a chart;
 *   - the 2D animation's scene compiler and stage (~36 KB): fetched for a message that has an animation;
 *   - the YAML reader (~29 KB): no part we draw reads YAML (`app/hypermedia/durian.ts`).
 * and the stylesheet Durian ships, which the first measurement MISSED (a package marked side-effect-free dropped its bare
 * import), is counted: +13 KB. The budget is the measured first load plus {@link HEADROOM_GZ} for tool noise, so a PR that
 * adds weight must say so here: raise it and say why, or lazy-load it.
 *
 * A BUDGET THAT CANNOT FAIL IS NOT ONE: the last test adds ~200 KB of gzip-incompressible code to the same entry and expects the
 * verdict to be "over". The module-graph tests below are the claim that survives a budget that has room: what must NOT be in a
 * first load is named, and what must be lazy is a chunk of its own.
 *
 * Perf-tier rules (`scripts/ci/perf-tier.sh`): report-only on a pull request, blocking on `main`, one process on its own runner.
 */
const BASE_FIRST_LOAD_GZ = 199_136;
/** The plan's allowance over the base (110 KB, 27 more since the first load was counted again), kept to say how the measurement stands against it. */
const PLAN_ALLOWANCE_GZ = 137_000;
/**
 * The first load as measured at this change, and the room above it for tool noise. r12 H13 (Durian 0.6.2) re-measured it: the same
 * entry on the commit before was 260,499 B (the parser has been in the worker since H11, so the page holds only its renderer), and
 * 0.6.2 added 35.7 KB, ALL of it the Markdown engine the renderer's `markdown.ts` creates at load: markdown-it and the five
 * libraries it imports replace `marked`. The compiler that a first measurement of 0.6.2 showed in it too (+81 KB, through the alignment
 * grid's chip widths) is kept out by `durian-shims/text-width.ts`. Measured again with the parts that come late: 320.9 KB, of which 312.0 KB stood
 * before them (what had grown since the last count), and the rest is the letters between ferrets, the doors to the late chunks and what those chunks share with the page.
 * And again with EVERY part drawn: 325.3 KB, 4.4 KB more, the sheet of the gallery (a picture in a sentence opens in its full-screen view) and the way to a ferret's files.
 * And with every place drawing the same: 326.3 KB, 1.0 KB more, a person's own words and the letters read as a message, and the links a part draws.
 * And with every part of a release drawn: 332.6 KB, for a formula and a small line of numbers in a sentence, and the second try of a slow reading.
 * Durian's own movement of a chart adds nothing to it.
 * And with a code walk drawn: 335.2 KB, most of it the walk, which Durian keeps in one file with the terminal and the editor, so a chunk of its own would save next to
 * nothing. Its colours are the ones the app has already, with no library for them.
 */
const MEASURED_FIRST_LOAD_GZ = 335_200;
const MEASURED_LAZY_GZ = 1_782_700;
const HEADROOM_GZ = 5_000;
const FIRST_LOAD_BUDGET_GZ = MEASURED_FIRST_LOAD_GZ + HEADROOM_GZ;
/**
 * Lazy chunks, a ceiling: each comes with the first text that needs it. A PDF's reader (367 KB and 132 KB), the chart (280 KB: its engine, and the stage Durian
 * moves it with, which an animation shares), the late parts (216 KB, the borders of the world among them), 3D (174 KB, for a globe and an animation opened in 3D),
 * the graph (137 KB), a streamed film (114 KB), what only an animation needs (86 KB), our own chart (76 KB), what lays a diagram out (60 KB and 20 KB), Lottie (47 KB), our own map (44 KB) and smaller ones.
 */
const LAZY_BUDGET_GZ = MEASURED_LAZY_GZ + HEADROOM_GZ;

const kb = (bytes: number): string => `${(bytes / 1000).toFixed(1)} KB`;

/** The verdict, pure: the lines a failing run prints, empty when the build is within budget. */
const overBudget = (size: BundleSize): string[] => [
  ...(size.firstLoadGz > FIRST_LOAD_BUDGET_GZ
    ? [
        `first load ${kb(size.firstLoadGz)} gzip is over the ${kb(FIRST_LOAD_BUDGET_GZ)} budget (measured ${kb(MEASURED_FIRST_LOAD_GZ)} + ${kb(HEADROOM_GZ)}; base ${kb(BASE_FIRST_LOAD_GZ)})`,
      ]
    : []),
  ...(size.lazyGz > LAZY_BUDGET_GZ
    ? [
        `lazy chunks ${kb(size.lazyGz)} gzip are over the ${kb(LAZY_BUDGET_GZ)} budget: ${size.lazy.map(c => `${c.name} ${kb(c.gz)}`).join(', ')}`,
      ]
    : []),
];

/** The Durian source modules by the path under `durian-markdown/src/` (a source path may be a symlinked or hashed install). */
const durianModule = (path: string): string | undefined => /durian-markdown\/(src\/.*)$/u.exec(path)?.[1];

const conversation = resolve(import.meta.dir, '../..');
const entry = resolve(import.meta.dir, 'fixtures/transcript-entry.tsx');
const plugins = [durianBuild.plugin];
const scratch = mkdtempSync(join(tmpdir(), 'fy-size-budget-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** The page starts the Durian worker by its url (`?worker&url`): the shell builds that as a chunk of its own, with these plugins. */
const workerPlugins = [durianBuild.plugin, durianBuild.workerPlugin];
let real: BundleSize;
/** The parser worker's own build (the one the page's worker chunk is): where the parser and our stand-ins live since r12 H11. */
let worker: BundleSize;
beforeAll(async () => {
  real = await measureBundle({ root: conversation, entry, plugins, workerPlugins });
  worker = await measureBundle({
    root: conversation,
    entry: resolve(conversation, 'app/hypermedia/durian-worker.ts'),
    plugins: workerPlugins,
  });
}, 240_000);

describe('the transcript bundle', () => {
  test('first load is within the measured budget, and under the allowance over the base', () => {
    expect(overBudget(real).filter(line => line.startsWith('first load'))).toEqual([]);
    expect(real.firstLoadGz - BASE_FIRST_LOAD_GZ).toBeLessThanOrEqual(PLAN_ALLOWANCE_GZ);
  });

  test('lazy chunks are within their ceiling', () => {
    expect(overBudget(real).filter(line => line.startsWith('lazy'))).toEqual([]);
  });

  test('the chart is read in the worker and drawn from ONE lazy chunk, with its engine: a first load holds none of it, and Chart.js stays in the chunk of our own chart', () => {
    const chart = (paths: readonly string[]): readonly string[] =>
      paths.filter(path =>
        /^src\/(?:core\/(?:chart|chart11|pagecharts)\.ts|engine\/charts\/(?!data-type\.ts$).*|react\/chart\.tsx)$/u.test(
          durianModule(path) ?? '',
        ),
      );
    expect(chart(real.firstModules)).toEqual([]);
    expect(real.firstModules.filter(path => /\/node_modules\/chart\.js\//u.test(path))).toEqual([]);
    expect(real.firstStyles.map(style => style.text).join('')).not.toContain('--chart-ann-line:');
    const drawing = real.lazy.filter(chunk => chart(chunk.modules).some(path => /\/react\/chart\.tsx$/u.test(path)));
    expect(drawing).toHaveLength(1);
    expect(drawing[0]?.modules.some(path => /\/node_modules\/chart\.js\//u.test(path))).toBe(false);
    // The parser reads the numbers and draws nothing.
    expect(chart(worker.firstModules).filter(path => /\/(?:engine|react)\//u.test(path))).toEqual([]);
    expect(chart(worker.firstModules).length).toBeGreaterThan(0);
    // What stands in for the parser's other engines is ours, and it is in the worker, which holds the parser (since r12 H11).
    expect(worker.firstModules.some(path => path.endsWith('hypermedia/durian-shims/held-engines.ts'))).toBe(true);
  });

  test('the parts of folders of their own are read in the worker and drawn from ONE lazy chunk, with their sheet: a first load holds only the small view of a formula', () => {
    const partsOf = (paths: readonly string[], file: string): readonly string[] =>
      paths.flatMap(
        path =>
          new RegExp(`^src/parts/(?!references|kit)([\\w-]+)/${file}$`, 'u').exec(durianModule(path) ?? '')?.[1] ?? [],
      );
    // A formula in a sentence is drawn by the page itself, with the small view of the part. What sets one is in the worker.
    expect(partsOf(real.firstModules, '(?:part|view)\\.tsx?')).toEqual(['math']);
    expect(real.firstModules.filter(path => /\/node_modules\/katex\//u.test(path))).toEqual([]);
    expect([...partsOf(worker.firstModules, 'part\\.ts')].sort()).toEqual([...DRAWN_PART_WORDS].sort());
    const drawing = real.lazy.filter(chunk => partsOf(chunk.modules, 'view\\.tsx').length > 0);
    expect(drawing.map(chunk => [...partsOf(chunk.modules, 'view\\.tsx')].sort())).toEqual([
      [...DRAWN_PART_WORDS].filter(word => word !== 'math').sort(),
    ]);
    expect(real.firstStyles.map(style => style.text).join('')).not.toMatch(/--(?:compare|timeline|stats)-/u);
  });

  test('the engine of an animation is in ONE lazy chunk and three.js in chunks of its own: neither is in a first load, nor in the parser worker', () => {
    // The page's alignment grid imported the scene compiler for one function through Durian's chip widths until `text-width.ts` stood in
    // (r12 H13: +81 KB gzip).
    const heavy =
      /^src\/(core\/(scene|scenes|story|camera|route|depth|data|still9|readable|edge10|stage(?!-budget|-core\.)[\w-]*)|ui\/(anim|anim3d|cam3d|geo3d|stage[\w-]*)|engine\/(?!charts\/|render\/font\.ts$).*)[./]/u;
    const engine = (paths: readonly string[]): readonly string[] =>
      paths.map(durianModule).filter((name): name is string => name !== undefined && heavy.test(name));
    const three = (paths: readonly string[]): boolean => paths.some(path => /\/node_modules\/three\//u.test(path));
    for (const paths of [real.firstModules, worker.firstModules, ...worker.lazy.map(chunk => chunk.modules)]) {
      expect(engine(paths)).toEqual([]);
      expect(three(paths)).toBe(false);
    }
    const compiler = real.lazy.filter(chunk => engine(chunk.modules).includes('src/engine/pipeline.ts'));
    expect(compiler).toHaveLength(1);
    expect(three(compiler[0]?.modules ?? [])).toBe(false);
    // An animation opened in 3D and a map drawn as a globe share it: its core, and the helpers of it they use. No drawing brings it before that.
    const solid = real.lazy.filter(chunk => three(chunk.modules));
    expect(solid).toHaveLength(2);
    expect(solid.flatMap(chunk => chunk.modules).filter(path => /\/hypermedia\/late-/u.test(path))).toEqual([]);
    // Of the two engines that drew an animation before, the first draws the state, class and ER diagrams, from one chunk of its own: an animation does
    // not bring it.
    const drawing = real.lazy.filter(chunk => engine(chunk.modules).includes('src/ui/anim.tsx'));
    expect(drawing).toHaveLength(1);
    expect(drawing[0]).not.toBe(compiler[0]);
    // The alignment grid is the page's, so the text-width stand-in is in the page's first load.
    expect(real.firstModules.some(path => path.endsWith('hypermedia/durian-shims/text-width.ts'))).toBe(true);
  });

  test('the page measures no room around a message (it styled every message twice at 1280 px)', () => {
    expect(real.firstModules.some(path => durianModule(path) === 'src/ui/frame-box.ts')).toBe(false);
    expect(real.firstModules.some(path => path.endsWith('hypermedia/durian-shims/frame-box.ts'))).toBe(true);
  });

  test('no YAML reader is in the first load: no part a message draws reads YAML', () => {
    expect(real.firstModules.filter(path => /\/node_modules\/yaml\//u.test(path))).toEqual([]);
  });

  test('the shell barrel drags nothing the transcript does not use: no theme palette, no session client, no passkey code', () => {
    // `@ferretry/app` is one barrel for the whole shell. Its package declares `sideEffects` (css and the zod-jitless root import
    // only), so a transcript that imports three names from it takes those three and what they use. Without that declaration the
    // bundler had to keep every module of the barrel that builds a schema or a store at load: all 14 palettes (+11 KB gzip with
    // the G2 palette packs), the sealed session client and the passkey ceremony, ~27 KB gzip in a first load that draws none of them.
    const shell = real.firstModules.filter(path =>
      /\/packages\/app\/src\/(theme\/packs\/palette\/|session\/session-client\.ts|passkey\/)/u.test(path),
    );
    expect(shell).toEqual([]);
  });

  test('NOTHING that only a plugin-changed text, a file, the parser worker or a tapped picture needs is in the first load of the transcript: it comes with its own chunk', () => {
    // A plugin redraws a message only when a plugin of this machine asked for it (`useHasProcessors`, the small question that stays):
    // the drawing, the asking and the reading of an answer are `plugin-run.tsx` and what it imports. A link that names another file
    // is read only for a FILE's text (`use-file-links.ts`), the picture viewer opens by a tap (`image-viewer-piece.ts`, fetched when a picture is on screen), and an interactive part's
    // sections are read in the worker, its frame comes with the first one on screen. None of these costs belongs in the transcript's first load.
    const only = real.firstModules.filter(path =>
      /\/(packages\/plugins\/conversation\/app\/setting-cards\/setting-card\.tsx|packages\/app\/src\/(hooks\/(processed-text|post-process)\.tsx?|ui\/image-viewer(-model)?\.tsx?)|packages\/plugins\/conversation\/app\/hypermedia\/(plugin-run\.tsx|file-link\.ts|interactive-parse\.ts|late-interactive\.tsx)|packages\/plugins\/conversation\/(app\/running\/[^/]+|contract\/interactive)\.tsx?|packages\/app\/src\/hooks\/bus\.ts|packages\/core\/ferrets\/contract\/file-reference\.ts)$/u.test(
        path,
      ),
    );
    expect(only).toEqual([]);
    // They are still built: each is in a chunk of its own, not dropped.
    const lazyModules = real.lazy.flatMap(chunk => chunk.modules);
    expect(lazyModules.some(path => path.endsWith('hypermedia/plugin-run.tsx'))).toBe(true);
    expect(lazyModules.some(path => path.endsWith('hypermedia/file-link.ts'))).toBe(true);
    expect(lazyModules.some(path => path.endsWith('ui/image-viewer.tsx'))).toBe(true);
    // The setting card (and what only it reads: the app's setting bindings) comes by import() when a row asked for a setting.
    expect(lazyModules.some(path => path.endsWith('setting-cards/setting-card.tsx'))).toBe(true);
  });

  test('the languages a chat rarely shows are not in the first load: they come together with the first code block of one', () => {
    const rare = /\/highlight\.js\/(es|lib)\/languages\/(csharp|kotlin|lua|perl|php|r|ruby|scala|scss|swift)\.js$/u;
    expect(real.firstModules.filter(path => rare.test(path))).toEqual([]);
    const late = real.lazy.find(chunk => chunk.modules.some(path => path.endsWith('prose/highlight-late.ts')));
    expect(late?.modules.filter(path => rare.test(path))).toHaveLength(10);
  });

  test('Durian’s stylesheet IS in the first load: the plugin keeps the bare import of a side-effect-free package', () => {
    // Durian's own selectors, not ours: the part chrome and the card of a word; and none of the sheets that are left out.
    const css = real.firstStyles.map(style => style.text).join('\n');
    expect(css).toContain('.dh-doc');
    expect(css).toContain('.term-chrome');
    expect(css).toContain('.glossary-term');
    expect(css).not.toContain('.gantt');
  });

  test('a fake +200 KB import fails the budget', async () => {
    // Random bytes do not compress, so ~200 KB of them is ~200 KB of gzip. Written beside nothing the repo owns.
    writeFileSync(
      join(scratch, 'ballast.js'),
      `export default ${JSON.stringify(randomBytes(200_000).toString('base64'))};`,
    );
    const fake = join(scratch, 'fake-entry.ts');
    writeFileSync(
      fake,
      `import ballast from './ballast.js';\nimport { Transcript } from ${JSON.stringify(entry)};\nObject.assign(globalThis, { ballast, Transcript });\n`,
    );
    const fat = await measureBundle({ root: conversation, entry: fake, plugins, workerPlugins });
    expect(fat.firstLoadGz - real.firstLoadGz).toBeGreaterThan(150_000);
    const verdict = overBudget(fat);
    expect(verdict.length).toBe(1);
    expect(verdict[0]).toContain('first load');
  }, 240_000);
});
