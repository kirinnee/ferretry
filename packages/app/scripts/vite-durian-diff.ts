import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * WHAT THE APP SHELL'S VITE CONFIG ADDS FOR DURIAN'S DIFF (`durian-markdown/diff`, `/diff/view`) — the view that draws what changed
 * between two Markdown / Durian Markdown texts. It is the SAME package as the chat's (`plugins/conversation/app/vite-durian.ts`, which owns
 * the pin, the version guard and the way the package arrives as source: a git dependency, installed with `--ignore-scripts`, so no `dist/`);
 * this file adds only what the viewer needs on top of that:
 *
 * ONE PACKAGE, TWO SHEETS. The package scopes every rule under `.dh-doc`. The viewer's sheet is made from the package's WHOLE stylesheet (its own
 * `scripts/build-css.ts`, in a `bun` child that sees `PATH` and nothing else) under `.fy-dh12 .dh-doc` instead, because the viewer draws inside a
 * box of that class: it never reaches a chat message, and the chat's sheet (which keeps only the sheets of what a message draws) needs nothing the
 * viewer adds. It is the virtual module `durian-markdown/diff-styles.css`, loaded with the viewer's own chunk (`hypermedia/md-diff.tsx`), never
 * on a first load.
 *
 * THE VIEW'S OWN FILE, NO PARTS. The package's `diff/view` entry also exports the HTML-string route (`react-dom/server`) and the script-free
 * hydrate; we draw a React tree and use neither, so the view is taken from its own file. That file takes its parts from `react/index`
 * (`ALL_PARTS`: terminal, charts, 3D, maps, video...); the diff draws none (a part shows its plain words, the package's own way for a part with
 * no component), so `ALL_PARTS` is replaced by an empty set (`durian-diff-shims/no-parts.ts`) and none of those modules is in the chunk.
 *
 * REGISTERED BEFORE THE CHAT'S PLUGIN. Both resolve a `durian-markdown/…` import, and this one must answer for `diff/view` first. Every other
 * import (the parser, `diff`, the strict entry) is the chat plugin's, with its stand-ins.
 */

const PACKAGE = 'durian-markdown';
const STYLES = `${PACKAGE}/diff-styles.css`;
const STYLES_ID = `\0${STYLES}`;
/** The class of the box the viewer draws inside: every rule of the sheet is prefixed with it. */
const DIFF_SCOPE = 'fy-dh12';
const NO_PARTS = fileURLToPath(new URL('./durian-diff-shims/no-parts.ts', import.meta.url));

let installedRoot: string | undefined;
/** The installed package's folder (symlinks resolved, as Vite sees importers). */
function packageRoot(): string {
  if (installedRoot !== undefined) return installedRoot;
  const owner = fileURLToPath(new URL('../../plugins/conversation/package.json', import.meta.url));
  installedRoot = dirname(createRequire(owner).resolve(`${PACKAGE}/package.json`));
  return installedRoot;
}

/**
 * The sheet's own `.dh-doc` rules, under the viewer's box: a rule that named `.dh-doc` now names `.fy-dh12 .dh-doc`. And its animations under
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
  return renamed.replace(/\.dh-doc(?![\w-])/gu, `.${DIFF_SCOPE} .dh-doc`);
};

/** The import of the view's parts: the one line that is replaced. */
function redirectedDiffImport(source: string, importer: string | undefined, root: string): string | null {
  if (importer === join(root, 'src/diff/view.tsx') && source === '../react/index') return NO_PARTS;
  return null;
}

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
const buildStyles = (root: string): string => {
  styles ??= scopedStyles(runStyleBuild(root));
  return styles;
};

const plugin = {
  name: 'fy-durian-diff',
  enforce: 'pre' as const,
  resolveId(source: string, importer?: string): string | null {
    if (source === STYLES) return STYLES_ID;
    const root = packageRoot();
    // The view's own file, not its index (see the header).
    if (source === `${PACKAGE}/diff/view`) return join(root, 'src/diff/view.tsx');
    return redirectedDiffImport(source, importer, root);
  },
  load(id: string): string | null {
    return id === STYLES_ID ? buildStyles(packageRoot()) : null;
  },
};

/** What the shell's `vite.config.ts` registers (before the chat's plugin). */
export const durianDiffBuild = { plugin } as const;
