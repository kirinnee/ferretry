/**
 * A shell's lock belongs to its file (§9.2): `state/shells/locks/<name>.json` says what `config/shells/<name>.yaml` was locked to, so a
 * lock whose file is gone must go too. Otherwise a shell of the same name added later (a new save, held for the owner like any other)
 * would start a ferret with the OLD content nobody confirmed.
 *
 * ONE place sees every way the file goes (removed through the daemon, deleted by hand and then allowed, an Allow that comes later, or
 * gone while the daemon was off): the config service's own account of each file. A file in effect keeps its lock, whatever else is
 * wrong with it: one that is only BROKEN (its last good version stays in effect), a held remove and a held relock all keep it until
 * the Allow. Only a name with NO version in effect and nothing broken about it (gone, or a new save still waiting) loses its lock.
 * A doubt (a state that cannot be listed, read or removed) keeps the lock, says so in the log, and drops nothing.
 *
 * WHY THAT IS SAFE hangs on a removal being HELD for the owner: a file that goes (a folder that is away, a delete by hand, a daemon that
 * was off) reads as a held removal whose last version stays in effect, so its lock stays too until the Allow. So `shellLoosens` must NOT
 * answer [] for a removal: a removal that took effect at once would make a folder that is away look like every shell removed. Known, on
 * the safe side: a shell whose accepted record is gone while its file is there reads as a NEW held save, loses its lock and needs one
 * relock after the Allow.
 */
import type { Cancel, ConfigPort, Log, StatePort } from '@ferretry/kernel/contract';
import { SHELLS_CONFIG, SHELLS_LOCKS } from '../../contract/index.ts';

export interface LockKeeperDeps {
  readonly config: Pick<ConfigPort, 'fileState' | 'watchState'>;
  readonly state: Pick<StatePort, 'list' | 'remove'>;
  readonly log: Pick<Log, 'warn'>;
}

export interface LockKeeper {
  /** Drops the lock of every shell that has no file in effect: at boot, which is when a file deleted while the daemon was off is seen. */
  sweep(): Promise<void>;
  /** Hears every shell file move; the lock of one that no longer has a file in effect goes. Answers the way to stop listening. */
  watch(): Cancel;
}

export function lockKeeper({ config, state, log }: LockKeeperDeps): LockKeeper {
  /** Drops this name's lock when its file is not in effect. Never throws: a doubt keeps the lock. */
  const keep = async (name: string): Promise<void> => {
    try {
      const file = config.fileState(SHELLS_CONFIG, name);
      // `invalid` with nothing in effect is a first file that never checked: damage, not an absence, so its lock stays.
      if (file.inEffect || (file.state !== 'absent' && file.state !== 'held')) return;
      await state.remove(SHELLS_LOCKS, name);
    } catch {
      log.warn('a shell lock was kept because its file could not be judged', { shell: name });
    }
  };
  return {
    async sweep() {
      let names: readonly string[];
      try {
        names = await state.list(SHELLS_LOCKS);
      } catch {
        log.warn('the shell locks could not be listed, so none was checked against its file');
        return;
      }
      for (const name of names) await keep(name);
    },
    watch: () =>
      config.watchState(SHELLS_CONFIG, change => {
        if (change.name !== undefined) void keep(change.name);
      }),
  };
}
