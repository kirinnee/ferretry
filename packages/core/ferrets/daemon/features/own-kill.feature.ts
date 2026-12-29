import { parseDaemonStamp } from '../lib/own-kill/daemon-stamp.ts';
import { OWN_DIRENV_NAME } from '../lib/own-kill/direnv-script.ts';
import { ownKillDoctor } from '../lib/own-kill/doctor.ts';
import { KILL_LOOK_NAME, ownKillLaunchParts } from '../lib/own-kill/parts.ts';
import type { FerretsFeature } from './types.ts';

const FOLDER = 'own-kill';
/** The look of a ferret's plain `kill` has a folder of its own: `own-kill` is on the `PATH` of what a ferret opens, this one never is. */
const LOOK_FOLDER = 'kill-look';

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
    const lookRoot = f.kernel.roots.root('agent-homes', { subfolder: LOOK_FOLDER });
    const lookBase = lookRoot.resolve('.');
    const look = lookBase.ok
      ? {
          folder: lookBase.value.replace(/\/\.?$/u, ''),
          isPrivate: async () => {
            await lookRoot.makeDirectory(lookBase.value, { mode: 0o700 });
            return (await lookRoot.checkPrivateChain(lookBase.value)).ok;
          },
          present: async () => {
            const found = lookRoot.resolve(KILL_LOOK_NAME);
            if (!found.ok) return false;
            return (await lookRoot.lstat(found.value))?.kind === 'file';
          },
          publish: async (name: string, text: string, mode: number) => {
            const found = lookRoot.resolve(name);
            if (!found.ok) throw new Error('the folder cannot name that file');
            await lookRoot.publish(found.value, new TextEncoder().encode(text), { mode });
          },
        }
      : undefined;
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
      clientProgram: async () => {
        try {
          return await f.kernel.hostFacts.launchedClient();
        } catch {
          return undefined;
        }
      },
      direnvPresent: async () => {
        try {
          return (await f.kernel.paths.which(OWN_DIRENV_NAME)) !== undefined;
        } catch {
          return false;
        }
      },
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
      ...(look === undefined ? {} : { look }),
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
