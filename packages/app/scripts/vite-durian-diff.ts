import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { BunPlugin } from 'bun';

/**
 * WHAT THE APP SHELL'S VITE CONFIG ADDS FOR DURIAN'S DIFF (`durian-markdown/diff`, `/diff/view`) — the view that draws what changed
 * between two Markdown / Durian Markdown texts. It is the SAME installed package as the chat's (`plugins/conversation/app/vite-durian.ts`,
 * which owns the pin, the version guard and the way the package arrives as source: a git dependency, installed with `--ignore-scripts`, so no
 * `dist/`).
 *
 * THE VIEWER IS THE PACKAGE AS IT IS. The chat's build of the package is cut down to what a message draws: stand-ins for the drawing engines, a
 * short list of parts. The viewer draws every part there is, so it has a copy of the package's modules of its OWN, with nothing taken out: what
 * the files of the viewer (`hypermedia/md-diff*.ts`) import from the package, and all that those modules import from each other, are the same
 * source files under an id that ends in {@link COPY}. The chat's modules never meet them, so neither build changes the other's, and all of
 * the copy is in the viewer's own chunk (and the package's own lazy ones: the 3D engine, the graph engine), never in a first load.
 *
 * THE ONE THING LEFT OUT is what could never run: the libraries that play a file at an address (`durian-diff-shims/no-media.ts`).
 *
 * ONE PACKAGE, TWO SHEETS. The package scopes every rule under `.dh-doc`. The viewer's sheet is the package's WHOLE stylesheet (its own
 * `scripts/build-css.ts`, in a `bun` child that sees `PATH` and nothing else) under `.fy-dh12 .dh-doc` instead, because the viewer draws inside a
 * box of that class: it never reaches a chat message. It is the virtual module `durian-markdown/diff-styles.css`, loaded with the viewer's chunk.
 *
 * REGISTERED BEFORE THE CHAT'S PLUGIN. Both resolve a `durian-markdown/…` import, and this one must answer for the viewer's files first.
 */

const PACKAGE = 'durian-markdown';
const STYLES = `${PACKAGE}/diff-styles.css`;
const STYLES_ID = `\0${STYLES}`;
/** The class of the box the viewer draws inside: every rule of the sheet is prefixed with it. */
const DIFF_SCOPE = 'fy-dh12';
/** What the id of a module of the viewer's own copy ends in. */
const COPY = '?fy-diff';
/** The files that import the package for the viewer. */
const VIEWER_FILE = /[\\/]hypermedia[\\/]md-diff[\w-]*\.tsx?$/u;
const NO_MEDIA = fileURLToPath(new URL('./durian-diff-shims/no-media.ts', import.meta.url));
const MEDIA_LIBRARY = /^(?:pdfjs-dist|hls\.js|lottie-web)(?:\/|$)/u;

interface Installed {
  readonly root: string;
  readonly exports: Readonly<Record<string, string | { readonly bun?: string }>>;
}
let installed: Installed | undefined;
/** The installed package's folder (symlinks resolved, as Vite sees importers) and its exports map. */
function installedPackage(): Installed {
  if (installed !== undefined) return installed;
  const owner = fileURLToPath(new URL('../../plugins/conversation/package.json', import.meta.url));
  const manifest = createRequire(owner).resolve(`${PACKAGE}/package.json`);
  const { exports } = JSON.parse(readFileSync(manifest, 'utf8')) as Pick<Installed, 'exports'>;
  installed = { root: dirname(manifest), exports };
  return installed;
}

const isFile = (path: string): boolean => statSync(path, { throwIfNoEntry: false })?.isFile() === true;

/**
 * The file one import of the viewer's copy is read from: `file` is one more module of the copy, `outside` a stand-in of ours that is not.
 * `null` for every import that is not the copy's to answer (a library, or another file's). `importer` is a plain path; `copied` says that it is
 * a module of the copy itself.
 */
export function diffModule(
  source: string,
  importer: string,
  copied: boolean,
): { readonly file: string } | { readonly outside: string } | null {
  if (copied && MEDIA_LIBRARY.test(source)) return { outside: NO_MEDIA };
  if (copied && source.startsWith('.')) {
    const wanted = join(dirname(importer), source);
    const file = ['', '.ts', '.tsx', '.js', '/index.ts', '/index.tsx'].map(end => `${wanted}${end}`).find(isFile);
    if (file === undefined) throw new Error(`Durian's ${importer} imports ${source}, which is no file of the package`);
    return { file };
  }
  if (!VIEWER_FILE.test(importer) || (source !== PACKAGE && !source.startsWith(`${PACKAGE}/`))) return null;
  const { root, exports } = installedPackage();
  // The view's own file, not its entry: that one also exports the way to an HTML string (`react-dom/server`), and we draw a React tree.
  if (source === `${PACKAGE}/diff/view`) return { file: join(root, 'src/diff/view.tsx') };
  const entry = exports[source === PACKAGE ? '.' : `.${source.slice(PACKAGE.length)}`];
  return typeof entry !== 'object' || entry.bun === undefined ? null : { file: join(root, entry.bun) };
}

/** The file behind an id of the copy (any other id is itself). */
const unmarked = (id: string): string => (id.endsWith(COPY) ? id.slice(0, -COPY.length) : id);

