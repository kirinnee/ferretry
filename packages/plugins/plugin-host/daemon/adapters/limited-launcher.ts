import type { Clock, SpawnPort } from '@ferretry/kernel/contract';
import type { PluginChannel } from '../lib/channel.ts';
import { limitedPluginArgs, PLUGIN_RUNTIME_FOLDERS, type PluginLimits } from '../lib/os-limits.ts';
import type { LaunchSpec, Launcher } from '../lib/supervisor.ts';
import { BUN_NO_INSTALL } from './bun-command.ts';
import type { RuntimePrograms } from './programs.ts';
import { StdioChannel } from './stdio-channel.ts';

export interface LimitsHost {
  platform(): string;
  executable(): Promise<string | undefined>;
  path(): string;
  exists(path: string): Promise<boolean>;
  memoryController(): Promise<boolean>;
  directory(path: string): Promise<string | undefined>;
}

/** Requested limits never fall back to an ordinary process. Missing tools/privileges fail readiness, preserving the old version. */
export class LimitedPluginLauncher implements Launcher {
  constructor(
    private readonly ordinary: Launcher,
    private readonly spawn: SpawnPort,
    private readonly programs: Pick<RuntimePrograms, 'paths'>,
    private readonly host: LimitsHost,
    private readonly clock: Pick<Clock, 'after'>,
    private readonly bubblewrap?: string,
  ) {}

  async start(spec: LaunchSpec, authorize: () => Promise<Uint8Array>): Promise<PluginChannel> {
    const limits: PluginLimits | undefined = spec.limits;
    if (limits === undefined) return await this.ordinary.start(spec, authorize);
    if (this.host.platform() !== 'linux')
      throw new Error('plugin OS limits require Linux cgroups and namespaces on this machine');
    if (!(await this.host.memoryController())) throw new Error('plugin OS limits need the cgroup v2 memory controller');
    const executable = await this.host.executable();
    if (executable === undefined) throw new Error('plugin OS limits need Bun installed on this machine');
    const runtimeFolders: string[] = [];
    for (const path of PLUGIN_RUNTIME_FOLDERS) if (await this.host.exists(path)) runtimeFolders.push(path);
    const folderSources = new Map<string, string>();
    for (const folder of limits.folders) {
      const source = await this.host.directory(folder.path);
      if (source === undefined) throw new Error('a declared plugin limits folder is unavailable');
      folderSources.set(folder.path, source);
    }
    const { child } = await this.programs.paths();
    const args = limitedPluginArgs({
      executable,
      args: [BUN_NO_INSTALL, 'run', '--no-env-file', '--no-macros', child, spec.entry],
      cwd: spec.cwd,
      limits,
      runtimeFolders,
      path: this.host.path(),
      files: [executable, child, spec.entry],
      folderSources,
      bubblewrap: this.bubblewrap,
    });
    // The kernel gives systemd-run only its base and the two user-manager address names. The scope runs env -i.
    const bytes = await authorize();
    const handle = this.spawn.start('systemd-run', args, { cwd: spec.cwd, ownGroup: true });
    const channel = new StdioChannel(handle, this.clock);
    try {
      handle.write(`${JSON.stringify({ source: Buffer.from(bytes).toString('base64') })}\n`);
      return channel;
    } catch (error) {
      channel.close();
      throw error;
    }
  }
}
