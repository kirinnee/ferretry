/**
 * THE LAST ROUND TRIP THIS BROWSER MEASURED TO EACH MACHINE, kept across reloads: a reload is when a direct dial needs it
 * most (the page has no session yet, and a slow link answers its first hello after several round trips).
 *
 * One number per machine — the newest answered ping — with no address, no key and no time in it. Browser storage is a
 * cache any page on the origin can write, so a value that is not a plausible number of milliseconds reads as unknown, and
 * the deadlines it feeds are capped regardless (`keepalive-timing.ts`). Never sent anywhere.
 */
import { type KeyValueStore, readRecord, writeRecord } from '@ferretry/app';
import { z } from 'zod';

/** The sole browser-storage key for the per-machine round trips. */
export const MACHINE_RTT_KEY = 'fy-machine-rtt';
/** How many machines are remembered; the oldest is forgotten first. */
export const MACHINE_RTT_LIMIT = 32;
/** A round trip beyond this is a stalled page or a lie, not a link: it is never kept. */
const RTT_PLAUSIBLE_MAX_MS = 60_000;

const StoredSchema = z.record(z.string(), z.number().finite().nonnegative().max(RTT_PLAUSIBLE_MAX_MS));

export interface MachineRtt {
  /** The last round trip to this machine, in ms, or `undefined` when none was ever measured. */
  last(daemonId: string): number | undefined;
  /** Keeps a freshly measured round trip as this machine's last. */
  record(daemonId: string, ms: number): void;
}

export class MachineRttLog implements MachineRtt {
  /** Insertion order is age: a machine that is measured again moves to the end. */
  readonly #byMachine: Map<string, number>;
  /** What storage holds: a ping every 5 s must not write every 5 s, so storage is only rewritten on a real change. */
  readonly #stored: Map<string, number>;

  constructor(private readonly storage: KeyValueStore | null) {
    this.#byMachine = new Map(Object.entries(readRecord(storage, MACHINE_RTT_KEY, StoredSchema) ?? {}));
    this.#stored = new Map(this.#byMachine);
  }

  last(daemonId: string): number | undefined {
    return this.#byMachine.get(daemonId);
  }

  record(daemonId: string, ms: number): void {
    if (!Number.isFinite(ms) || ms < 0 || ms > RTT_PLAUSIBLE_MAX_MS) return;
    const rounded = Math.round(ms);
    this.#byMachine.delete(daemonId);
    this.#byMachine.set(daemonId, rounded);
    for (const oldest of [...this.#byMachine.keys()].slice(0, Math.max(0, this.#byMachine.size - MACHINE_RTT_LIMIT)))
      this.#byMachine.delete(oldest);
    const held = this.#stored.get(daemonId);
    if (held !== undefined && Math.abs(held - rounded) <= Math.max(100, held / 4)) return;
    this.#stored.set(daemonId, rounded);
    writeRecord(this.storage, MACHINE_RTT_KEY, Object.fromEntries(this.#byMachine));
  }
}

/** This page's log over `localStorage`, or over nothing where the browser refuses it (the log then lives in memory). */
export const browserMachineRtt = (): MachineRttLog => {
  let storage: KeyValueStore | null = null;
  try {
    const candidate = (globalThis as { localStorage?: KeyValueStore }).localStorage;
    storage = candidate === undefined || candidate === null ? null : candidate;
  } catch {
    storage = null;
  }
  return new MachineRttLog(storage);
};
