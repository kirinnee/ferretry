import { parseDaemonStamp } from '../lib/own-kill/daemon-stamp.ts';
import { ownKillLaunchParts } from '../lib/own-kill/parts.ts';
import type { FerretsFeature } from './types.ts';

/** Where our own folder is: a scoped folder of the `agent-homes` root, inside the state home (never on the daemon's own PATH). */
const FOLDER = 'own-kill';

/**
 * Ferretry's own `pkill` and `killall` for every ferret, whether Terminals is on or not (docs/ferret-limits.md): two small
 * `sh` files written once, put first on every pane's `PATH` by a launch part. They act only on the ferret's own slice, so
 * with limits off they send nothing and say so.
 */
export default {
  id: 'own-kill',
  register: f => {
    const root = f.kernel.roots.root('agent-homes', { subfolder: FOLDER });
    const base = root.resolve('.');
    if (!base.ok) return undefined;
    const folder = base.value.replace(/\/\.?$/u, '');
    f.late.ownKill = ownKillLaunchParts({
      folder,
      isPrivate: async () => {
        await root.makeDirectory(base.value, { mode: 0o700 });
        return (await root.checkPrivateChain(base.value)).ok;
      },
      publish: async (name, text, mode) => {
        const at = root.resolve(name);
        if (!at.ok) throw new Error('the folder cannot name that file');
        await root.publish(at.value, new TextEncoder().encode(text), { mode });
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
    return undefined;
  },
} satisfies FerretsFeature;
