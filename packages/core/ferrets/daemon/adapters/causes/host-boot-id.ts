import type { HostFactsPort, SpawnPort } from '@ferretry/kernel/contract';
import type { BootIdSource } from '../../lib/ferrets/causes.ts';

/** What the boot id source reads of the machine: the kernel's host facts name the platform and read `/proc`. */
export type BootHostFacts = Pick<HostFactsPort, 'platform' | 'procSystemFile'>;

/** The one program it runs on macOS: the kernel's `sysctl`, declared in the plugin's `permissions.spawn`. */
export type BootSpawn = Pick<SpawnPort, 'run'>;

/**
 * The machine's boot id, the one fact a reboot is told from a crash by. Linux: `/proc/sys/kernel/random/boot_id`.
 * macOS: `kern.bootsessionuuid`. Any other host, or a read that fails, says `undefined` (the cause then records an
 * unknown boot id, never a guess). A boot id cannot change while the daemon runs, so one that was read is kept.
 */
export function hostBootId(host: BootHostFacts, spawn: BootSpawn): BootIdSource {
  const ask = async (): Promise<string | undefined> => {
    try {
      if (host.platform === 'linux') return (await host.procSystemFile('sys/kernel/random/boot_id')).trim();
      if (host.platform !== 'darwin') return undefined;
      const { exitCode, stdout } = await spawn.run('sysctl', ['-n', 'kern.bootsessionuuid']);
      return exitCode === 0 ? stdout.trim() : undefined;
    } catch {
      return undefined;
    }
  };
  let known: string | undefined;
  return {
    read: async () => {
      if (known !== undefined) return known;
      const read = await ask();
      if (read === undefined || read === '') return undefined;
      known = read;
      return known;
    },
  };
}
