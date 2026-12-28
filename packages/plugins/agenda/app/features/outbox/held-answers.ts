/**
 * THE ANSWERS THAT WAIT A FEW SECONDS FOR AN UNDO (owner, 27 Dec 2026: "not needed == dismissed", no question asked). Such an answer is on
 * this device at once, like every other, but its row says the instant before which it is not sent. Until then the machine and its ferret
 * have not heard of it, so an Undo is a real one: the row is simply taken away.
 *
 * It waits only while a person can still press Undo: once the page is hidden, left or closed ({@link HeldAnswers.letGo}) it is sent at once,
 * and a row an ended page left behind goes when its instant has come. It holds up no other answer to the same ferret.
 */

import type { AgendaOutboxEntry } from './agenda-outbox.ts';

/** No row waits longer than this, whatever it says: a device clock that was set back must not keep an answer for hours. */
const LONGEST_HOLD_MS = 60_000;

interface HeldPorts {
  readonly now: () => number;
  readonly setTimer: (run: () => void, ms: number) => unknown;
  readonly clearTimer: (handle: unknown) => void;
  /** Sends what waits for this answer's ferret, this answer with it. */
  readonly send: (entry: AgendaOutboxEntry) => void;
}

export class HeldAnswers {
  readonly #timers = new Map<string, { readonly entry: AgendaOutboxEntry; readonly handle: unknown }>();
  /** The rows whose wait is over, whatever their instant says. */
  readonly #over = new Set<string>();

  constructor(private readonly ports: HeldPorts) {}

  #left(entry: AgendaOutboxEntry): number {
    if (entry.notBefore === undefined || this.#over.has(entry.id)) return 0;
    const left = Date.parse(entry.notBefore) - this.ports.now();
    return left > 0 && left <= LONGEST_HOLD_MS ? left : 0;
  }

  /** Whether this answer is not to be sent yet. */
  holds(entry: AgendaOutboxEntry): boolean {
    return this.#left(entry) > 0;
  }

  /** Sees to it that a waiting answer goes by itself when its time has come. */
  watch(entry: AgendaOutboxEntry): void {
    const left = this.#left(entry);
    if (left === 0 || this.#timers.has(entry.id)) return;
    this.#timers.set(entry.id, { entry, handle: this.ports.setTimer(() => this.#go(entry), left) });
  }

  #go(entry: AgendaOutboxEntry): void {
    this.forget(entry.id);
    this.#over.add(entry.id);
    this.ports.send(entry);
  }

  /** Nobody can press Undo any more: every waiting answer is sent now. */
  letGo(): void {
    for (const { entry } of [...this.#timers.values()]) this.#go(entry);
  }

  /** The answer is over, or taken back: its timer ends. */
  forget(id: string): void {
    const timer = this.#timers.get(id);
    if (timer !== undefined) this.ports.clearTimer(timer.handle);
    this.#timers.delete(id);
    this.#over.delete(id);
  }

  stop(): void {
    for (const id of [...this.#timers.keys()]) this.forget(id);
  }
}
