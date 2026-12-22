import type { WardenAction } from '../lib/protocol.ts';
import { recordWardenAction, wardenActionKey } from '../lib/record-action.ts';
import { parseWardenRuntimeState, strictBlessings, WARDEN_HISTORY_LIMIT } from '../lib/state.ts';
import type { StatePort } from '@ferretry/kernel/contract';
import { WARDEN_STATE } from '../../contract/index.ts';
import type {
  AutoMoveMemory,
  LeadToldMemory,
  ListedNoticesStore,
  MachineMembersStore,
  WardenRuntimeState,
  WardenStateStore,
} from '../lib/index.ts';

const AUTO_MOVE_KEY = 'autoMoveMemory';
/** What the Warden told each ferret's lead, by cause (`lead-teller.ts`): kept in the same file under its own key. */
const LEAD_TOLD_KEY = 'leadTold';
const LEAD_ANSWERS_KEY = 'leadAnswersCursor';
/** The members each machine notice listed (`machine-notices.ts`), by notice ref: kept in the same file under its own key. */
const NOTICE_KEY = 'machineNotices';
/** What each machine notice last raised, by ref (`machine-notices.ts`), so a notice the owner closed stays closed after a restart. */
const LISTED_KEY = 'listedNotices';

/**
 * A blessings section that does not read strictly (one malformed row among valid ones, or not a record) stays EXACTLY as it is
 * on disk. A sweep reads state with the per-section salvage, which drops such a section; writing that back would erase the
 * valid blessings with the damaged one, and a cleanup that a blessing exists to stop would then run. The raw section stays
 * until a strict read succeeds (the owner repairs it); a new blessing is not recorded meanwhile.
 */
function withDamagedBlessings<T extends object>(current: unknown, next: T): T {
  const raw = (current as Record<string, unknown> | undefined)?.blessings;
  if (raw === undefined) return next;
  try {
    strictBlessings(current);
    return next;
  } catch {
    return { ...next, blessings: raw } as T;
  }
}

/** A file the kernel found damaged is never read as empty: the sweep fails and says so. */
class WardenStateDamaged extends Error {
  constructor(sentence: string) {
    super(sentence);
    this.name = 'WardenStateDamaged';
  }
}

/**
 * The sweep's memory (`state/warden/state.json`). The sweep writes its whole document each time; the move ledger lives in
 * the same file under its own key, so a sweep write keeps it and a ledger write keeps the sweep's.
 */
export class StateWardenStateStore implements WardenStateStore {
  constructor(
    private readonly state: StatePort,
    private readonly outbox?: StateLeadTold,
  ) {}

  async read(): Promise<unknown> {
    const read = await this.state.read(WARDEN_STATE);
    if (!read.ok) throw new WardenStateDamaged(read.error.sentence);
    if (read.value === undefined) return undefined;
    const {
      format: _format,
      [AUTO_MOVE_KEY]: _ledger,
      [LEAD_TOLD_KEY]: _told,
      [LEAD_ANSWERS_KEY]: _answers,
      [NOTICE_KEY]: _notices,
      [LISTED_KEY]: _listed,
      ...sweep
    } = read.value as Record<string, unknown>;
    return sweep;
  }

