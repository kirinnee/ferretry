import { AgendaOpenPageSchema, type AgendaOpenPage } from '../../contract/index.ts';
/**
 * EVERY CONVERSATION'S OPEN AND PARKED ITEMS, read once per machine (docs/agenda.md § The roll-up).
 *
 * The Inbox used to list a parked (snoozed or replied) item only from a board it happened to hold, and it held the
 * boards of the 30 most recent conversations, so an older conversation's snoozed item was neither listed nor
 * counted-for. `GET /v1/agenda/open` answers every session's items in pages; this reads all the pages of a machine
 * into one map the Inbox lists from.
 *
 * A read that fails keeps what the last good read said and says nothing is complete, so the page never claims more
 * than it read.
 */

import type { AgendaItem } from '@ferretry/core-asks/contract';
import { AGENDA_READ_HEADERS, type AgendaCall, agendaCall, DaemonResponseError } from './agenda-call.ts';
import { AGENDA_OPEN } from './agenda-wire.ts';
import { nextReadStamp } from './read-stamp.ts';
import type { DaemonConnection, DaemonId } from './machine.ts';

/** More pages than a machine could hold: a daemon that never stops saying `next` is not read forever. */
export const ROLLUP_MAX_PAGES = 200;

/** The items each session holds on one machine. */
export type RollupBoards = ReadonlyMap<string, readonly AgendaItem[]>;

/** Reads every page of the machine's roll-up. */
export const fetchAgendaRollup = async (_daemon: DaemonConnection, client: AgendaCall): Promise<RollupBoards> => {
  const boards = new Map<string, readonly AgendaItem[]>();
  let after: string | undefined;
  for (let page = 0; page < ROLLUP_MAX_PAGES; page += 1) {
    const read: AgendaOpenPage = AgendaOpenPageSchema.parse(
      await agendaCall(client, AGENDA_OPEN, {
        ...(after === undefined ? {} : { query: { after } }),
        headers: AGENDA_READ_HEADERS,
      }),
    );
    for (const session of read.sessions) boards.set(session.sessionId, session.items);
    if (read.next === undefined) return boards;
    after = read.next;
  }
  throw new DaemonResponseError(502, 'the roll-up did not end', undefined);
};

/**
 * What the Inbox holds of the roll-ups: each machine's boards, which machines have been read to the end, and which
 * machines' LAST read failed. A machine in neither set has not answered yet: "Nothing needs you" is the Inbox's to say
 * only of a machine in `complete`, never of one still being read or one that could not be reached.
 */
export interface RollupSnapshot {
  readonly boards: ReadonlyMap<DaemonId, RollupBoards>;
  readonly complete: ReadonlySet<DaemonId>;
  readonly failed: ReadonlySet<DaemonId>;
  /** When the read that produced each machine's held boards STARTED (`read-stamp.ts`): what a refusal is ordered against. */
  readonly began: ReadonlyMap<DaemonId, number>;
}

const NOTHING: RollupSnapshot = { boards: new Map(), complete: new Set(), failed: new Set(), began: new Map() };

/** The roll-ups of every machine the Inbox has read, behind the store shape `useSyncExternalStore` wants. */
export class AgendaRollupStore {
  #snapshot: RollupSnapshot = NOTHING;
  readonly #listeners = new Set<() => void>();
  readonly #inFlight = new Map<DaemonId, Promise<void>>();
  readonly #generations = new Map<DaemonId, number>();

  /**
   * `client` is the half's one client (one machine per half); a reader that holds several machines' clients (a test of
   * the Inbox over machines) hands the client for each instead.
   */
  constructor(private readonly client: AgendaCall | ((daemon: DaemonConnection) => AgendaCall)) {}

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  getSnapshot = (): RollupSnapshot => this.#snapshot;

  /** Reads the machine's roll-up, once at a time per machine; a failed read keeps the last good one and settles. */
  read(daemon: DaemonConnection): Promise<void> {
    const existing = this.#inFlight.get(daemon.daemonId);
    if (existing !== undefined) return existing;
    const generation = this.#generations.get(daemon.daemonId) ?? 0;
    const began = nextReadStamp();
    const client = typeof this.client === 'function' ? this.client(daemon) : this.client;
    const promise = fetchAgendaRollup(daemon, client)
      .then(
        boards => {
          if ((this.#generations.get(daemon.daemonId) ?? 0) === generation)
            this.#hold(daemon.daemonId, boards, true, began);
        },
        () => {
          if ((this.#generations.get(daemon.daemonId) ?? 0) === generation) this.#fail(daemon.daemonId);
        },
      )
      .finally(() => {
        if (this.#inFlight.get(daemon.daemonId) === promise) this.#inFlight.delete(daemon.daemonId);
      });
    this.#inFlight.set(daemon.daemonId, promise);
    return promise;
  }

  /** Forgets one machine (unpaired or re-paired): a read still in flight for it lands nowhere. */
  clearDaemon(daemonId: DaemonId): void {
    this.#generations.set(daemonId, (this.#generations.get(daemonId) ?? 0) + 1);
    this.#inFlight.delete(daemonId);
    const { boards: held, complete: whole, failed: gone, began: started } = this.#snapshot;
    if (!held.has(daemonId) && !whole.has(daemonId) && !gone.has(daemonId)) return;
    const boards = new Map(held);
    const complete = new Set(whole);
    const failed = new Set(gone);
    const began = new Map(started);
    boards.delete(daemonId);
    complete.delete(daemonId);
    failed.delete(daemonId);
    began.delete(daemonId);
    this.#publish({ boards, complete, failed, began });
  }

  #hold(daemonId: DaemonId, held: RollupBoards, whole: boolean, started: number): void {
    const boards = new Map(this.#snapshot.boards).set(daemonId, held);
    const began = new Map(this.#snapshot.began).set(daemonId, started);
    const complete = new Set(this.#snapshot.complete);
    const failed = new Set(this.#snapshot.failed);
    if (whole) complete.add(daemonId);
    failed.delete(daemonId);
    this.#publish({ boards, complete, failed, began });
  }

  #fail(daemonId: DaemonId): void {
    if (this.#snapshot.failed.has(daemonId) && !this.#snapshot.complete.has(daemonId)) return;
    const complete = new Set(this.#snapshot.complete);
    const failed = new Set(this.#snapshot.failed).add(daemonId);
    complete.delete(daemonId);
    this.#publish({ boards: this.#snapshot.boards, complete, failed, began: this.#snapshot.began });
  }

  #publish(snapshot: RollupSnapshot): void {
    this.#snapshot = snapshot;
    for (const listener of this.#listeners) listener();
  }
}
