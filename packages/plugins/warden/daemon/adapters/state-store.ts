import type { WardenAction } from '../lib/protocol.ts';
import { recordWardenAction, wardenActionKey } from '../lib/record-action.ts';
import { parseWardenRuntimeState, WARDEN_HISTORY_LIMIT } from '../lib/state.ts';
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
      return {
        ...next,
        ...(actions.length === 0 ? {} : { actions }),
        ...(ledger === undefined ? {} : { [AUTO_MOVE_KEY]: ledger }),
        ...(told === undefined ? {} : { [LEAD_TOLD_KEY]: told }),
        ...(answers === undefined ? {} : { [LEAD_ANSWERS_KEY]: answers }),
        ...(notices === undefined ? {} : { [NOTICE_KEY]: notices }),
        ...(listed === undefined ? {} : { [LISTED_KEY]: listed }),
        format: 1 as const,
      };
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
  /**
   * `strict`: a memory that is PRESENT but is not an object of string lists (damaged) THROWS from `read` instead of reading as empty. For
   * a memory whose loss would repeat an act (an ask told twice); absent is still empty. The default keeps the older tolerant reading.
   */
  constructor(
    private readonly state: StatePort,
    private readonly ref: string,
    private readonly options: { readonly strict?: boolean } = {},
  ) {}

  async read(): Promise<Readonly<Record<string, readonly string[]>>> {
    const read = await this.state.read(WARDEN_STATE);
    if (!read.ok) throw new WardenStateDamaged(read.error.sentence);
    const notices = (read.value as Record<string, unknown> | undefined)?.[NOTICE_KEY];
    const held = (notices as Record<string, unknown> | undefined)?.[this.ref];
    if (
      this.options.strict === true &&
      notices !== undefined &&
      (typeof notices !== 'object' || notices === null || Array.isArray(notices))
    )
      throw new WardenStateDamaged(`the memory ${this.ref} is damaged`);
    if (this.options.strict === true && held !== undefined) {
      const sound =
        typeof held === 'object' &&
        held !== null &&
        !Array.isArray(held) &&
        Object.values(held).every(
          members => Array.isArray(members) && members.every((member: unknown) => typeof member === 'string'),
        );
      if (!sound) throw new WardenStateDamaged(`the memory ${this.ref} is damaged`);
    }
    return typeof held === 'object' && held !== null ? (held as Record<string, readonly string[]>) : {};
  }

  async write(members: Readonly<Record<string, readonly string[]>>): Promise<void> {
    const written = await this.state.update(WARDEN_STATE, current => {
      const kept = current as Record<string, unknown> | undefined;
      const parent = kept?.[NOTICE_KEY];
      // A routine write must not turn a damaged parent into a fresh, empty one: the next strict read would then see nothing wrong, and a
      // told-once memory would read as empty. Absent stays empty; present and not a plain object is refused, as the strict read does.
      if (parent !== undefined && (typeof parent !== 'object' || parent === null || Array.isArray(parent)))
        throw new WardenStateDamaged(`the memory ${this.ref} is damaged`);
      const notices = { ...(parent as Record<string, unknown> | undefined), [this.ref]: members };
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
