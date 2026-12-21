import type { HolderWatch, SessionId } from '@ferretry/kernel/contract';
import type { Instant } from '@ferretry/std';
import type { LinkedHost } from '../../../../contract/index.ts';
import { type HostList, HostRegistry, type HostStore } from '../../../../daemon/lib/hosts/registry.ts';

const NOW = '2026-12-19T08:00:00.000Z' as Instant;
const KEY = 'MCowBQYDK2VwAyEAabcdefghijklmnopqrstuvwxyz0123456789ABCDEF';
export const keyN = (n: number): string => `${KEY}${String(n).padStart(4, '0')}`;

export interface World {
  readonly registry: HostRegistry;
  /** Every audit draft, as the plain values the log would hold. */
  readonly audit: Record<string, unknown>[];
  /** The ids the registry said were revoked, in order. */
  readonly revoked: string[];
  readonly saved: () => readonly LinkedHost[];
  /** A new registry over the same store, as the daemon has after a restart. */
  readonly restarted: () => HostRegistry;
  /** Make the next writes fail (`true`) or succeed (`false`). */
  failWrites: boolean;
  failReads: boolean;
  failAudit: boolean;
  clockMs: number;
}

/** The registry over an in-memory store, with every audit row kept and every failure switchable. */
export function world(initial: readonly LinkedHost[] = []): World {
  let stored: HostList = { hosts: initial, revoked: [] };
  let ids = 0;
  const state: World = {
    audit: [],
    revoked: [],
    failWrites: false,
    failReads: false,
    failAudit: false,
    clockMs: Date.parse(NOW),
    saved: () => stored.hosts,
    restarted: () => registry(),
    registry: undefined as never,
  };
  const store: HostStore = {
    read: async () => {
      if (state.failReads) throw new Error('unreadable');
      return stored;
    },
    write: async list => {
      if (state.failWrites) throw new Error('disk full');
      stored = list;
    },
  };
  const registry = (): HostRegistry =>
    new HostRegistry({
      store,
      clock: { now: () => new Date(state.clockMs).toISOString() as Instant, nowMs: () => state.clockMs },
      newId: () => {
        ids += 1;
        return `host-${ids}`;
      },
      audit: async draft => {
        if (state.failAudit) throw new Error('log down');
        state.audit.push(draft as unknown as Record<string, unknown>);
      },
      revoked: host => void state.revoked.push(host),
    });
  (state as { registry: HostRegistry }).registry = registry();
  return state;
}

/** A value as plain JSON, so a branded string compares with the literal it holds. */
export const plain = (value: unknown): unknown => JSON.parse(JSON.stringify(value));

export interface FakeWatch extends HolderWatch {
  readonly calls: string[];
}

export function fakeWatch(session: string): FakeWatch {
  const calls: string[] = [];
  return {
    calls,
    session: session as SessionId,
    appSession: 'app',
    revoked: () => void calls.push('revoked'),
    lapsed: () => void calls.push('lapsed'),
    regranted: () => void calls.push('regranted'),
  };
}
