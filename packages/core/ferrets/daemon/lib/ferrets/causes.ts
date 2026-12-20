import type { Instant } from '@ferretry/std';
import type { ResumeActor } from '../session/resume/types.ts';
import {
  CAUSE_REASON_MAX,
  type CauseAct,
  type CauseActor,
  causeFactOf,
  type CauseRecord,
  type FerretCausesRead,
  NO_REASON_GIVEN,
  stickyStopSentence,
} from '../../../contract/causes.ts';
import type { FerretId, LaunchOrigin, StartRequest } from '../../../contract/index.ts';

/** Where a ferret's cause lines are kept (`state/ferrets/<ferret>/causes.jsonl`). */
export interface CauseStore {
  /** Adds one line, durably. Rejects when it cannot. */
  append(ferret: FerretId, record: CauseRecord): Promise<void>;
  /** The ferret's latest lines in the order they were written (a line that does not check is skipped). Rejects when unreadable. */
  read(ferret: FerretId): Promise<readonly CauseRecord[]>;
  /**
   * The same lines with what the plain read hides: `absent` when the ferret has no cause file, otherwise the lines that
   * checked and how many did not. Rejects when unreadable.
   */
  checked(ferret: FerretId): Promise<CheckedCauses>;
  /** The owner's stop while it holds, read WHOLE from its own small document; `undefined` when none holds. Rejects when unreadable. */
  heldStop(ferret: FerretId): Promise<CauseRecord | undefined>;
  /** Keeps the owner's stop as the one that holds, durably. Rejects when it cannot. */
  holdStop(ferret: FerretId, record: CauseRecord): Promise<void>;
  /** Lets go of the owner's stop: the owner started the ferret again. Rejects when it cannot. */
  liftStop(ferret: FerretId): Promise<void>;
}

/** What {@link CauseStore.checked} found. */
export type CheckedCauses =
  | { readonly kind: 'absent' }
  | { readonly kind: 'read'; readonly records: readonly CauseRecord[]; readonly unreadable: number };

/** The ONE reader of this machine's boot id (Linux `boot_id`, macOS `kern.bootsessionuuid`); `undefined` when the host cannot say. */
export interface BootIdSource {
  read(): Promise<string | undefined>;
}

/** What a boot id is recorded as when the host cannot say: a record still names its act, actor and time. */
export const UNKNOWN_BOOT_ID = 'unknown';

/** How many of a ferret's latest causes `fy status` shows. */
const RECENT_CAUSES = 5;

export interface CauseLedgerDeps {
  readonly store: CauseStore;
  readonly boot: BootIdSource;
  readonly now: () => Instant;
}

/** Every start, stop and revive writes its cause here FIRST, and a stop the owner made is asked about here before anything starts the ferret. */
export interface CauseLedger {
  /**
   * Writes the cause of `act` and answers the line. Rejects when the line could not be kept: a start or a revive then
   * does not happen. The reason is bounded, and when `reason` is blank the line says none was given.
   */
  write(ferret: FerretId, act: CauseAct, actor: CauseActor, reason: string | undefined): Promise<CauseRecord>;
  /**
   * Writes the cause of a start or a revive, and answers why it was NOT written (the act must not happen: no cause is an
   * unwanted start) or `undefined` when it is on disk.
   */
  begin(ferret: FerretId, act: 'start' | 'revive', actor: CauseActor, reason: string): Promise<string | undefined>;
  /**
   * Writes the cause of a stop. A stop always happens: `false` says the cause could not be kept, never a refusal. Nothing is
   * written for a ferret that is `alreadyStopped` unless the owner stops it (only the owner's stop changes anything there,
   * and anyone else's would only grow the file).
   */
  stopped(ferret: FerretId, actor: CauseActor, reason: string, alreadyStopped: boolean): Promise<boolean>;
  /** The latest {@link RECENT_CAUSES} lines of a ferret's causes, oldest first. Rejects when they cannot be read. */
  recent(ferret: FerretId): Promise<readonly CauseRecord[]>;
  /**
   * What another plugin may read of a ferret's causes: structured facts only (no free text), and which of read / damaged /
   * absent / unavailable it was. Never rejects: a read that fails is `unavailable`.
   */
  inspect(ferret: FerretId): Promise<FerretCausesRead>;
  /** This machine's boot id now, as each cause line is written with it; `undefined` when the host cannot say. Never rejects. */
  bootId(): Promise<string | undefined>;
  /**
   * Why `actor` may NOT start or revive `ferret`, or `undefined` when it may. Only the owner lifts the owner's own stop,
   * so any other actor is refused while it holds; a history that cannot be read refuses too (fail closed).
   */
  refusal(ferret: FerretId, actor: CauseActor): Promise<string | undefined>;
}

