/**
 * THE HOST PROBE OVER THE KERNEL'S PORTS: where a command resolves (`kernel.paths.which` / `locate`: a search of the daemon's
 * `PATH` that executes nothing), whether an app folder exists (`checkDirectory`), the platform name (`selfCounters.platform`: the
 * one kernel fact that names it without reaching a process list) and one `xcode-select -p`. No git, tmux or browser is started.
 */
import type { PathsPort, SelfCountersPort, SpawnPort } from '@ferretry/kernel/contract';
import { seconds } from '@ferretry/std';
import type { HostPlatform } from '../../contract/index.ts';
import type { CommandLineTools, HostProbe } from '../lib/host-tools.ts';

/** The variable the tunnel carrier reads for the operator's own `cloudflared` (Connections declares the same one). */
const CLOUDFLARED_OVERRIDE = 'FY_CLOUDFLARED';

export const platformOf = (name: string): HostPlatform =>
  name === 'linux' ? 'linux' : name === 'darwin' ? 'darwin' : 'other';

export interface KernelProbeDeps {
  readonly paths: Pick<PathsPort, 'which' | 'locate' | 'checkDirectory' | 'home'>;
  readonly spawn: Pick<SpawnPort, 'run'>;
  readonly counters: Pick<SelfCountersPort, 'platform'>;
}

export function kernelProbe(deps: KernelProbeDeps): HostProbe {
  return {
    platform: platformOf(deps.counters.platform),
    which: async name => await deps.paths.which(name),
    cloudflared: async () => {
      const found = await deps.paths.locate('cloudflared', { override: CLOUDFLARED_OVERRIDE });
      return found.kind === 'found' ? { path: found.path } : found.kind === 'absent' ? 'absent' : 'unusable';
    },
    isDirectory: async path => (await deps.paths.checkDirectory(path)).ok,
    home: () => deps.paths.home(),
    commandLineTools: async (): Promise<CommandLineTools> => {
      try {
        const result = await deps.spawn.run('xcode-select', ['-p'], { timeout: seconds(5) });
        return result.exitCode === 0 ? 'installed' : 'absent';
      } catch {
        return 'unknown';
      }
    },
  };
}