/** How a module of the copy is read, by its name. */
const kindOf = (file: string): 'ts' | 'tsx' | 'js' =>
  file.endsWith('.tsx') ? 'tsx' : file.endsWith('.ts') ? 'ts' : 'js';

/**
 * The sheet's own `.dh-doc` rules, under the viewer's box: a rule that named `.dh-doc` now names `.fy-dh12 .dh-doc`. LIGHT OR DARK is said by the
 * box too (`data-theme`), where the package reads it from the page's root: this app's root says it in another word. And its animations are under
 * names of their own: `@keyframes` names are the whole page's, and six of them (`blink`, `cw-in`, `dh-spin`, `fade-in`, `fx-in`, `type`) are the
 * chat's sheet's too, so the later sheet would silently redraw the other's animation.
 */
export const scopedStyles = (css: string): string => {
  const names = [...new Set([...css.matchAll(/@keyframes\s+([\w-]+)/gu)].map(hit => hit[1] ?? ''))].filter(Boolean);
  const renamed = names.reduce(
    (text, name) =>
      text
        .replace(new RegExp(`@keyframes\\s+${name}(?![\\w-])`, 'gu'), `@keyframes fy12-${name}`)
        .replace(
          /(animation(?:-name)?\s*:)([^;}]*)/gu,
          (_all, head: string, value: string) =>
            `${head}${value.replace(new RegExp(`(?<![\\w-])${name}(?![\\w-])`, 'gu'), `fy12-${name}`)}`,
        ),
    css,
  );
  return renamed
    .replace(/\.dh-doc(?![\w-])/gu, `.${DIFF_SCOPE} .dh-doc`)
    .replace(
      new RegExp(`:root(\\[data-theme="\\w+"\\]|:not\\(\\[data-theme="\\w+"\\]\\)) \\.${DIFF_SCOPE}(?![\\w-])`, 'gu'),
      `.${DIFF_SCOPE}$1`,
    );
};

/** What the stylesheet child may see of the build's environment: `PATH` and nothing else. */
const diffStyleEnvironment = (env: NodeJS.ProcessEnv): Record<string, string> =>
  env.PATH === undefined ? {} : { PATH: env.PATH };

function runStyleBuild(root: string, env: NodeJS.ProcessEnv = process.env): string {
  const script = `import { buildCss } from ${JSON.stringify(join(root, 'scripts/build-css.ts'))}; process.stdout.write(buildCss());`;
  return execFileSync('bun', ['--eval', script], {
    encoding: 'utf8',
    env: diffStyleEnvironment(env),
    maxBuffer: 16 * 1024 * 1024,
  });
}

let styles: string | undefined;
const buildStyles = (): string => {
  styles ??= scopedStyles(runStyleBuild(installedPackage().root));
  return styles;
};

interface ResolveContext {
  resolve(source: string, importer?: string, options?: { skipSelf?: boolean }): Promise<{ id: string } | null>;
}

const plugin = {
  name: 'fy-durian-diff',
  enforce: 'pre' as const,
  async resolveId(
    this: ResolveContext,
    source: string,
    importer?: string,
  ): Promise<string | { id: string; moduleSideEffects?: boolean } | null> {
    if (source === STYLES) return STYLES_ID;
    if (importer === undefined) return null;
    const copied = importer.endsWith(COPY);
    const from = unmarked(importer);
    const found = diffModule(source, from, copied);
    if (found === null) return copied ? await this.resolve(source, from, { skipSelf: true }) : null;
    // The package says which of its files have effects by their names, which the copy's ids no longer are: none is dropped.
    return 'file' in found ? { id: `${found.file}${COPY}`, moduleSideEffects: true } : found.outside;
  },
  load(id: string): string | { code: string; moduleType: 'ts' | 'tsx' | 'js' } | null {
    if (id === STYLES_ID) return buildStyles();
    if (!id.endsWith(COPY)) return null;
    const file = unmarked(id);
    return { code: readFileSync(file, 'utf8'), moduleType: kindOf(file) };
  },
};

/**
 * The same copy for Bun's bundler: a browser scene of a test draws a change with what the app ships. The stylesheet is empty there (the scene's
 * test lays the real one, {@link scopedStyles}, under the page). A module of the copy is known by its path alone: Bun does not hand a plugin's
 * namespace back with an importer.
 */
const bun: BunPlugin = {
  name: 'fy-durian-diff-source',
  setup(build) {
    build.onResolve({ filter: /.*/u }, ({ path, importer }) => {
      if (path === STYLES) return { path: STYLES, namespace: 'fy-durian-diff-styles' };
      const copied = importer.endsWith(COPY);
      const from = unmarked(importer);
      const found = diffModule(path, from, copied);
      if (found === null) return copied ? { path: Bun.resolveSync(path, dirname(from)) } : undefined;
      return 'file' in found ? { path: `${found.file}${COPY}` } : { path: found.outside };
    });
    build.onLoad({ filter: /\?fy-diff$/u }, ({ path }) => {
      const file = unmarked(path);
      return { contents: readFileSync(file, 'utf8'), loader: kindOf(file) };
    });
    build.onLoad({ filter: /.*/u, namespace: 'fy-durian-diff-styles' }, () => ({ contents: '', loader: 'js' }));
  },
};

/** What the shell's `vite.config.ts` registers (before the chat's plugin), and what a test's scene build does. */
export const durianDiffBuild = { plugin, bun } as const;