  async write(state: WardenRuntimeState): Promise<void> {
    const written = await this.state.update(WARDEN_STATE, current => {
      const kept = current as Record<string, unknown> | undefined;
      const ledger = kept?.[AUTO_MOVE_KEY];
      const told = this.outbox?.includePending(kept?.[LEAD_TOLD_KEY]) ?? kept?.[LEAD_TOLD_KEY];
      const answers = kept?.[LEAD_ANSWERS_KEY];
      const notices = kept?.[NOTICE_KEY];
      const listed = kept?.[LISTED_KEY];
      // A ledger update may have committed a row after the sweep read its snapshot. Preserve it
      // together with its marker; bounded history may evict old rows, but a stale writer must not.
      const remaining = new Map<string, number>();
      for (const action of state.actions ?? []) {
        const key = wardenActionKey(action);
        remaining.set(key, (remaining.get(key) ?? 0) + 1);
      }
      const foreign = (parseWardenRuntimeState(current).actions ?? []).filter(action => {
        const key = wardenActionKey(action);
        const count = remaining.get(key) ?? 0;
        if (count === 0) return true;
        remaining.set(key, count - 1);
        return false;
      });
      const retained = [
        ...(state.actions ?? []).map(action => ({ action, foreign: false })),
        ...foreign.map(action => ({ action, foreign: true })),
      ]
        .toSorted((left, right) => Date.parse(right.action.at) - Date.parse(left.action.at))
        .slice(0, WARDEN_HISTORY_LIMIT);
      let next = state;
      for (const entry of retained.toReversed()) if (entry.foreign) next = recordWardenAction(next, entry.action);
      const actions = retained.map(entry => entry.action);
      return withDamagedBlessings(current, {
        ...next,
        ...(actions.length === 0 ? {} : { actions }),
        ...(ledger === undefined ? {} : { [AUTO_MOVE_KEY]: ledger }),
        ...(told === undefined ? {} : { [LEAD_TOLD_KEY]: told }),
        ...(answers === undefined ? {} : { [LEAD_ANSWERS_KEY]: answers }),
        ...(notices === undefined ? {} : { [NOTICE_KEY]: notices }),
        ...(listed === undefined ? {} : { [LISTED_KEY]: listed }),
        format: 1 as const,
      });
    });
    if (!written.ok) throw new WardenStateDamaged(written.error.sentence);
  }
}

/** The move's own ledger: what it moved and when, kept in the same file. */
export class StateAutoMoveLedger {
  constructor(
    private readonly state: StatePort,
    private readonly outbox?: StateLeadTold,
  ) {}

  async read(): Promise<unknown> {
    const read = await this.state.read(WARDEN_STATE);
    if (!read.ok) throw new WardenStateDamaged(read.error.sentence);
    return (read.value as Record<string, unknown> | undefined)?.[AUTO_MOVE_KEY];
  }

  async write(memory: AutoMoveMemory, actions: readonly WardenAction[] = []): Promise<void> {
    const written = await this.state.update(WARDEN_STATE, current => {
      // Row and dedup marker share ONE durable update: neither can survive without the other.
      let next = parseWardenRuntimeState(current);
      for (const action of actions) next = recordWardenAction(next, action);
      // (The current document is spread first, so a blessings section the salvage dropped stays as it is on disk.)
      return {
        ...(current as Record<string, unknown> | undefined),
        ...(actions.length === 0 ? {} : next),
        [AUTO_MOVE_KEY]: memory,
        ...(this.outbox === undefined
          ? {}
          : {
              [LEAD_TOLD_KEY]: this.outbox.includePending(
                (current as Record<string, unknown> | undefined)?.[LEAD_TOLD_KEY],
              ),
            }),
        format: 1 as const,
      };
    });
    if (!written.ok) throw new WardenStateDamaged(written.error.sentence);
  }
}

/** What each lead was told about each cause, kept in the sweep's file under `leadTold`. */
export class StateLeadTold {
  private pending?: LeadToldMemory;
  constructor(private readonly state: StatePort) {}

  /** A failed first outbox write rides the action/hold's next atomic Warden state write. */
  includePending(current: unknown): LeadToldMemory | undefined {
    if (this.pending === undefined) return current as LeadToldMemory | undefined;
    return { ...(current as LeadToldMemory | undefined), ...this.pending };
  }

  async read(): Promise<unknown> {
    const read = await this.state.read(WARDEN_STATE);
    if (!read.ok) throw new WardenStateDamaged(read.error.sentence);
    return this.includePending((read.value as Record<string, unknown> | undefined)?.[LEAD_TOLD_KEY]);
  }

  async write(memory: LeadToldMemory): Promise<void> {
    this.pending = memory;
    const written = await this.state.update(WARDEN_STATE, current => ({
      ...(current as Record<string, unknown> | undefined),
      [LEAD_TOLD_KEY]: memory,
      format: 1 as const,
    }));
    if (!written.ok) throw new WardenStateDamaged(written.error.sentence);
    this.pending = undefined;
  }
}

/** The members one machine notice listed, kept in the sweep's file under `machineNotices.<ref>`. */
export class StateMachineMembers implements MachineMembersStore {
  constructor(
    private readonly state: StatePort,
    private readonly ref: string,
  ) {}

