import { AgendaOpenPageSchema, type AgendaOpenPage, AGENDA_OPEN_SUMMARY } from '../../contract/index.ts';
/**
 * EVERY CONVERSATION'S OPEN AND PARKED ITEMS, read once per machine (docs/agenda.md § The roll-up).
 *
 * The Inbox used to list a parked (snoozed or replied) item only from a board it happened to hold, and it held the
 * boards of the 30 most recent conversations, so an older conversation's snoozed item was neither listed nor
 * counted-for. `GET /v1/agenda/open` answers every session's items in pages; this reads all the pages of a machine
 * into one map the Inbox lists from.
 *
 * IT IS READ AS LIST ROWS (`view=summary`) THROUGH A HELD READ. A row is the item without the long prose a card never
 * draws, so a lead's whole roll-up is small; each page is held on this device (the route is `keep: true`) and asked for
 * again with its etag, so a page that did not move costs a header (`304`), and the next open can draw the held rows
 * before the daemon has answered ({@link peekAgendaRollup}).
 *
 * A read that fails keeps what the last good read said and says nothing is complete, so the page never claims more
 * than it read.
 */

import type { AgendaItem } from '@ferretry/core-asks/contract';
import { peekHeld, type HeldReadInit } from '@ferretry/kernel/manifest';
import { AGENDA_READ_HEADERS, type AgendaCall, agendaHeldRead, DaemonResponseError } from './agenda-call.ts';
import { AGENDA_OPEN } from './agenda-wire.ts';
import type { DaemonConnection, DaemonId } from './machine.ts';

/** More pages than a machine could hold: a daemon that never stops saying `next` is not read forever. */
export const ROLLUP_MAX_PAGES = 200;

/** The items each session holds on one machine. */
export type RollupBoards = ReadonlyMap<string, readonly AgendaItem[]>;

/** The one read of one page: the held read and the peek must name the same key, so both are built here. */
const pageInit = (after: string | undefined): HeldReadInit => ({
  query: { view: AGENDA_OPEN_SUMMARY, ...(after === undefined ? {} : { after }) },
  headers: AGENDA_READ_HEADERS,
});

/** Reads every page of the machine's roll-up. `unchanged` says every page was the one this device already held. */
export const fetchAgendaRollup = async (
  _daemon: DaemonConnection,
  client: AgendaCall,
): Promise<{ readonly boards: RollupBoards; readonly unchanged: boolean }> => {
  const boards = new Map<string, readonly AgendaItem[]>();
  let unchanged = true;
  let after: string | undefined;
  for (let page = 0; page < ROLLUP_MAX_PAGES; page += 1) {
    const answer = await agendaHeldRead(client, AGENDA_OPEN, pageInit(after));
    unchanged &&= answer.unchanged;
    const read: AgendaOpenPage = AgendaOpenPageSchema.parse(answer.body);
    for (const session of read.sessions) boards.set(session.sessionId, session.items);
    if (read.next === undefined) return { boards, unchanged };
    after = read.next;
  }
  throw new DaemonResponseError(502, 'the roll-up did not end', undefined);
};

/** The roll-up this device holds, with when the store last saw the daemon say it. */
interface HeldRollup {
  readonly boards: RollupBoards;
  readonly savedAt: number;
}

/**
 * The roll-up this device already holds, whole and with no request: every page from the first to the last, or nothing
 * (a page that is missing, or that no longer parses, makes the rest say nothing: a part of a roll-up is never drawn as
 * the whole). `savedAt` is the oldest page's.
 */
const peekAgendaRollup = async (client: AgendaCall): Promise<HeldRollup | undefined> => {
  const boards = new Map<string, readonly AgendaItem[]>();
  let savedAt = Number.POSITIVE_INFINITY;
  let after: string | undefined;
  for (let page = 0; page < ROLLUP_MAX_PAGES; page += 1) {
    const held = await peekHeld(client, AGENDA_OPEN, pageInit(after));
    if (held === undefined) return undefined;
    const parsed = AgendaOpenPageSchema.safeParse(held.body);
    if (!parsed.success) return undefined;
    savedAt = Math.min(savedAt, held.savedAt);
    for (const session of parsed.data.sessions) boards.set(session.sessionId, session.items);
    if (parsed.data.next === undefined) return { boards, savedAt };
    after = parsed.data.next;
  }
  return undefined;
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
  /**
   * What this device held of a machine's roll-up when the page opened, until the machine answers: drawn read-only,
   * never counted, never said to be the whole (`complete` is only ever a live read).
   */
  readonly held: ReadonlyMap<DaemonId, HeldRollup>;
}

