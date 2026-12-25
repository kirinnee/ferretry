import { parseDaemonStamp } from '../lib/own-kill/daemon-stamp.ts';
import { ownKillDoctor } from '../lib/own-kill/doctor.ts';
import { runnableAt } from '../lib/own-kill/fy-script.ts';
import { ownKillLaunchParts } from '../lib/own-kill/parts.ts';
import type { FerretsFeature } from './types.ts';

const FOLDER = 'own-kill';

/**
 * Ferretry's own `pkill` and `killall` for every ferret, whether Terminals is on or not (docs/ferret-limits.md): two small
 * `sh` files written at boot and at a launch when their text changed or one is gone, and put first on every pane's `PATH` by a
 * launch part. They act only on the ferret's own slice, so with limits off they send nothing and say so. The folder is
 * `own-kill` under the `agent-homes` root, like the shims of gh and the tools: inside the state home, never on the daemon's own `PATH`.
 */
export default {
  id: 'own-kill',
  register: f => {
    const root = f.kernel.roots.root('agent-homes', { subfolder: FOLDER });
    const base = root.resolve('.');
    if (!base.ok) return undefined;
    const folder = base.value.replace(/\/\.?$/u, '');
    const at = (name: string) => root.resolve(name);
    const source = ownKillLaunchParts({
      folder,
      isPrivate: async () => {
        await root.makeDirectory(base.value, { mode: 0o700 });
        return (await root.checkPrivateChain(base.value)).ok;
      },
      present: async names => {
        for (const name of names) {
          const found = at(name);
          if (!found.ok) return false;
          const stat = await root.lstat(found.value);
          if (stat === undefined || stat.kind !== 'file') return false;
        }
        return true;
      },
      publish: async (name, text, mode) => {
        const found = at(name);
        if (!found.ok) throw new Error('the folder cannot name that file');
        await root.publish(found.value, new TextEncoder().encode(text), { mode });
      },
      clientName: () => f.kernel.identity.binaries.client,
      clientProgram: () => {
        try {
          return f.kernel.hostFacts.launchGuard().clientProgram;
        } catch {
          return undefined;
        }
      },
      runnable: async path => await runnableAt(path, (name, options) => f.kernel.paths.which(name, options)),
      daemonPath: () => {
        try {
          const path = f.kernel.hostFacts.launchGuard().searchPath;
          return typeof path === 'string' ? path : undefined;
        } catch {
          return undefined;
        }
      },
      daemon: async () => {
        try {
          return parseDaemonStamp(await f.kernel.hostFacts.procFile('self', 'stat'));
        } catch {
          return undefined;
        }
      },
      warn: (message, fields) => f.log.warn(message, fields),
    });
    f.late.ownKill = source;
    f.late.ownKillDoctor = ownKillDoctor({
      onLinux: () => f.kernel.hostFacts.platform === 'linux',
      limitsOn: async () => {
        try {
          return (await f.service.effectiveLimits()).enabled !== false;
        } catch {
          return undefined;
        }
      },
      folder: source.folder,
    });
    // M3: a daemon restarted from inside a ferret has a new number; write it in at boot, not only at the next launch.
    // It does not wait for the daemon to be ready (nothing here needs the registry); `refresh` never throws.
    void source.refresh();
    return { port: { ownKillFolder: async () => await source.folder() } };
  },
} satisfies FerretsFeature;