  async read(): Promise<Readonly<Record<string, readonly string[]>>> {
    const read = await this.state.read(WARDEN_STATE);
    if (!read.ok) throw new WardenStateDamaged(read.error.sentence);
    const notices = (read.value as Record<string, unknown> | undefined)?.[NOTICE_KEY];
    const held = (notices as Record<string, unknown> | undefined)?.[this.ref];
    return typeof held === 'object' && held !== null ? (held as Record<string, readonly string[]>) : {};
  }

  async write(members: Readonly<Record<string, readonly string[]>>): Promise<void> {
    const written = await this.state.update(WARDEN_STATE, current => {
      const kept = current as Record<string, unknown> | undefined;
      const notices = { ...(kept?.[NOTICE_KEY] as Record<string, unknown> | undefined), [this.ref]: members };
      return { ...kept, [NOTICE_KEY]: notices, format: 1 as const };
    });
    if (!written.ok) throw new WardenStateDamaged(written.error.sentence);
  }
}

/** The members each machine notice last raised, kept in the sweep's file under `listedNotices.<ref>`. */
export class StateListedNotices implements ListedNoticesStore {
  constructor(private readonly state: StatePort) {}

  async read(ref: string): Promise<ReadonlySet<string>> {
    const read = await this.state.read(WARDEN_STATE);
    if (!read.ok) throw new WardenStateDamaged(read.error.sentence);
    const listed = (read.value as Record<string, unknown> | undefined)?.[LISTED_KEY];
    const held = (listed as Record<string, unknown> | undefined)?.[ref];
    return new Set(Array.isArray(held) ? held.filter((member): member is string => typeof member === 'string') : []);
  }

  write(ref: string, members: readonly string[]): Promise<void> {
    return this.change(listed => ({ ...listed, [ref]: [...new Set(members)].sort() }));
  }

  forget(ref: string): Promise<void> {
    return this.change(({ [ref]: _gone, ...rest }) => rest);
  }

  private async change(edit: (listed: Record<string, unknown>) => Record<string, unknown>): Promise<void> {
    const written = await this.state.update(WARDEN_STATE, current => {
      const kept = current as Record<string, unknown> | undefined;
      return {
        ...kept,
        [LISTED_KEY]: edit((kept?.[LISTED_KEY] as Record<string, unknown> | undefined) ?? {}),
        format: 1 as const,
      };
    });
    if (!written.ok) throw new WardenStateDamaged(written.error.sentence);
  }
}

/** Cursor of committed owner answers consumed by the independent lead-report drain. */
export class StateLeadAnswerCursor {
  constructor(private readonly state: StatePort) {}
  async read(): Promise<string | undefined> {
    const read = await this.state.read(WARDEN_STATE);
    if (!read.ok) throw new WardenStateDamaged(read.error.sentence);
    const cursor = (read.value as Record<string, unknown> | undefined)?.[LEAD_ANSWERS_KEY];
    return typeof cursor === 'string' ? cursor : undefined;
  }
  async write(cursor: string): Promise<void> {
    const written = await this.state.update(WARDEN_STATE, current => ({
      ...(current as Record<string, unknown> | undefined),
      [LEAD_ANSWERS_KEY]: cursor,
      format: 1 as const,
    }));
    if (!written.ok) throw new WardenStateDamaged(written.error.sentence);
  }
}

/**
 * What a notice about the Warden's OWN trouble remembers having listed: the state file's record when it can be read, else this
 * process's own. A damaged state file is the likeliest reason a sweep fails, so the notice that says so must not need it: a read that
 * cannot be had counts as what this process last wrote (nothing, at first), and a write that cannot be had is kept in memory.
 */
export class MemoryBackedListedNotices implements ListedNoticesStore {
  private readonly kept = new Map<string, ReadonlySet<string>>();

  constructor(private readonly persisted: ListedNoticesStore) {}

  async read(ref: string): Promise<ReadonlySet<string>> {
    try {
      return await this.persisted.read(ref);
    } catch {
      return this.kept.get(ref) ?? new Set();
    }
  }

  async write(ref: string, members: readonly string[]): Promise<void> {
    this.kept.set(ref, new Set(members));
    await this.persisted.write(ref, members).catch(() => undefined);
  }

  async forget(ref: string): Promise<void> {
    this.kept.delete(ref);
    await this.persisted.forget(ref).catch(() => undefined);
  }
}
