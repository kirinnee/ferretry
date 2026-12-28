/**
 * THE HOST PROBE OVER THE KERNEL'S PORTS: where a command resolves (`kernel.paths.which` / `locate`: a search of the daemon's
 * `PATH` that executes nothing), whether an app folder exists (`checkDirectory`), the platform name (`selfCounters.platform`: the
 * one kernel fact that names it without reaching a process list) and one `xcode-select -p`. No git, tmux or browser is started.
 */
import {
  nixFolders,
  type PathsPort,
  type SelfCountersPort,
  type SpawnPort,
  trustedFolders,
} from '@ferretry/kernel/contract';
import type { TunnelProgramView } from '@ferretry/plugin-connections/contract';
import { seconds } from '@ferretry/std';
import type { HostPlatform } from '../../contract/index.ts';
import type { CommandLineTools, HostProbe } from '../lib/host-tools.ts';
import { dirname } from 'node:path';
import { userInfo } from 'node:os';
import { whichWithNix } from '../lib/nix-path.ts';

/** The variable the tunnel carrier reads for the operator's own `cloudflared` (Connections declares the same one). */
const CLOUDFLARED_OVERRIDE = 'FY_CLOUDFLARED';

export const platformOf = (name: string): HostPlatform =>
  name === 'linux' ? 'linux' : name === 'darwin' ? 'darwin' : 'other';

export interface KernelProbeDeps {
  readonly paths: Pick<PathsPort, 'which' | 'locate' | 'checkDirectory' | 'home' | 'stateHomeHolding'>;
  readonly spawn: Pick<SpawnPort, 'run'>;
  readonly counters: Pick<SelfCountersPort, 'platform'>;
  /** Ferretry's own home folder: its Nix profile link is looked in at the END of the search, when the folder exists. */
  readonly dataHome?: () => Promise<string | undefined>;
  /** The tunnel's program as Connections, its owner, finds it; `undefined` while Connections is off. */
  readonly tunnel?: () => Promise<TunnelProgramView | undefined>;
}

export function kernelProbe(deps: KernelProbeDeps): HostProbe {
  /**
   * A `gh` counts only where Ferretry's own `gh` takes one from: a page that says "Installed" of one in `~/.local/bin` or `/snap/bin`
   * would leave every ferret without it and the person without a press.
   */
  const usableGh = async (): Promise<string | undefined> => {
    const { all } = await trustedFolders(deps.paths, userInfo().username);
    const found = await deps.paths.which('gh', { directories: all });
    return found !== undefined && all.includes(dirname(found)) ? found : undefined;
  };
  return {
    platform: platformOf(deps.counters.platform),
    // The Nix folders come AFTER the daemon's own search and only when they exist, asked again at every read.
    which: async name =>
      name === 'gh'
        ? await usableGh()
        : await whichWithNix(
            name,
            async (what, directories) =>
              await deps.paths.which(what, directories === undefined ? undefined : { directories }),
            nixFolders(deps.paths.home(), (await deps.dataHome?.()) !== undefined),
            async path => (await deps.paths.checkDirectory(path)).ok,
          ),
    cloudflared: async () => {
      const said = await deps.tunnel?.();
      if (said !== undefined)
        return said.state === 'here' ? { path: said.path } : said.state === 'missing' ? 'absent' : 'unusable';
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
