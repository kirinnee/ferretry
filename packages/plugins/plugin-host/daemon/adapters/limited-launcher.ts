import type { Cancel, Clock, SpawnPort } from '@ferretry/kernel/contract';
import { randomUUID } from 'node:crypto';
import { milliseconds } from '@ferretry/std';
import type { PluginChannel } from '../lib/channel.ts';
import { limitedPluginArgs, PLUGIN_RUNTIME_FOLDERS, type PluginLimits } from '../lib/os-limits.ts';
import type { LaunchSpec, Launcher } from '../lib/supervisor.ts';
import { BUN_CHILD_FLAGS } from './bun-command.ts';
import type { RuntimePrograms } from './programs.ts';
import { StdioChannel } from './stdio-channel.ts';
import type { ScopeReadback } from '../lib/scope-readback.ts';

export interface LimitsHost {
  platform(): string;
  executable(): Promise<string | undefined>;
  path(): string;
  exists(path: string): Promise<boolean>;
  verifyScope(target: Parameters<ScopeReadback['check']>[0]): Promise<void>;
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
    const { child, cwd } = await this.programs.paths();
    const unit = `fy-plugin-${randomUUID()}.scope`;
    const args = limitedPluginArgs({
      executable,
      args: [...BUN_CHILD_FLAGS, child, '--', '--limits-scope'],
      scope: unit,
      cwd,
      limits,
      runtimeFolders,
      path: this.host.path(),
      files: [executable],
      folderSources,
      bubblewrap: this.bubblewrap,
    });
    // The kernel gives systemd-run only its base and the two user-manager address names. The scope runs env -i.
    const handle = this.spawn.start('systemd-run', args, { cwd, ownGroup: true });
    const channel = new StdioChannel(handle, this.clock);
    try {
      const cgroup = await this.#prepared(channel);
      const target = { unit, cgroup, executable, child, memoryMiB: limits.memoryMiB };
      await this.host.verifyScope(target);
      // Re-read approval and executable bytes only after the actual waiting child has proven its effective caps.
      const bytes = await authorize();
      // This is the final asynchronous step before release, after all durable approval and executable reads.
      await this.host.verifyScope(target);
      handle.write(`${JSON.stringify({ source: Buffer.from(bytes).toString('base64') })}\n`);
      return channel;
    } catch (error) {
      channel.close();
      throw error;
    }
  }

  async #prepared(channel: PluginChannel): Promise<string> {
    let cancel: Cancel = () => {};
    let lastLog = '';
    try {
      return await new Promise<string>((resolve, reject) => {
        cancel = this.clock.after(milliseconds(10_000), () =>
          reject(new Error('the limited child did not report its scope before import')),
        );
        channel.listen({
          message: message => {
            if (message.t === 'prepared') resolve(message.cgroup);
            else if (message.t === 'log') lastLog = message.line;
          },
          closed: reason => reject(new Error(lastLog || reason)),
        });
      });
    } finally {
      cancel();
    }
  }
}
