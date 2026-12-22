/** One daemon's account-quota feed, polled once however many rows and composers read it. */
import { useEffect, useSyncExternalStore } from 'react';
import { type UsageFeedView, UsageFeedViewSchema } from '../../contract/index.ts';
import { browserClock, type UsageClient } from '../shell.ts';
import type { Quota } from '../shell/quota-readout.tsx';

/** Quota moves over minutes and the daemon caches the upstream feed: two minutes old is still the right meter. */
export const USAGE_POLL_MS = 120_000;

export interface UsageSlice {
  /** `null` until a read succeeds: "not read yet" is not "no accounts". */
  readonly feed: UsageFeedView | null;
  readonly status: 'idle' | 'loading' | 'ready' | 'error';
  readonly error: string | null;
}

/** What a ferret's own monitor stamped on its state; it wins over the feed, which fills in the rest. */
export interface StampedUsage {
  readonly usageAuthOk?: boolean;
  readonly usage5hPercent?: number;
  readonly usageWeeklyPercent?: number;
  readonly usageAtLimit?: boolean;
  readonly usage5hResetAt?: number;
  readonly usageWeeklyResetAt?: number;
}

export interface DaemonUsagePort {
  usage(): Promise<unknown>;
}
export const daemonUsagePort = (client: UsageClient): DaemonUsagePort => ({
  usage: async () => await client.call('GET /v1/usage'),
});

const IDLE: UsageSlice = { feed: null, status: 'idle', error: null };
const documentHidden = (): boolean => typeof document !== 'undefined' && document.hidden;

const stamped = (s: StampedUsage): Quota | null =>
  s.usageAuthOk === undefined &&
  s.usage5hPercent === undefined &&
  s.usageWeeklyPercent === undefined &&
  s.usageAtLimit === undefined
    ? null
    : {
        fiveHourPercent: s.usage5hPercent,
        weeklyPercent: s.usageWeeklyPercent,
        fiveHourResetAt: s.usage5hResetAt,
        weeklyResetAt: s.usageWeeklyResetAt,
        atLimit: s.usageAtLimit,
        authOk: s.usageAuthOk,
      };

export class DaemonUsageStore {
  readonly #port: DaemonUsagePort;
  readonly #pollMs: number;
  readonly #isHidden: () => boolean;
  readonly #listeners = new Set<() => void>();
  #slice: UsageSlice = IDLE;
  #accounts = new Map<string, Quota>();
  #reading: Promise<boolean> | undefined;
  /** Bumped by `clear`: a read that started before it publishes nothing. */
  #epoch = 0;
  #watchers = 0;
  #stop: (() => void) | undefined;

  constructor(port: DaemonUsagePort, options: { readonly pollMs?: number; readonly isHidden?: () => boolean } = {}) {
    this.#port = port;
    this.#pollMs = options.pollMs ?? USAGE_POLL_MS;
    this.#isHidden = options.isHidden ?? documentHidden;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  };
  getSnapshot = (): UsageSlice => this.#slice;

  /** The quota of a login's feed row, or `null` ("no data", never zero) when the feed does not name it. */
  quotaFor(agent: string | undefined, state: StampedUsage = {}): Quota | null {
    return stamped(state) ?? (agent === undefined ? undefined : this.#accounts.get(agent)) ?? null;
  }

  /** Never rejects. A failed or unreadable answer keeps the last good feed: unreachable is not "no quota". */
  refresh(): Promise<boolean> {
    this.#reading ??= this.#read().finally(() => {
      this.#reading = undefined;
    });
    return this.#reading;
  }

  async #read(): Promise<boolean> {
    const epoch = this.#epoch;
    this.#set({ status: 'loading' });
    try {
      const parsed = UsageFeedViewSchema.safeParse(await this.#port.usage());
      if (epoch !== this.#epoch) return false;
      if (!parsed.success) {
        this.#set({ status: 'error', error: 'the daemon returned an account feed this client cannot read' });
        return false;
      }
      this.#accounts = new Map(
        parsed.data.accounts.map(({ agent, balance, spendUsd, ...quota }) => [
          agent,
          { ...quota, ...(balance === undefined ? {} : { balance }), ...(spendUsd === undefined ? {} : { spendUsd }) },
        ]),
      );
      this.#set({ feed: parsed.data, status: 'ready', error: null });
      return true;
    } catch (reason) {
      if (epoch === this.#epoch)
        this.#set({ status: 'error', error: reason instanceof Error ? reason.message : String(reason) });
      return false;
    }
  }

  /** Joins the one shared poll; the first reader reads at once, the last one out stops the timer. */
  watch(): () => void {
    if (this.#watchers++ === 0) {
      void this.refresh();
      const tick = (): void => {
        if (!this.#isHidden()) void this.refresh();
      };
      this.#stop = browserClock.every(tick, this.#pollMs);
    } else if (this.#slice.status === 'idle') void this.refresh();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      if (--this.#watchers === 0) this.#stop?.();
    };
  }

  /** Forgets everything read: an unpaired machine's usage does not stay in this browser. */
  clear(): void {
    this.#epoch += 1;
    this.#accounts = new Map();
    this.#slice = IDLE;
    for (const listener of this.#listeners) listener();
  }

  #set(patch: Partial<UsageSlice>): void {
    this.#slice = { ...this.#slice, ...patch };
    for (const listener of this.#listeners) listener();
  }
}

/** Joins the store's poll while mounted and answers its slice. */
export const useUsage = (store: DaemonUsageStore): UsageSlice => {
  useEffect(() => store.watch(), [store]);
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
};
