import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * WHAT THE APP SHELL'S VITE CONFIG NEEDS TO BUILD `durian-diff` — Durian's DIFF (`/diff`, `/diff/view`), the one that draws
 * what changed between two Markdown / Durian Markdown texts. It is the SAME public repository as `durian-hypermedia`, at the
 * version that has the diff (v0.12.0), under a SECOND NAME, so the chat's renderer stays at its own pin (`vite-durian.ts`:
 * "wait for a faster one") and only the diff comes from the newer one. Everything `vite-durian.ts` says about how the package
 * arrives holds here: a git dependency pinned to a commit, installed with `--ignore-scripts` (`nix/ferretry.nix`), so there is
 * no `dist/`; every `durian-diff` import is resolved to the file its `exports` map names under the `bun` condition, and the
 * stylesheet is made by the package's own `scripts/build-css.ts` in a `bun` child that sees `PATH` and nothing else.
 *
 * TWO STYLESHEETS, ONE PAGE. Both packages scope every rule under `.dh-doc`. This one is made under `.fy-dh12 .dh-doc`
 * instead (the viewer draws inside a box of that class), so its rules never reach a chat message and the chat's never
 * need to be undone here. It is loaded with the viewer's own chunk (`hypermedia/md-diff.tsx`), never on a first load.
 *
 * NO PARTS. The package's view takes its parts from `react/index` (`ALL_PARTS`: terminal, charts, 3D, maps, video...). The
 * diff draws none: a part shows its plain words (the package's own way for a part with no component), so `ALL_PARTS` is
 * replaced by an empty set (`durian-diff-shims/no-parts.ts`) and none of those modules is in the chunk.
 *
 * THE PIN IS A DECISION, NOT A RANGE: `DURIAN_DIFF_PIN` is the record; the build refuses an installed version that is not
 * the pinned tag's. The checklist of `vite-durian.ts` applies to a move (read the CHANGELOG, READ `scripts/build-css.ts`:
 * it runs as code in a child process on every build).
 */

/** The reviewed release: tag `v0.12.0`, the tag object and the commit it points at. */
const DURIAN_DIFF_PIN = {
  tag: 'v0.12.0',
  tagObject: 'cde51832a6dd99555a3b970444f1bff1f8266dda',
  commit: '56613efea79a7ab231654dfc2b1debee4b513e94',
} as const;

const PACKAGE = 'durian-diff';
const STYLES = `${PACKAGE}/styles.css`;
const STYLES_ID = `\0${STYLES}`;
/** The class of the box the viewer draws inside: every rule of the sheet is prefixed with it. */
const DIFF_SCOPE = 'fy-dh12';
const NO_PARTS = fileURLToPath(new URL('./durian-diff-shims/no-parts.ts', import.meta.url));

interface Installed {
  readonly root: string;
  readonly exports: Record<string, string | { bun?: string }>;
  readonly version: string;
}

let installed: Installed | undefined;
function installedPackage(): Installed {
  if (installed !== undefined) return installed;
  const owner = fileURLToPath(new URL('../../plugins/conversation/package.json', import.meta.url));
  const root = dirname(createRequire(owner).resolve(`${PACKAGE}/package.json`));
  const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as Pick<
    Installed,
    'exports' | 'version'
  >;
  installed = { root, exports: manifest.exports, version: manifest.version };
  return installed;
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
  buildStart(): void {
    const { version } = installedPackage();
    const wanted = DURIAN_DIFF_PIN.tag.slice(1);
    if (version !== wanted)
      throw new Error(
        `durian-diff ${version} is installed but ${DURIAN_DIFF_PIN.tag} (commit ${DURIAN_DIFF_PIN.commit}) is pinned: ` +
          'move the pin only by a PR that reads its CHANGELOG and its scripts/build-css.ts.',
      );
  },
  resolveId(source: string, importer?: string): string | null {
    if (source === STYLES) return STYLES_ID;
    const { root, exports } = installedPackage();
    // The view's own file, not its index: the index also exports the HTML-string route (`renderDiffHtml`, which brings `react-dom/server`) and the
    // script-free hydrate; we draw a React tree and never use either, so neither is bundled.
    if (source === `${PACKAGE}/diff/view`) return join(root, 'src/diff/view.tsx');
    const redirected = redirectedDiffImport(source, importer, root);
    if (redirected !== null) return redirected;
    if (source.startsWith(`${PACKAGE}/`)) {
      const entry = exports[`.${source.slice(PACKAGE.length)}`];
      if (typeof entry !== 'object' || entry.bun === undefined) return null;
      return join(root, entry.bun);
    }
    return null;
  },
  load(id: string): string | null {
    return id === STYLES_ID ? buildStyles(installedPackage().root) : null;
  },
};

/** What the shell's `vite.config.ts` registers, and the pin record the build test reads. */
export const durianDiffBuild = { plugin, pin: DURIAN_DIFF_PIN } as const;
