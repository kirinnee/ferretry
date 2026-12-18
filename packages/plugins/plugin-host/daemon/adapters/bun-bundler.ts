import type { FencedPath, RootHandle, SpawnPort } from '@ferretry/kernel/contract';
import { seconds } from '@ferretry/std';
import { type BuildInput, buildProblem, outputProblem } from '../lib/build-check.ts';
import { MAX_BUNDLE_BYTES } from '../lib/files.ts';
import type { BuildOptions, Bundled, Half, HalfBundler } from '../lib/ports.ts';
import { fenced } from './roots.ts';
import { BUN, BUN_NO_INSTALL } from './bun-command.ts';

/** A build that has not finished by now is killed. */
const BUILD_LIMIT = seconds(60);

/** What each half is built from and for. The daemon half is built for Bun (its `bun:` and `node:` modules stay imports); the client half for a browser. */
const HALVES: Readonly<Record<Half, { readonly entry: string; readonly target: string }>> = {
  client: { entry: './app/index.ts', target: '--target=browser' },
  daemon: { entry: './daemon/index.ts', target: '--target=bun' },
};

/**
 * Builds ONE HALF of an approved copy into ONE JavaScript file, in a sealed CHILD process (`bun build`), never inside the
 * daemon: a bundler runs plugin-supplied code at build time (a Bun macro executes at once, in whatever process builds), and
 * that must neither share the daemon's address space nor stall its main loop. The child is sealed (the host's sealed
 * environment only), starts INSIDE the copy, is time-limited and byte-capped, installs nothing (a half that imports a package
 * the folder does not hold fails to build, and the row says so), reads no `.env`, and writes the bundle to its stdout, which
 * is the file. It is built with the daemon's own settings (`--tsconfig-override` names a file the daemon writes, beside the copy, holding
 * `{}`): a `tsconfig.json` or `jsconfig.json` in the copy, and everything it `extends`, is never read, so unapproved bytes (a file in the
 * editable folder's skipped `node_modules`) cannot shape what is built, and a `bunfig.toml` is refused before the ask. `--no-macros` makes the pinned Bun refuse a macro import outright; a Bun that ignored the flag would still run
 * the macro, but in the CHILD.
 *
 * THE BUILT FILE IS THE BOUNDARY (the one rule, `lib/build-check.ts`). `--metafile` makes Bun list every file it read (paths
 * relative to the copy, because the child starts there) and how it loaded each; a bundle that read ANY file outside the copy,
 * or loaded a file that is not a code file as code, is discarded and the half does not build. The list is written BESIDE the
 * copy (never inside it, so the copy still hashes to what was approved), read back and removed; a list that cannot be read is
 * a refusal too. For the DAEMON half the built text is then read too (`outputProblem`): Bun's own scan of its imports, and the loads
 * it left for run time. What this answers is what is hashed, recorded, run and served: there is no second build.
 */
export class BunHalfBundler implements HalfBundler {
  constructor(
    private readonly spawn: SpawnPort,
    private readonly root: RootHandle,
  ) {}

  async build(directory: FencedPath, half: Half, options: BuildOptions = {}): Promise<Bundled> {
    const metafile = fenced(this.root, `${directory}.${half}.meta.json`);
    const settings = fenced(this.root, `${directory}.${half}.tsconfig.json`);
    const { entry, target } = HALVES[half];
    try {
      await this.root.writeText(settings, '{}');
      const result = await this.spawn.run(
        BUN,
        [
          BUN_NO_INSTALL,
          'build',
          '--no-macros',
          '--no-env-file',
          target,
          '--format=esm',
          `--metafile=${metafile}`,
          `--tsconfig-override=${settings}`,
          entry,
        ],
        { cwd: directory, sealed: true, timeout: BUILD_LIMIT, maxBytes: MAX_BUNDLE_BYTES },
      );
      if (result.exitCode !== 0)
        return {
          ok: false,
          error:
            result.stderr.trim().slice(0, 500) ||
            `the build ended with ${result.exitCode === null ? (result.signal ?? 'a signal') : `exit ${String(result.exitCode)}`}`,
        };
      const inputs = inputsOf(await this.root.readText(metafile).catch(() => ''));
      if (inputs === undefined)
        return { ok: false, error: 'the build did not say which files it read, so it cannot be trusted' };
      const problem = buildProblem(inputs);
      if (problem !== undefined) return { ok: false, error: problem };
      if (half === 'daemon') {
        const imports = importsOf(result.stdout);
        if (imports === undefined)
          return { ok: false, error: 'the built file could not be read back, so it cannot be trusted' };
        const unkept = outputProblem(
          result.stdout,
          imports,
          options.loadsCodeAtRunTime === true,
          options.startsPrograms === true,
        );
        if (unkept !== undefined) return { ok: false, error: unkept };
      }
      return { ok: true, bytes: new TextEncoder().encode(result.stdout) };
    } catch (error) {
      return { ok: false, error: (error instanceof Error ? error.message : String(error)).slice(0, 500) };
    } finally {
      await this.root.remove(metafile).catch(() => undefined);
      await this.root.remove(settings).catch(() => undefined);
    }
  }
}

/** The specifiers a built JavaScript file still imports, by Bun's own reading of it, or `undefined` when it cannot be read. */
function importsOf(built: string): readonly string[] | undefined {
  try {
    return new Bun.Transpiler({ loader: 'js' }).scanImports(built).map(found => found.path);
  } catch {
    return undefined;
  }
}

/** The files a build read, with how each was loaded, from the metafile it wrote, or `undefined` when there is none to read. */
function inputsOf(text: string): Readonly<Record<string, BuildInput>> | undefined {
  try {
    const parsed: unknown = JSON.parse(text);
    const inputs = (parsed as { inputs?: unknown } | null)?.inputs;
    if (typeof inputs !== 'object' || inputs === null) return undefined;
    return Object.fromEntries(
      Object.entries(inputs).map(([path, input]) => {
        const format = (input as { format?: unknown } | null)?.format;
        return [path, typeof format === 'string' ? { format } : {}];
      }),
    );
  } catch {
    return undefined;
  }
}