/** Who a stop or a launch is by when its caller said nobody: the daemon itself, never the owner. */
export const DAEMON_ACTOR: CauseActor = { kind: 'daemon' };

/** The reason a revive's cause carries. */
export const reviveReason = (options: { readonly automatic?: boolean }, replacing: boolean): string =>
  replacing
    ? 'restarted: its live pane was replaced'
    : options.automatic === true
      ? 'revived automatically'
      : 'resumed';

export function createCauseLedger(deps: CauseLedgerDeps): CauseLedger {
  const ledger: CauseLedger = {
    write: async (ferret, act, actor, reason) => {
      const said = reason?.trim() ?? '';
      const record: CauseRecord = {
        at: deps.now(),
        act,
        actor,
        reason: (said === '' ? NO_REASON_GIVEN : said).slice(0, CAUSE_REASON_MAX),
        bootId: (await deps.boot.read().catch(() => undefined)) ?? UNKNOWN_BOOT_ID,
      };
      // The owner's stop is held BEFORE its line is appended, and lifted only AFTER the owner's own start or revive is on
      // disk: a stop that is on disk always holds, and no one else's line, however many, moves it.
      if (actor.kind === 'owner' && act === 'stop') await deps.store.holdStop(ferret, record);
      await deps.store.append(ferret, record);
      if (actor.kind === 'owner' && act !== 'stop') await deps.store.liftStop(ferret);
      return record;
    },
    begin: async (ferret, act, actor, reason) => {
      try {
        await ledger.write(ferret, act, actor, reason);
        return undefined;
      } catch {
        return `its cause could not be written, so it was not ${act === 'start' ? 'started' : 'revived'}`;
      }
    },
    stopped: async (ferret, actor, reason, alreadyStopped) => {
      if (alreadyStopped && actor.kind !== 'owner') return true;
      try {
        await ledger.write(ferret, 'stop', actor, reason);
        return true;
      } catch {
        return false;
      }
    },
    recent: async ferret => (await deps.store.read(ferret)).slice(-RECENT_CAUSES),
    inspect: async ferret => {
      try {
        const found = await deps.store.checked(ferret);
        if (found.kind === 'absent') return { kind: 'absent' };
        const causes = found.records.slice(-RECENT_CAUSES).map(causeFactOf);
        return found.unreadable > 0
          ? { kind: 'damaged', causes, unreadable: found.unreadable }
          : { kind: 'read', causes };
      } catch {
        return { kind: 'unavailable' };
      }
    },
    bootId: async () => await deps.boot.read().catch(() => undefined),
    refusal: async (ferret, actor) => {
      if (actor.kind === 'owner') return undefined;
      try {
        const held = await deps.store.heldStop(ferret);
        return held === undefined ? undefined : stickyStopSentence(held);
      } catch {
        return `whether you stopped ${ferret} could not be read, so nothing started it again`;
      }
    },
  };
  return ledger;
}

/** The actor of a first start: who `by` says asked (a pack, the board and a loop are plugins' own). */
export function startActorOf(request: StartRequest): CauseActor {
  switch (request.by) {
    case 'owner':
      return { kind: 'owner' };
    case 'ferret':
      return request.parent === undefined ? { kind: 'plugin', id: 'ferret' } : { kind: 'ferret', id: request.parent };
    case 'warden':
      return { kind: 'warden' };
    case 'pack':
    case 'board':
    case 'loop':
      return { kind: 'plugin', id: request.by };
  }
}

/**
 * The actor of a relaunch of a stopped ferret. One a consumer's port forwarded names its actor itself (decided there from
 * the consumer, never from what the plugin says it acts for). Otherwise, for the daemon's own routes: the Warden's own is
 * the Warden's whoever it acts for; a person's is the owner's (a restart the owner asked for included); an agent that
 * names its ferret is that ferret; any other launch is the daemon's own recovery. Decided from the admitted origin.
 */
export function reviveActorOf(options: {
  readonly origin: LaunchOrigin;
  readonly actor?: ResumeActor;
  readonly causeActor?: CauseActor;
}): CauseActor {
  if (options.causeActor !== undefined) return options.causeActor;
  if (options.actor === 'warden') return { kind: 'warden' };
  if (options.origin.kind === 'person') return { kind: 'owner' };
  if (options.origin.kind === 'agent' && options.origin.ferret !== undefined)
    return { kind: 'ferret', id: options.origin.ferret };
  return { kind: 'daemon' };
}
