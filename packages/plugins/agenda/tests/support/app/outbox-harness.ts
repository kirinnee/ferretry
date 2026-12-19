/**
 * A HAND-DRIVEN AGENDA OUTBOX for the outbox suites: a scripted sender that answers one entry at a time, a timer list a test
 * fires by hand (backoff is read, never waited for), a fixed clock and a counting request id. Nothing here touches a network.
 */

import {
  AgendaOutbox,
  type AgendaOutboxBackend,
  type AgendaOutboxEntry,
  type AgendaOutboxOptions,
  type AgendaOutboxSubmit,
  MemoryAgendaOutboxBackend,
} from '../../../app/features/outbox/agenda-outbox.ts';

/** What the daemon does with one try: an answer, or a refusal/failure it throws. */
type Behaviour = (entry: AgendaOutboxEntry, signal: AbortSignal | undefined) => Promise<unknown> | unknown;

interface SentTry {
  readonly id: string;
  readonly body: unknown;
  readonly signal: AbortSignal | undefined;
}

interface TimerSlot {
  readonly run: () => void;
  readonly ms: number;
  cleared: boolean;
  fired: boolean;
}

/** An error the way the shell's client throws a daemon's refusal. */
export const refusal = (status: number, code?: string, message = `refused ${status}`): Error =>
  Object.assign(new Error(message), { status, ...(code === undefined ? {} : { code }) });

/** Lets every pending promise step run. */
export const flush = async (turns = 8): Promise<void> => {
  for (let turn = 0; turn < turns; turn += 1) await new Promise(resolve => setTimeout(resolve, 0));
};

export interface OutboxHarness {
  readonly outbox: AgendaOutbox;
  readonly backend: AgendaOutboxBackend;
  readonly tries: SentTry[];
  readonly timers: TimerSlot[];
  /** The behaviours the next tries take, in order; a try past the end answers `{ ok: true }`. */
  readonly script: Behaviour[];
  readonly acknowledged: { readonly entry: AgendaOutboxEntry; readonly answer: unknown }[];
  /** Whether the machine can be dialled at all. */
  reachable: boolean;
  /** When set, only this machine can be dialled. */
  only: string | undefined;
  /** Fires the first live timer of this delay (or the first of all). Returns whether one fired. */
  fire(ms?: number): boolean;
  /** The live timers' delays. */
  live(): number[];
}

export const outboxHarness = (
  over: Partial<AgendaOutboxOptions> & { readonly backend?: AgendaOutboxBackend } = {},
): OutboxHarness => {
  const tries: SentTry[] = [];
  const timers: TimerSlot[] = [];
  const script: Behaviour[] = [];
  const acknowledged: { entry: AgendaOutboxEntry; answer: unknown }[] = [];
  const backend = over.backend ?? new MemoryAgendaOutboxBackend();
  let counter = 0;
  const state: { reachable: boolean; only: string | undefined } = { reachable: true, only: undefined };
  const outbox = new AgendaOutbox({
    backend,
    resolve: daemonId =>
      state.reachable && (state.only === undefined || state.only === daemonId)
        ? {
            send: async (entry, signal) => {
              tries.push({ id: entry.id, body: entry.request.body, signal });
              const behave = script.shift();
              return behave === undefined ? { ok: true } : await behave(entry, signal);
            },
          }
        : null,
    mintId: () => {
      counter += 1;
      return `req-${counter}`;
    },
    now: () => 1_000,
    random: () => 1,
    locks: null,
    setTimer: (run, ms) => {
      const slot: TimerSlot = { run, ms, cleared: false, fired: false };
      timers.push(slot);
      return slot;
    },
    clearTimer: handle => {
      (handle as TimerSlot).cleared = true;
    },
    onAcknowledged: (entry, answer) => void acknowledged.push({ entry, answer }),
    ...over,
  });
  return {
    outbox,
    backend,
    tries,
    timers,
    script,
    acknowledged,
    get reachable() {
      return state.reachable;
    },
    get only() {
      return state.only;
    },
    set only(value: string | undefined) {
      state.only = value;
    },
    set reachable(value: boolean) {
      state.reachable = value;
    },
    fire(ms) {
      const slot = timers.find(each => !each.cleared && !each.fired && (ms === undefined || each.ms === ms));
      if (slot === undefined) return false;
      slot.fired = true;
      slot.run();
      return true;
    },
    live: () => timers.filter(each => !each.cleared && !each.fired).map(each => each.ms),
  };
};

/** One answer to a ferret's agenda, as a card would submit it. */
export const answer = (over: Partial<AgendaOutboxSubmit> = {}): AgendaOutboxSubmit => ({
  daemonId: 'daemon-a',
  ferretId: 'ferret-1',
  itemId: 'A1',
  request: { route: 'act', body: { action: 'dismiss', id: 'A1' } },
  ...over,
});

/** An entry as a previous page left it in the store. */
export const stored = (id: string, over: Partial<AgendaOutboxEntry> = {}): AgendaOutboxEntry => ({
  format: 1,
  id,
  daemonId: 'daemon-a',
  ferretId: 'ferret-1',
  itemId: 'A1',
  request: { route: 'act', body: { action: 'dismiss', id: 'A1' } },
  createdAt: '2026-12-09T10:00:00.000Z',
  seq: 1,
  ...over,
});
