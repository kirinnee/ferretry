/**
 * THE DEVICE'S AGENDA, over every machine (shell contract S2, m9): ONE ask store and ONE answer outbox shared by every
 * machine's runtime, each call routed to the client of the machine it is for. A machine's pages, its panels, the nav
 * badge and the device views read the same store, so an answer still on its way survives a navigation from the Agenda to
 * an ask's page, and each machine is read once, whichever view asks.
 *
 * One fleet is made per app half (`../index.ts`) and handed to its views and its device view by construction; it keeps
 * no state beyond that per-half holder (a WeakMap keyed by it, one per bundle).
 */

import { type AgendaCall, DaemonResponseError } from './agenda-call.ts';
import { type AgendaRuntime, createAgendaRuntime, type RuntimeClient } from './agenda-runtime.ts';
import { AgendaAnswers } from './ask-answers.ts';
import { AskStore } from './ask-store.ts';
import { watchLeaving, watchOnline } from '../features/outbox/agenda-outbox-triggers.ts';
import type { DaemonId } from './machine.ts';

/** What a call to a machine this device holds no client for answers. */
const UNREACHABLE: AgendaCall = {
  call: async () => {
    throw new DaemonResponseError(0, 'This machine is not reachable from this device right now.');
  },
};

export class AgendaFleet {
  readonly #clients = new Map<DaemonId, AgendaCall>();
  readonly #runtimes = new WeakMap<object, AgendaRuntime>();
  readonly #refreshers = new Map<DaemonId, () => void>();
  /**
   * The BACKGROUND client of each machine, offered by the outbox host (`features/outbox`): a call through it to a locked
   * machine waits for the unlock and never raises a prompt. It carries an answer only while no page has made the
   * machine's ordinary client, so a reload's queued answers go out with no Agenda page open.
   */
  readonly #background = new Map<DaemonId, AgendaCall>();
  /** Every machine's ask lists. */
  readonly store = new AskStore();
  /** Every answer this device gives, kept on it until the machine has it. */
  readonly answers: AgendaAnswers;

  constructor() {
    this.answers = new AgendaAnswers(
      this.store,
      daemon => this.#clients.get(daemon) ?? this.#background.get(daemon) ?? UNREACHABLE,
      daemon => this.#refreshers.get(daemon)?.(),
    );
    // The answers a previous page left in the outbox are tried now, and again whenever the browser says it is online.
    void this.answers.start();
    watchOnline(this.answers.outbox);
    watchLeaving(this.answers.outbox);
  }

  /**
   * The ONE runtime of a machine's client: its pages, its panels and the device view share it. The shell hands the same
   * client object for the connection's life, so a reconnect keeps the runtime; a new client for the same machine (it was
   * paired again) takes over its calls, and that machine's old lists are dropped.
   */
  runtimeOf(client: RuntimeClient): AgendaRuntime {
    const known = this.#runtimes.get(client);
    if (known !== undefined) return known;
    const runtime = createAgendaRuntime(client, this.store, this.answers);
    this.#runtimes.set(client, runtime);
    const id = runtime.connection.daemonId;
    // A new client for a machine already known is a new pairing: what the old one read is not this one's.
    if (this.#clients.has(id)) this.store.clearDaemon(id);
    this.#clients.set(id, client);
    this.#refreshers.set(id, runtime.refresh);
    return runtime;
  }

  /** Offers the background client of a machine and sends what waits for it now. Returns the way to take it back. */
  offerBackground(daemon: DaemonId, client: AgendaCall): () => void {
    this.#background.set(daemon, client);
    void this.answers.outbox.drainDaemon(daemon);
    return () => {
      if (this.#background.get(daemon) === client) this.#background.delete(daemon);
    };
  }

  /** The client of ONE machine this device holds, or `undefined` for one it does not (never another machine's). */
  clientOf(daemon: DaemonId): AgendaCall | undefined {
    return this.#clients.get(daemon);
  }
}

/** The fleet held for a holder object (the half's own), made on first use. */
const FLEETS = new WeakMap<object, AgendaFleet>();
export const fleetIn = (holder: object): AgendaFleet => {
  const known = FLEETS.get(holder);
  if (known !== undefined) return known;
  const fleet = new AgendaFleet();
  FLEETS.set(holder, fleet);
  return fleet;
};
