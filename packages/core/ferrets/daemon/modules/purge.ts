/**
 * THE PURGE'S IO (CORE-20): what a ferret's removal touches on disk, and how "is anything unfinished" is asked. The order of
 * the steps is `lib/registry/ferret-purge.ts`'s; this file only knows WHERE a ferret's things are.
 *
 * It removes Ferretry's own per-ferret documents (`state/ferrets/<id>/…`) and the ferret's own session folder
 * (`state/ferrets/sessions/<id>`: environment, effect ledger, turn documents, queued messages). It NEVER touches the harness's own transcript
 * (a Claude jsonl or a Codex rollout lives in the harness's home, outside every folder named here), `config/`, or the vault.
 */
import type { RootHandle, RootsPort, StatePort } from '@ferretry/kernel/contract';
import {
  FerretCauseFiles,
  FerretConfigFile,
  FerretDetailsFile,
  FerretFiles,
  FerretHistoryFiles,
  FerretLaunchEnvironmentFiles,
  FerretLaunchSecretFiles,
  FerretLaunchBasisFiles,
  FerretLaunchRecordFiles,
  FerretOwnerStopFiles,
  FerretPinsFile,
  FerretStateFile,
  FerretSummaryFiles,
  FerretWaitFiles,
  MoveInflightFiles,
  FerretRulesReadFiles,
  type FerretId,
} from '../../contract/index.ts';
import { FERRET_SESSIONS_ROOT } from '../../contract/sessions-root.ts';
import { PURGE_USES_UNREADABLE } from '../lib/registry/purge-uses.ts';

/** Every document Ferrets keeps per ferret in its own state folder. Removed one by one; a missing one is fine. */
const PER_FERRET_DOCUMENTS = [
  FerretHistoryFiles,
  FerretCauseFiles,
  FerretConfigFile,
  FerretStateFile,
  FerretPinsFile,
  FerretDetailsFile,
  FerretSummaryFiles,
  FerretLaunchEnvironmentFiles,
  FerretLaunchBasisFiles,
  FerretLaunchRecordFiles,
  FerretRulesReadFiles,
  FerretLaunchSecretFiles,
  FerretOwnerStopFiles,
  FerretWaitFiles,
  MoveInflightFiles,
  // LAST: `ferret.json` is how a boot finds a ferret, so a crash part way always leaves a ferret the next pass finishes.
  FerretFiles,
] as const;

/** The most effect records one ferret's check reads: a ferret with more is read as unfinished (fail closed). */
const EFFECTS_READ_MAX = 1_000;
const EFFECT_RECORD_BYTES = 16 * 1024;

export function ferretFileRemover(deps: {
  readonly state: Pick<StatePort, 'remove'>;
  readonly roots: Pick<RootsPort, 'root'>;
}): (id: FerretId) => Promise<void> {
  return async id => {
    // A `sessions` handle is ONE minted ferret folder (the kernel's scope rule), so the handle is scoped to this ferret and
    // its own folder is `resolve('.')`: an unscoped handle resolves nothing, and a purge that asked it was refused for every
    // ferret. The folder's own `remove` is a descriptor walk that never follows a link out of the root, and only this ferret's.
    const sessions = deps.roots.root(FERRET_SESSIONS_ROOT, { subfolder: id });
    const folder = sessions.resolve('.');
    if (!folder.ok) throw new Error(`the session folder of ${id} is not a name the sessions root accepts`);
    // A root's own folder that is not there answers `outside` to everything, `remove` included, and a purge must be repeatable
    // (it is finished by the next pass after a crash): so the folder is made first (a no-op when it exists; a link or a
    // wrong owner or mode there is still refused, never followed) and then removed whole.
    await sessions.ensurePrivateDirectory(folder.value);
    await sessions.remove(folder.value);
    // Order: the session folder, the other documents, then `ferret.json`. A crash anywhere leaves the
    // tombstone (`started`) and, until `ferret.json` goes, a record a boot refuses to hold (it is purged): the next pass finishes.
    for (const file of PER_FERRET_DOCUMENTS) await deps.state.remove(file, id);
  };
}

/**
 * What is not finished for a ferret, as a sentence (or none): an effect that was begun and not settled (a send into its
 * pane that may or may not have happened), a move in flight, or a pending/unknown receipt of the kernel's exactly-once
 * store for that ferret as the caller (`receipts`, one indexed read). Reads only that ferret's own `effects/` folder, bounded.
 * A record that cannot be read or is too many counts as unfinished: a purge must never guess.
 */
export function ferretUnfinished(deps: {
  readonly roots: Pick<RootsPort, 'root'>;
  readonly state: Pick<StatePort, 'version'>;
  /** The kernel's `retention.unsettled`: a sentence when the caller named holds a begun-and-unsettled request. */
  readonly receipts: (caller: string) => Promise<string | undefined>;
  /** A bounded fresh check of the other owners of unfinished work. */
  readonly uses?: (id: FerretId) => Promise<string | undefined>;
}): (id: FerretId) => Promise<string | undefined> {
  return async id => {
    try {
      const use = await deps.uses?.(id);
      if (use !== undefined) return use;
    } catch {
      return PURGE_USES_UNREADABLE;
    }
    if ((await deps.state.version(MoveInflightFiles, id).catch(() => ({}))) !== undefined)
      return 'a move of it is in flight';
    const pending = await deps.receipts(`ferret:${id}`);
    if (pending !== undefined) return pending;
    const own: RootHandle = deps.roots.root(FERRET_SESSIONS_ROOT, { subfolder: id });
    const folder = own.resolve('effects');
    if (!folder.ok) return 'its effect ledger cannot be read';
    if ((await own.lstat(folder.value)) === undefined) return undefined;
    try {
      const names = await own.list(folder.value);
      if (names.length > EFFECTS_READ_MAX)
        return `it has more than ${String(EFFECTS_READ_MAX)} effect records to check`;
      for (const name of names) {
        const file = own.resolve(`effects/${name}`);
        if (!file.ok) return 'an effect record cannot be read';
        const record = JSON.parse(await own.readText(file.value, EFFECT_RECORD_BYTES)) as { phase?: unknown };
        if (record.phase !== 'settled') return 'a send into its terminal was begun and never settled';
      }
    } catch {
      return 'its effect ledger cannot be read';
    }
    return undefined;
  };
}
