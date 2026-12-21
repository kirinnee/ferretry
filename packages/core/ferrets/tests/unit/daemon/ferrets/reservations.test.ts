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

describe('listing the reservations of a request-id prefix', () => {
  const rowsOf = (...rows: { caller: string; request_id: string; digest: string; result: string }[]) =>
    workerReservations(dbOf({ read: () => ({ ok: true, value: rows }) as never }));

  it('should answer each request id of the principal with its ferret, digest and whether its ferret ever had a record', async () => {
    const store = rowsOf(
      { caller: 'plugin:board', request_id: 'work:F1:1', digest: 'd1', result: stored },
      { caller: 'plugin:board', request_id: 'work:F2:1', digest: 'd2', result: stored },
      { caller: 'plugin:board\u0000spawned', request_id: 'work:F2:1', digest: 'spawned', result: '{}' },
    );

    const listed = await store.list('plugin:board', 'work:');

    expect(listed).toEqual({
      ok: true,
      value: [
        { requestId: 'work:F1:1', ferret: FERRET, digest: 'd1', spawned: false },
        { requestId: 'work:F2:1', ferret: FERRET, digest: 'd2', spawned: true },
      ],
    });
  });

  it('should leave out a row whose stored result is not one of ours (the bind and spawned marks are rows too)', async () => {
    const store = rowsOf(
      { caller: 'plugin:board', request_id: 'work:F1:1', digest: 'd', result: 'not json' },
      { caller: 'plugin:board\u0000bind', request_id: 'work:F3:1', digest: 'd', result: '{}' },
    );

    expect(await store.list('plugin:board', 'work:')).toEqual({ ok: true, value: [] });
  });

  it('should ask for a LITERAL prefix: a LIKE wildcard in it is escaped, and it reads only the principal and its spawned marks', async () => {
    const asked: { sql: string; params: readonly unknown[] }[] = [];
    const db = {
      read: async (sql: string, params: readonly unknown[]) => {
        asked.push({ sql, params });
        return { ok: true, value: [] };
      },
    } as unknown as WorkerDb;

    await workerReservations(db).list('plugin:board', 'work_%\\');

    expect(asked).toHaveLength(1);
    expect(asked[0]?.params).toEqual(['plugin:board', 'plugin:board\u0000spawned', 'work\\_\\%\\\\%']);
    expect(asked[0]?.sql).toContain("ESCAPE '\\'");
  });

  it('should answer a failure, never an empty list, when the read failed', async () => {
    const store = workerReservations(dbOf({ read: () => down as never }));

    const listed = await store.list('p', 'work:');

    expect(!listed.ok && listed.error.code).toBe('failed');
  });
});

describe('the lazy reservations', () => {
  it('should answer "try again" for every call when the database cannot be opened', async () => {
    const lazy = lazyReservations({ workers: {} as never, url: new URL('file:///none'), clock: {} as never });

    const reserved = await lazy.reserve('p', 'r', 'd', () => FERRET);
    const peeked = await lazy.peek('p', 'r');
    const bound = await lazy.bind('p', 'r', 'd');
    const marked = await lazy.markSpawned('p', 'r');
    const listed = await lazy.list('p', 'work:');

    expect([reserved, peeked, bound, marked, listed].map(each => !each.ok && each.error.code)).toEqual([
      'failed',
      'failed',
      'failed',
      'failed',
      'failed',
    ]);
    await lazy.stop();
  });
});
