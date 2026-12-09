import { describe, expect, it } from 'bun:test';
import type { DbResult, WorkerDb } from '@ferretry/kernel/worker-db';
import { ferretId } from '../../../../contract/testing/index.ts';
import { lazyReservations, workerReservations } from '../../../../daemon/lib/ferrets/reservations.ts';

/** The reservation store over a worker-db that answers what each test says: the rows, the conflicts and the failures. */
const FERRET = ferretId('f1');
const stored = JSON.stringify({ ferret: FERRET });
const down = { ok: false, error: { kind: 'failed', message: 'down' } } as const;
const conflict = { ok: false, error: { kind: 'conflict' } } as const;

const dbOf = (parts: { mutate?: () => DbResult<unknown>; read?: () => DbResult<unknown> }): WorkerDb =>
  ({
    mutate: async () => parts.mutate?.() ?? { ok: true, value: { result: stored } },
    read: async () => parts.read?.() ?? { ok: true, value: [] },
  }) as unknown as WorkerDb;

describe('the reservation store over worker-db', () => {
  it('should answer a conflict as digest-mismatch and any other failure as "try again"', async () => {
    const mismatch = workerReservations(dbOf({ mutate: () => conflict as never }));
    const failed = workerReservations(dbOf({ mutate: () => down as never }));

    expect((await mismatch.reserve('p', 'r', 'd', () => FERRET)).ok).toBe(false);
    expect(await mismatch.bind('p', 'r', 'd')).toEqual({ ok: false, error: { code: 'digest-mismatch' } });
    const retry = await failed.bind('p', 'r', 'd');
    expect(!retry.ok && retry.error.code).toBe('failed');
    const unmarked = await failed.markSpawned('p', 'r');
    expect(!unmarked.ok && unmarked.error.code).toBe('failed');
  });

  it('should treat a stored result that is not one of ours as "try again" and as no reservation', async () => {
    const corrupt = { ok: true, value: { result: 'not json' } };
    const store = workerReservations(
      dbOf({
        mutate: () => corrupt as never,
        read: () => ({ ok: true, value: [{ caller: 'p', digest: 'd', result: 'not json' }] }) as never,
      }),
    );

    const reserved = await store.reserve('p', 'r', 'd', () => FERRET);
    expect(!reserved.ok && reserved.error.code).toBe('failed');
    expect(await store.peek('p', 'r')).toEqual({ ok: true, value: undefined });
  });

  it('should fail a peek whose read failed', async () => {
    const store = workerReservations(dbOf({ read: () => down as never }));

    const peeked = await store.peek('p', 'r');

    expect(!peeked.ok && peeked.error.code).toBe('failed');
  });
});

describe('the lazy reservations', () => {
  it('should answer "try again" for every call when the database cannot be opened', async () => {
    const lazy = lazyReservations({ workers: {} as never, url: new URL('file:///none'), clock: {} as never });

    const reserved = await lazy.reserve('p', 'r', 'd', () => FERRET);
    const peeked = await lazy.peek('p', 'r');
    const bound = await lazy.bind('p', 'r', 'd');
    const marked = await lazy.markSpawned('p', 'r');

    expect([reserved, peeked, bound, marked].map(each => !each.ok && each.error.code)).toEqual([
      'failed',
      'failed',
      'failed',
      'failed',
    ]);
    await lazy.stop();
  });
});
