/**
 * A shell's lock belongs to its file (§9.2): `state/shells/locks/<name>.json` says what `config/shells/<name>.yaml` was locked to, so a
 * lock whose file the owner REMOVED must go too. Otherwise a shell of the same name added later (a new save, held for the owner like any
 * other) would start a ferret with the OLD content nobody confirmed.
 *
 * THE RULE (owner's files are the source of truth): a lock goes ONLY when the running daemon SAW its file go to `absent` (a Remove or a
 * delete by hand that was really allowed). A lock of unknown origin is KEPT: a shell and its lock put there by hand, by an agent, from
 * git or by a restored home are a normal case, and a file that reads `held` (no yes on record yet) or `invalid` (broken, its last good
 * version in effect) is never "gone". A held remove and a held relock keep the old lock until the Allow. A doubt (a state that cannot be
 * read or removed) keeps the lock and says so in the log, names only.
 *
 * There is NO boot look: a Remove allowed while the Shells plugin was off leaves its lock lying. That is harmless alone (nothing reads
 * a lock whose shell does not exist), and the lock-maker sees at the next add of the name that the old lock does not fit the new file.
 *
 * WHY THIS IS SAFE hangs on a removal being HELD for the owner: a file that goes (a folder that is away, a delete by hand) reads as a
 * held removal whose last version stays in effect, so its lock stays too until the Allow, and the Allow is its own reload that is heard
 * BEFORE the same name can be added again. So `shellLoosens` must NOT answer [] for a removal: a removal that took effect at once would
 * make a folder that is away look like every shell removed. Known, on the safe side: a shell whose accepted record is gone while its
 * file is there reads as a NEW held save; it keeps its lock.
 */
import type { Cancel, ConfigPort, Log, StatePort } from '@ferretry/kernel/contract';
import { SHELLS_CONFIG, SHELLS_LOCKS } from '../../contract/index.ts';

export interface LockKeeperDeps {
  readonly config: Pick<ConfigPort, 'fileState' | 'watchState'>;
  readonly state: Pick<StatePort, 'remove'>;
  readonly log: Pick<Log, 'warn'>;
}

export interface LockKeeper {
  /** Hears every shell file move; the lock of one that went to `absent` goes. Answers the way to stop listening. */
  watch(): Cancel;
}

export function lockKeeper({ config, state, log }: LockKeeperDeps): LockKeeper {
  /** Drops this name's lock when its file is `absent` with no version in effect. The state is read again right before. Never throws. */
  const keep = async (name: string): Promise<void> => {
    try {
      const file = config.fileState(SHELLS_CONFIG, name);
      if (file.state !== 'absent' || file.inEffect) return;
      await state.remove(SHELLS_LOCKS, name);
    } catch {
      log.warn('a shell lock was kept because its file could not be judged', { shell: name });
    }
  };
  return {
    watch: () =>
      config.watchState(SHELLS_CONFIG, change => {
        if (change.name !== undefined && change.state === 'absent') void keep(change.name);
      }),
  };
}
