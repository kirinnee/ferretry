/**
 * Compiles ONE standalone executable — the single place every release channel (compile.sh for the
 * archives, cask and packages; nix/ferretry.nix for the flake) turns a package's bin entry into a
 * binary, so the browser worker's build-time fixes cannot be applied in one channel and missed in
 * another.
 *
 *   bun scripts/release/compile-executable.ts --entry <file> --outfile <file> [--target <bun-target>]
 *                                             [--define KEY=VALUE ...]
 *
 * TWO REWRITES OF PLAYWRIGHT'S BUNDLE make the compiled browser worker work at all (and of patchright-core's, its stealth
 * fork of the same release, which carries the same two anchors):
 *
 * 1. Its CDP WebSocket. Playwright's bundled copy of the `ws` client upgrades the connection through
 *    `node:http`, and under Bun 1.3 that upgrade never completes: the 101 reply arrives as an ordinary
 *    response and the handshake times out after ten seconds, so a compiled worker never attaches to
 *    the browser the daemon launched (measured against Chrome 154; Playwright logs `<ws unexpected
 *    response> … 101 WebSocket Protocol Handshake`). Bun's own `ws` module — which Bun substitutes for
 *    the npm package — speaks the same API over Bun's native WebSocket and completes the handshake.
 * 2. Its own `package.json` and `browsers.json`. Playwright reads them with a COMPUTED path
 *    (`join(packageRoot, "package.json")`), which the bundler cannot see, so the build bakes in the
 *    absolute path of the build machine's `node_modules`. The binary then works only where it was
 *    built — measured: a Nix-built worker fails at startup with
 *    `Cannot find module '/build/source/node_modules/…'`. The literal `require("../package.json")`
 *    (relative to `lib/`, where the bundle lives) is resolved by the bundler and embedded.
 *
 * Each rewrite is pinned to the text Playwright declares it with, and the build FAILS when a required
 * anchor is missing: a Playwright upgrade that moves one must be noticed here, not shipped as a worker
 * that silently fails on every machine but the one that built it.
 *
 * AND ONE NATIVE ADDON IS EMBEDDED PER TARGET: the WebRTC engine (`node-datachannel`, see
 * docs/relay-protocol.md §16). Its loader picks `@node-datachannel/<platform>` with a COMPUTED
 * `require`, which the bundler cannot follow, so a compiled `fyd` would look for a package that is
 * not beside it and report the engine unavailable on every machine. The loader module is replaced by
 * one that imports the TARGET's prebuilt `.node` as an embedded file and loads it from there — the
 * target's, not the build machine's, because a release cross-compiles three platforms on one Linux
 * runner. A cross-compile therefore needs every target's prebuild installed (`compile.sh` installs
 * them), and a build for a target with no mapping, or with its prebuild missing, FAILS rather than
 * shipping a daemon whose peer-to-peer carrier can never start.
 *
 * AND SO IS TINYASR'S LIBRARY, our own build of the light speech engine (`tiny-library.ts`).
 *
 * AND EVERY WORKER THREAD'S PROGRAM IS EMBEDDED BESIDE THE ENTRY. A `bin/<name>.worker.ts` next to the
 * entry is compiled in as an extra entrypoint, so the binary holds it as `<root>/<name>.worker.js` —
 * the path `packages/daemon/src/adapters/runtime/bundled-worker.ts` resolves it by. Without this, a
 * `new Worker` in a compiled binary names a file the binary does not have and never starts: the PDF
 * unlock shipped that way. `fyd --check` starts each worker, and the release smoke asserts it.
 *
 * AND SO IS EVERY PLUGIN'S. A plugin's worker lives in its own package and is named by URL from its daemon half, so it
 * is not beside any entry. An entry whose package holds the generated plugin registry (the daemon host) embeds every
 * worker that registry declares (`scripts/release/plugin-workers.ts`), flat beside the entry as `<root>/<file stem>.js`;
 * the kernel's `bunWorkers` resolves a plugin's URL to that file when compiled. A declared worker with no program on
 * disk, or two with one name, FAILS this compile rather than the release smoke.
 *
 * AND NO BINARY LOADS THE DIRECTORY IT IS RUN FROM: `autoloadBunfig` and `autoloadDotenv` are off, so a cwd
 * `bunfig.toml` `preload` never runs inside `fy`/`fyd` and a cwd `.env` never changes their environment
 * (pinned by `packages/cli/tests/integration/compile-autoload.test.ts`).
 */
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { basename, dirname, join, normalize, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { BunPlugin } from 'bun';
import { installedPrebuild, nodeDataChannelPrebuild } from './node-datachannel-prebuild.ts';
import { durianBun } from '../../packages/plugins/conversation/app/vite-durian.ts';
import { tinyLibraryFor, tinyLibraryModule } from './tiny-library.ts';
import { pluginRegistryFor, pluginWorkers, type WorkerHalf } from './plugin-workers.ts';

interface Rewrite {
  readonly file: RegExp;
  readonly from: RegExp;
  readonly to: string;
}

const PLAYWRIGHT_LIB = /(?:playwright|patchright)-core[\\/]lib[\\/][^\\/]+\.js$/;
const REWRITES: readonly Rewrite[] = [
  {
    file: /(?:playwright|patchright)-core[\\/]lib[\\/]utilsBundle\.js$/,
    from: /var ws = wrapper_default;/g,
    to: 'var ws = require("ws");',
  },
  {
    file: /(?:playwright|patchright)-core[\\/]lib[\\/]coreBundle\.js$/,
    from: /require\(import_path\d*\.default\.join\(packageRoot, "(package|browsers)\.json"\)\)/g,
    to: 'require("../$1.json")',
  },
];

/** Playwright's optional BiDi and Electron back ends: never used to drive Chrome over CDP, and absent
 * from the install, so they stay unresolved requires that are only reached if someone asks for them. */
const UNUSED_OPTIONAL_MODULES = ['chromium-bidi/*', 'electron'];

const playwrightPortable: BunPlugin = {
  name: 'playwright-portable',
  setup(build) {
    build.onLoad({ filter: PLAYWRIGHT_LIB }, async args => {
      let source = await Bun.file(args.path).text();
      for (const rewrite of REWRITES.filter(each => each.file.test(args.path))) {
        const rewritten = source.replace(rewrite.from, rewrite.to);
        if (rewritten === source) {
          throw new Error(
            `${args.path} no longer contains ${rewrite.from}; re-measure the compiled browser worker and update scripts/release/compile-executable.ts`,
          );
        }
        source = rewritten;
      }
      return { contents: source, loader: 'js' };
    });
  },
};

const NODE_DATACHANNEL_LOADER = /node-datachannel[\\/]dist[\\/]esm[\\/]lib[\\/]node-datachannel\.mjs$/;
/** The anchor the replaced loader is pinned to: an upgrade that stops computing its path is noticed here. */
const NODE_DATACHANNEL_ANCHOR = 'function loadBinding()';

const nodeDataChannelEmbedded = (target: string | undefined): BunPlugin => ({
  name: 'node-datachannel-embedded',
  setup(build) {
    build.onLoad({ filter: NODE_DATACHANNEL_LOADER }, async args => {
      const source = await Bun.file(args.path).text();
      if (!source.includes(NODE_DATACHANNEL_ANCHOR)) {
        throw new Error(
          `${args.path} no longer contains ${NODE_DATACHANNEL_ANCHOR}; re-measure the compiled WebRTC engine and update scripts/release/compile-executable.ts`,
        );
      }
      const specifier = nodeDataChannelPrebuild(target, `bun-${process.platform}-${process.arch}`);
      const addon = installedPrebuild(specifier, args.path, name => createRequire(args.path).resolve(name));
      return {
        contents: [
          `import addon from ${JSON.stringify(addon)} with { type: 'file' };`,
          `import { createRequire } from 'node:module';`,
          `const nodeDataChannel = createRequire(import.meta.url)(addon);`,
          `export { nodeDataChannel as default };`,
        ].join('\n'),
        loader: 'js',
      };
    });
  },
});

const TINY_LIBRARY_PATH = /voice[\\/]daemon[\\/]adapters[\\/]tiny-library-path\.ts$/;

/** TinyASR's library, our own build, embedded per target like the addon above: `tiny-library.ts` says which and refuses a wrong one. */
const tinyLibraryEmbedded = (target: string | undefined): BunPlugin => ({
  name: 'tiny-library-embedded',
  setup(build) {
    build.onLoad({ filter: TINY_LIBRARY_PATH }, () => ({
      contents: tinyLibraryModule(tinyLibraryFor(target, `bun-${process.platform}-${process.arch}`)),
      loader: 'js',
    }));
  },
});

interface Options {
  readonly entry: string;
  readonly outfile: string;
  readonly target?: string;
  readonly define: Record<string, string>;
}

function parse(argv: readonly string[]): Options {
  let entry: string | undefined;
  let outfile: string | undefined;
  let target: string | undefined;
  const define: Record<string, string> = {};
  for (let index = 0; index < argv.length; index += 2) {
    const flag = argv[index];
    const value = argv[index + 1];
    if (value === undefined) throw new Error(`${flag} needs a value`);
    if (flag === '--entry') entry = value;
    else if (flag === '--outfile') outfile = value;
    else if (flag === '--target') target = value;
    else if (flag === '--define') {
      const split = value.indexOf('=');
      if (split <= 0) throw new Error(`--define expects KEY=VALUE, got ${value}`);
      define[value.slice(0, split)] = value.slice(split + 1);
    } else throw new Error(`unknown flag ${flag}`);
  }
  if (entry === undefined || outfile === undefined) throw new Error('--entry and --outfile are required');
  return { entry, outfile, ...(target === undefined ? {} : { target }), define };
}

const options = parse(Bun.argv.slice(2));
// The build's stamp, from the one script every channel asks (`scripts/ci/build-time.sh`): this is the single compile point,
// so no caller passes it. The script FAILS with no `FY_BUILD_TIME` and no git, and so does this compile.
// Through `bash`, never the shebang: the nix sandbox has no `/usr/bin/env`.
const stamp = Bun.spawnSync(['bash', join(import.meta.dir, '../ci/build-time.sh'), '--defines']);
if (stamp.exitCode !== 0) {
  console.error(stamp.stderr.toString().trim());
  process.exit(1);
}
for (const line of stamp.stdout.toString().split('\n')) {
  const split = line.indexOf('=');
  if (split > 0) options.define[line.slice(0, split)] = line.slice(split + 1);
}
// A build of the rolling preview says so (`PREVIEW_BUILD`): only that one is offered the next preview. Any other tag, or none, is not one.
options.define.__FY_PREVIEW_BUILD__ = String(process.env.FY_RELEASE_TAG === 'v5-preview');
/**
 * The entry spelled the way `join` spells the workers beside it. Bun 1.4 lays a compiled binary's
 * entrypoints out by their spelling: `./packages/daemon/bin/fyd.ts` (compile.sh's) beside
 * `packages/daemon/bin/session.worker.ts` can embed the worker at `<root>/packages/daemon/bin/`, not at
 * `<root>/session.worker.js`, so no worker starts (`ModuleNotFound resolving
 * "/$bunfs/root/session.worker.js"`). Normalize their spelling and pin the entry directory as the build
 * root below; spelling alone is insufficient under Bun 1.4.4. Bun 1.3 normalised them itself.
 */
const entry = normalize(options.entry);
/**
 * Whether this entry is the `fy` CLI's own (the first `bin` entry of `packages/cli`, read, never spelled). That one is
 * compiled SPLIT, as ES modules with bytecode: its entry loads exactly one composition root by dynamic import
 * (`packages/cli/bin/fy.ts`), and in one unsplit bundle every root's code is still parsed by every call, measured at
 * ~0.1 CPU-s and ~35 MB of a `fy --version` that otherwise prints one line. Split, each call parses only the chunks its
 * root imports; bytecode then skips most of that parse (measured on Bun 1.4.4: `fy --version` 0.01 CPU-s / 23 MB,
 * `fy ps` 0.14 / 68 MB, against 0.74 / 207 MB unsplit with the eager registry). Bytecode is tied to the Bun that built
 * it: a runtime that cannot use it parses the embedded source instead, so a mismatch costs time, never correctness.
 * Bun cross-compiles bytecode since 1.4.1. Only the CLI: the daemon's entries embed worker programs resolved by their
 * flat file names, and Bun's bytecode does not reach a Worker.
 */
function isCliEntry(entry: string): boolean {
  const repo = join(import.meta.dir, '..', '..');
  const cli = JSON.parse(readFileSync(join(repo, 'packages/cli/package.json'), 'utf8')) as {
    readonly bin?: Readonly<Record<string, string>>;
  };
  const own = Object.values(cli.bin ?? {})[0];
  return own !== undefined && resolve(entry) === resolve(repo, 'packages/cli', own);
}
const split = isCliEntry(entry);
/** Every worker program beside the entry, in a stable order. */
const workers = [...new Bun.Glob('*.worker.ts').scanSync({ cwd: dirname(entry) })]
  .sort()
  .map(name => join(dirname(entry), name));
/** The plugin worker programs the generated registry declares, when this entry is the one that hosts the plugins. */
const registry = pluginRegistryFor(entry);
const pluginPrograms =
  registry === undefined
    ? []
    : pluginWorkers(
        ((await import(pathToFileURL(registry).href)) as { daemonImplementations: readonly WorkerHalf[] })
          .daemonImplementations,
        `${basename(entry).replace(/\.[cm]?[jt]sx?$/u, '')}.js`,
        undefined,
        workers.map(path => `${basename(path).replace(/\.[cm]?[jt]sx?$/u, '')}.js`),
      );
// The names a `fyd --plugin-child` may run, so that the child does not load every plugin to look one up (`host/plugin-child.ts`).
if (registry !== undefined)
  options.define.__FY_PLUGIN_PROGRAMS__ = JSON.stringify(pluginPrograms.map(program => program.file));
const result = await Bun.build({
  entrypoints: [entry, ...workers, ...pluginPrograms.map(program => program.source)],
  // Bun 1.4 may otherwise retain the project path for extra entries even when their spelling agrees.
  // The runtime resolves every embedded worker beside the binary's root entry, so pin that common root.
  root: dirname(entry),
  // Flat: the entry and every worker program land beside each other as `<root>/<name>.js`, whatever package they came from.
  naming: { entry: '[name].[ext]' },
  // The CLI alone: split ES modules with bytecode (`isCliEntry` says why and what was measured).
  ...(split ? { splitting: true, bytecode: true, format: 'esm' as const } : {}),
  compile: {
    outfile: options.outfile,
    // A compiled binary is not a Bun project: it must never run a working directory's files. Bun loads a
    // cwd `bunfig.toml` (whose `preload` runs that repo's code INSIDE fy/fyd) and a cwd `.env` (which
    // silently rewrites its environment) by default, so both stay OFF here. `tsconfig.json` and
    // `package.json` autoloading already default to off in Bun 1.4; they are not repeated.
    autoloadBunfig: false,
    autoloadDotenv: false,
    ...(options.target === undefined ? {} : { target: options.target as Bun.Build.CompileTarget }),
  },
  define: options.define,
  external: UNUSED_OPTIONAL_MODULES,
  plugins: [
    durianBun.partLists,
    playwrightPortable,
    nodeDataChannelEmbedded(options.target),
    tinyLibraryEmbedded(options.target),
  ],
});
if (!result.success) {
  for (const log of result.logs) console.error(log);
  process.exit(1);
}
const embedded = [...workers, ...pluginPrograms.map(program => program.source)];
console.log(
  `✅ compiled ${options.entry}${embedded.length === 0 ? '' : ` (+ ${embedded.join(', ')})`} -> ${options.outfile}`,
);
