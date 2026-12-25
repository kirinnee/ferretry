/**
 * THE FERRETS THE NOTIFICATION WATCH WATCHES, for the one machine this half's client reaches: Ferrets' list
 * (`GET /v1/ferrets`, a held read) as views, read on demand and again when Ferrets says a ferret changed. The reads are
 * coalesced (`ListRefresh`), so a burst of changes is one read. A list that could not be read keeps the last good one and says
 * so: a failed list is never "no ferrets".
 */

import { type AgendaCall, agendaHeldRead } from './agenda-call.ts';
import { FERRETS_LIST } from './agenda-wire.ts';
import { type FerretView, ferretViews } from './ferret-view.ts';
import type { DaemonConnection, DaemonId } from './machine.ts';
import { ListRefresh, type ListRefreshEnvironment, browserListRefreshEnvironment } from '../shell.ts';

/** One machine's ferrets: `null` until the first list read answers. */
interface FleetMachine {
  readonly sessions: readonly FerretView[] | null;
  /** The latest list read failed: `sessions` then holds the last good list (or nothing). */
  readonly listFailed?: boolean;
}

export interface FleetSnapshot {
  readonly daemons: ReadonlyMap<DaemonId, FleetMachine>;
}

/** How soon a change is read again: quick enough to feel live, slow enough that a burst is one read. */
const FERRET_REFRESH_MIN_MS = 1_000;

export class AgendaFerretStore {
  readonly #listeners = new Set<() => void>();
  readonly #list: ListRefresh<void>;
  #rows: readonly FerretView[] | null = null;
  #listFailed = false;
  #snapshot: FleetSnapshot;

  constructor(
    private readonly client: AgendaCall,
    private readonly connection: DaemonConnection,
    environment: ListRefreshEnvironment = browserListRefreshEnvironment,
    minMs = FERRET_REFRESH_MIN_MS,
  ) {
    this.#snapshot = this.#build();
    this.#list = new ListRefresh(() => this.#readList(), environment, minMs);
  }

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    if (this.#rows === null) void this.refresh().catch(() => undefined);
    return () => this.#listeners.delete(listener);
  };

  getSnapshot = (): FleetSnapshot => this.#snapshot;

  /** Reads Ferrets' list (at most once per `minMs`, {@link FERRET_REFRESH_MIN_MS} unless the reader asks for less). */
  refresh(): Promise<void> {
    return this.#list.request();
  }

  /** A ferret was started, renamed or stopped: its list row moved. */
  ferretChanged(): void {
    void this.#list.invalidate().catch(() => undefined);
  }

  stop(): void {
    this.#list.stop();
  }

  async #readList(): Promise<void> {
    try {
      this.#rows = ferretViews((await agendaHeldRead(this.client, FERRETS_LIST)).body);
      this.#listFailed = false;
    } catch {
      this.#listFailed = true;
      this.#rows ??= [];
    }
    this.#snapshot = this.#build();
    for (const listener of this.#listeners) listener();
  }

  #build(): FleetSnapshot {
    return {
      daemons: new Map([
        [this.connection.daemonId, { sessions: this.#rows, ...(this.#listFailed ? { listFailed: true } : {}) }],
      ]),
    };
  }
}
