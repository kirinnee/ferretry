import type { FencedPath, RootHandle, SpawnPort } from '@ferretry/kernel/contract';
import { seconds } from '@ferretry/std';
import { MAX_BUNDLE_BYTES } from '../lib/files.ts';
import type { Bundled, ClientBundler } from '../lib/ports.ts';
import { outsideInput } from '../lib/source-checks.ts';
import { fenced } from './roots.ts';
import { BUN, BUN_NO_INSTALL } from './bun-command.ts';

/** A build that has not finished by now is killed. */
const BUILD_LIMIT = seconds(60);

/**
 * Builds a plugin's client half into ONE browser JavaScript file from the APPROVED copy's `app/index.ts`, in a sealed CHILD
 * process (`bun build`), never inside the daemon: a bundler runs plugin-supplied code at build time (a Bun macro executes at
 * once, in whatever process builds), and that must neither share the daemon's address space nor stall its main loop. The
 * child is sealed (the host's sealed environment only), starts INSIDE the copy, is time-limited and byte-capped, installs
 * nothing (a half that imports a package the folder does not hold fails to build, and the row says so), and writes the
 * bundle to its stdout, which is the file. `--no-macros` makes the pinned Bun refuse a macro import outright; a Bun that
 * ignored the flag would still run the macro, but in the CHILD, and the review refuses a macro import before any of this
 * (`lib/source-checks.ts`).
 *
 * THE BYTES THE OWNER APPROVED ARE THE ONLY BYTES THAT GO IN. The review refuses imports that leave the folder, but
 * a spelling can get past a review, so the build's own record decides: `--metafile` makes Bun list every file it read
 * (paths relative to the copy, because the child starts there), and a bundle that read ANY file outside the copy (a relative
 * `../..` import, an absolute one, a `node_modules` found above it, the editable folder the copy was made from) is
 * discarded and the half does not build. The list is written BESIDE the copy (never inside it, so the copy still hashes to
 * what was approved), read back and removed; a list that cannot be read is a refusal too.
 */
export class BunClientBundler implements ClientBundler {
  constructor(
    private readonly spawn: SpawnPort,
    private readonly root: RootHandle,
  ) {}

  async build(directory: FencedPath): Promise<Bundled> {
    const metafile = fenced(this.root, `${directory}.meta.json`);
    try {
      const result = await this.spawn.run(
        BUN,
        [
          BUN_NO_INSTALL,
          'build',
          '--no-macros',
          '--target=browser',
          '--format=esm',
          `--metafile=${metafile}`,
          './app/index.ts',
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
      const outside = outsideInput(inputs);
      if (outside !== undefined)
        return {
          ok: false,
          error: `the build read ${outside}, a file outside the approved copy; a client half may only use files inside its own folder`,
        };
      return { ok: true, bytes: new TextEncoder().encode(result.stdout) };
    } catch (error) {
      return { ok: false, error: (error instanceof Error ? error.message : String(error)).slice(0, 500) };
    } finally {
      await this.root.remove(metafile).catch(() => undefined);
    }
  }
}

/** The files a build read, from the metafile it wrote, or `undefined` when there is none to read. */
function inputsOf(text: string): readonly string[] | undefined {
  try {
    const parsed: unknown = JSON.parse(text);
    const inputs = (parsed as { inputs?: unknown } | null)?.inputs;
    return typeof inputs === 'object' && inputs !== null ? Object.keys(inputs) : undefined;
  } catch {
    return undefined;
  }
}