const NOTHING: RollupSnapshot = { boards: new Map(), complete: new Set(), failed: new Set(), held: new Map() };

/** The roll-ups of every machine the Inbox has read, behind the store shape `useSyncExternalStore` wants. */
export class AgendaRollupStore {
  #snapshot: RollupSnapshot = NOTHING;
  readonly #listeners = new Set<() => void>();
  readonly #inFlight = new Map<DaemonId, Promise<void>>();
  readonly #generations = new Map<DaemonId, number>();
  /** Machines whose held roll-up was already looked for: it is looked for once, at the first read. */
  readonly #peeked = new Set<DaemonId>();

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
    const client = typeof this.client === 'function' ? this.client(daemon) : this.client;
    this.#paint(daemon.daemonId, client, generation);
    const promise = fetchAgendaRollup(daemon, client)
      .then(
        ({ boards, unchanged }) => {
          if ((this.#generations.get(daemon.daemonId) ?? 0) !== generation) return;
          // Every page answered `304` and a live read of this machine is already held (so there is no failure to clear and
          // no held rows to retire): what is held is what the daemon says, so nothing is replaced and nothing re-renders.
          if (unchanged && this.#snapshot.complete.has(daemon.daemonId)) return;
          this.#hold(daemon.daemonId, boards);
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

  /**
   * Looks at what this device holds of a LOCKED machine's roll-up and asks the machine nothing: its reads would only wait
   * for the unlock. What is found draws read-only (`held`); the live read that follows the unlock replaces it.
   */
  peek(daemon: DaemonConnection, client: AgendaCall): void {
    this.#paint(daemon.daemonId, client, this.#generations.get(daemon.daemonId) ?? 0);
  }

  /** Forgets one machine (unpaired or re-paired): a read still in flight for it lands nowhere. */
  clearDaemon(daemonId: DaemonId): void {
    this.#generations.set(daemonId, (this.#generations.get(daemonId) ?? 0) + 1);
    this.#inFlight.delete(daemonId);
    this.#peeked.delete(daemonId);
    const { boards: held, complete: whole, failed: gone, held: kept } = this.#snapshot;
    if (!held.has(daemonId) && !whole.has(daemonId) && !gone.has(daemonId) && !kept.has(daemonId)) return;
    const boards = new Map(held);
    const complete = new Set(whole);
    const failed = new Set(gone);
    const heldRollups = new Map(kept);
    boards.delete(daemonId);
    complete.delete(daemonId);
    failed.delete(daemonId);
    heldRollups.delete(daemonId);
    this.#publish({ boards, complete, failed, held: heldRollups });
  }

  /**
   * Looks for the roll-up this device holds of the machine, once, and publishes it unless the machine has answered by
   * then. It is a look at the device's own store: it waits on no request, and what it finds is never the live read.
   */
  #paint(daemonId: DaemonId, client: AgendaCall, generation: number): void {
    if (this.#peeked.has(daemonId)) return;
    this.#peeked.add(daemonId);
    // A look never rejects: the held read swallows a store that cannot be read, and a page that does not parse is a miss.
    void peekAgendaRollup(client).then(found => {
      if (found === undefined || (this.#generations.get(daemonId) ?? 0) !== generation) return;
      if (this.#snapshot.boards.has(daemonId)) return;
      this.#publish({ ...this.#snapshot, held: new Map(this.#snapshot.held).set(daemonId, found) });
    });
  }

  #hold(daemonId: DaemonId, held: RollupBoards): void {
    const boards = new Map(this.#snapshot.boards).set(daemonId, held);
    const complete = new Set(this.#snapshot.complete).add(daemonId);
    const failed = new Set(this.#snapshot.failed);
    failed.delete(daemonId);
    const heldRollups = new Map(this.#snapshot.held);
    heldRollups.delete(daemonId);
    this.#publish({ boards, complete, failed, held: heldRollups });
  }

  #fail(daemonId: DaemonId): void {
    if (this.#snapshot.failed.has(daemonId) && !this.#snapshot.complete.has(daemonId)) return;
    const complete = new Set(this.#snapshot.complete);
    const failed = new Set(this.#snapshot.failed).add(daemonId);
    complete.delete(daemonId);
    this.#publish({ boards: this.#snapshot.boards, complete, failed, held: this.#snapshot.held });
  }

  #publish(snapshot: RollupSnapshot): void {
    this.#snapshot = snapshot;
    for (const listener of this.#listeners) listener();
  }
}
