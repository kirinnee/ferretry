import type { SpawnPort } from '@ferretry/kernel/contract';
import type { PluginChannel } from '../lib/channel.ts';
import type { LaunchSpec, Launcher } from '../lib/supervisor.ts';
import { BUN, BUN_NO_INSTALL } from './bun-command.ts';
import type { RuntimePrograms } from './programs.ts';
import { StdioChannel } from './stdio-channel.ts';

/**
 * Starts an added plugin's daemon half: Bun, on the host program, on the approved copy's entry. The process is its own
 * (not a thread of the daemon, not a worker), leads its own process group so a kill reaches what it started, and sees only
 * the sealed environment: it holds no credential the daemon holds. It runs with the owner's rights all the same: there is no jail.
 */
export class BunLauncher implements Launcher {
  constructor(
    private readonly spawn: SpawnPort,
    private readonly programs: RuntimePrograms,
  ) {}

  async start(spec: LaunchSpec): Promise<PluginChannel> {
    const { child } = await this.programs.paths();
    return new StdioChannel(
      this.spawn.start(BUN, [BUN_NO_INSTALL, 'run', child, spec.entry], { sealed: true, ownGroup: true }),
    );
  }
}
