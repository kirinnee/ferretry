import type { Clock, SpawnPort } from '@ferretry/kernel/contract';
import type { PluginChannel } from '../lib/channel.ts';
import type { LaunchSpec, Launcher } from '../lib/supervisor.ts';
import { BUN, BUN_NO_INSTALL } from './bun-command.ts';
import type { RuntimePrograms } from './programs.ts';
import { StdioChannel } from './stdio-channel.ts';

/**
 * Starts an added plugin’s daemon half: Bun, on the host program, on the BUILT daemon file the owner’s approval produced
 * (`<hash>.daemon.js`, checked against the hash the approval record holds before it gets here), never on the copy’s own
 * source: the file is the whole program. The build looked for known spellings of loading a file by name and of dynamic
 * loading or evaluation of code (best effort, `lib/build-check.ts`) and refused what it found unless the manifest declared
 * `loadsCodeAtRunTime` (the owner was told in red); a spelling it does not know is not caught (PLUGIN_TRUST_SENTENCE).
 * It starts INSIDE the approved copy, which is read-only (files `0400`, folders `0500`), so no `bunfig.toml` or `.env` is read
 * from the daemon’s own directory, and reads no `.env` at all (`--no-env-file`), runs no macro, installs nothing and preloads
 * nothing. The process is its own (not a thread of the daemon, not a worker), leads its own process group so a kill reaches
 * what it started, and sees only the sealed environment: it holds no credential the daemon holds. It runs with the owner’s
 * rights all the same: there is no jail, and a plugin that declared `loadsCodeAtRunTime`, or that builds a name the output
 * check cannot see, can reach any file the owner can (declared in docs/code-plugins.md).
 */
export class BunLauncher implements Launcher {
  constructor(
    private readonly spawn: SpawnPort,
    private readonly programs: RuntimePrograms,
    private readonly clock: Pick<Clock, 'after'>,
  ) {}

  async start(spec: LaunchSpec, authorize: () => Promise<Uint8Array>): Promise<PluginChannel> {
    const { child } = await this.programs.paths();
    const bytes = await authorize();
    const handle = this.spawn.start(BUN, [BUN_NO_INSTALL, 'run', '--no-env-file', '--no-macros', child, spec.entry], {
      cwd: spec.cwd,
      sealed: true,
      ownGroup: true,
    });
    try {
      // The host program waits for this private snapshot before importing any plugin code.
      handle.write(`${JSON.stringify({ source: Buffer.from(bytes).toString('base64') })}\n`);
      return new StdioChannel(handle, this.clock);
    } catch (error) {
      handle.kill('SIGKILL');
      throw error;
    }
  }
}
