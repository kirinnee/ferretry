import type { SpawnPort } from '@ferretry/kernel/contract';
import { seconds } from '@ferretry/std';
import type { Bundled, ClientBundler } from '../lib/ports.ts';
import { BUN, BUN_NO_INSTALL } from './bun-command.ts';

/** A build that has not finished by now is killed. */
const BUILD_LIMIT = seconds(60);
/** The most a bundle may be: past it the child is killed and the half does not build. */
const MAX_BUNDLE_BYTES = 8 * 1024 * 1024;

/**
 * Builds a plugin's client half into ONE browser JavaScript file from the APPROVED copy's `app/index.ts`, in a sealed CHILD
 * process (`bun build`), never inside the daemon: a bundler runs plugin-supplied code at build time (a Bun macro executes at
 * once, in whatever process builds), and that must neither share the daemon's address space nor stall its main loop. The
 * child is sealed (the host's sealed environment only), time-limited and byte-capped, installs nothing (a half that imports
 * a package the folder does not hold fails to build, and the row says so), and writes the bundle to its stdout, which is the
 * file. `--no-macros` makes the pinned Bun refuse a macro import outright ("Macros are disabled"); a Bun that ignored the
 * flag (1.3.x did) would still run the macro, but in the CHILD, and the review refuses a macro import before any of this
 * (`lib/source-checks.ts`). Three layers; none of them is the daemon's own process.
 */
export class BunClientBundler implements ClientBundler {
  constructor(private readonly spawn: SpawnPort) {}

  async build(directory: string): Promise<Bundled> {
    try {
      const result = await this.spawn.run(
        BUN,
        [BUN_NO_INSTALL, 'build', '--no-macros', '--target=browser', '--format=esm', `${directory}/app/index.ts`],
        { sealed: true, timeout: BUILD_LIMIT, maxBytes: MAX_BUNDLE_BYTES },
      );
      if (result.exitCode !== 0)
        return {
          ok: false,
          error:
            result.stderr.trim().slice(0, 500) ||
            `the build ended with ${result.exitCode === null ? (result.signal ?? 'a signal') : `exit ${String(result.exitCode)}`}`,
        };
      return { ok: true, bytes: new TextEncoder().encode(result.stdout) };
    } catch (error) {
      return { ok: false, error: (error instanceof Error ? error.message : String(error)).slice(0, 500) };
    }
  }
}
