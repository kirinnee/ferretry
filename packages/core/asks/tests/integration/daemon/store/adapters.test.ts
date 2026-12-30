import { afterAll, describe, expect, test } from 'bun:test';
import { type DbFailure, StoreDamagedError, type SnapshotWorkerDb, requestDigest } from '@ferretry/kernel/worker-db';
import { err } from '@ferretry/std';
import { AskConflictError } from '../../../../contract/v2/index.ts';
import { AsksStore } from '../../../../daemon/adapters/store/asks-store.ts';
import { AskUnavailableError, unwrap } from '../../../../daemon/lib/store/ports.ts';
import { lazyDb } from '../../../../daemon/adapters/store/lazy-db.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';

const rigs: AsksRig[] = [];
afterAll(async () => {
  for (const rig of rigs) await rig.dispose();
});
const fresh = async () => {
  const rig = await asksRig();
  rigs.push(rig);
  return rig;
};

describe('the asks store over a real worker', () => {
  test('ids and barriers only grow, a request is seen after it commits, and rows read back by their plans', async () => {
    const rig = await fresh();
    const store = rig.store();
    expect(await store.version()).toBe(0);
    const [a, b] = [await store.nextId(), await store.nextId()];
    expect(b).toBe(a + 1);
    const [x, y] = [await store.barrier(), await store.barrier()];
    expect(y).toBe(x + 1);
    const ref = await rig
      .service()
      .view('plugin-a')
      .raise(
        { kind: 'notice', title: 't', why: 'w', raisedBy: 'daemon', tabs: [{ name: 'T', body: 'b' }] },
        { requestId: 'r1', raiseKey: 'k1' },
      );
    expect((await store.seen('plugin-a', 'r1'))?.result).toBe(JSON.stringify({ ask: ref }));
    expect(await store.seen('plugin-a', 'nope')).toBeUndefined();
    expect((await store.ask(Number(ref.slice(1))))?.raise_key).toBe('k1');
    expect(await store.ask(9_999)).toBeUndefined();
    expect((await store.keyed('plugin-a', 'k1'))?.id).toBe(Number(ref.slice(1)));
    expect(await store.keyed('plugin-b', 'k1')).toBeUndefined();
    expect(await store.rows({ sql: 'SELECT id FROM asks LIMIT ?', params: [5] })).toHaveLength(1);
    expect(await store.one({ sql: 'SELECT id FROM asks WHERE id = ?', params: [Number(ref.slice(1))] })).toBeDefined();
    expect(await store.version()).toBeGreaterThan(0);
  });

  test('another payload under a used request id is the contract’s conflict', async () => {
    const rig = await fresh();
    const store = rig.store();
    const stamp = (digest: string) => ({
      request: { caller: 'c', requestId: 'same', digest, result: '{}' },
      statements: [],
    });
    unwrap(await store.commit(stamp(requestDigest('one'))));
    expect(unwrap(await store.commit(stamp(requestDigest('one')))).replayed).toBe(true);
    const clash = await store.commit(stamp(requestDigest('two')));
    expect(() => unwrap(clash)).toThrow(AskConflictError);
  });
});

describe('every way the database can fail says so in words', () => {
  const sentence = (failure: DbFailure): string => {
    try {
      unwrap(err(failure));
    } catch (error) {
      expect(error).toBeInstanceOf(AskUnavailableError);
      return (error as Error).message;
    }
    return '';
  };

  test('a timeout, a busy queue and a worker that is down are "try again"; a failure and a damaged file name their cause', () => {
    expect(sentence({ kind: 'timeout' })).toContain('did not answer (timeout)');
    expect(sentence({ kind: 'busy' })).toContain('did not answer (busy)');
    expect(sentence({ kind: 'failed', message: 'disk full' })).toContain('failed: disk full');
    expect(
      sentence({
        kind: 'damaged',
        damage: { file: 'asks.sqlite', reason: 'schema', sentence: 'asks.sqlite was not built from this schema' },
      }),
    ).toContain('asks.sqlite was not built from this schema');
  });
});

describe('the wake after a commit that wrote an outbox row', () => {
  const sending = (requestId: string) => ({
    request: { caller: 'c', requestId, digest: requestDigest(requestId), result: '{}' },
    statements: [],
    outbox: [{ effectId: `deliver:${requestId}`, kind: 'deliver', payload: '{}' }],
  });

  test('it comes once, after the commit; a replay and a write with no outbox row give none; a wake that throws changes nothing', async () => {
    const rig = await fresh();
    let woken = 0;
    const store = new AsksStore(rig.db(), undefined, () => {
      woken += 1;
      throw new Error('the job host is gone');
    });
    expect((await store.commit(sending('one'))).ok).toBe(true);
    expect(woken).toBe(1);
    expect((await store.commit(sending('one'))).ok).toBe(true);
    expect(woken).toBe(1);
    const quiet = { ...sending('two'), outbox: [] };
    expect((await store.commit(quiet)).ok).toBe(true);
    expect(woken).toBe(1);
    // The row the throwing wake could not hurry is stored and waits for the drain's own tick.
    const claimed = unwrap(await rig.db().claim(10, 1_000));
    expect(claimed.effects.map(effect => effect.effectId)).toEqual(['deliver:one']);
  });

  test('a store built with no wake commits an outbox row as it always did', async () => {
    const rig = await fresh();
    const store = new AsksStore(rig.db());
    expect((await store.commit(sending('plain'))).ok).toBe(true);
  });
});

describe('the lazy database a half builds over the open that is still running', () => {
  test('every call waits for the open, then goes to the real worker', async () => {
    const rig = await fresh();
    const lazy = lazyDb(Promise.resolve(rig.db()));
    const store = new AsksStore(lazy);
    expect(await store.version()).toBe(0);
    await store.nextId();
    expect((await lazy.page('SELECT value FROM counters LIMIT ?', [2])).ok).toBe(true);
    expect((await lazy.read('SELECT 1 AS one')).ok).toBe(true);
    expect((await lazy.readTx([{ sql: 'SELECT 1 AS one', params: [], shape: 'point' }])).ok).toBe(true);
    expect(
      await store.together([
        { sql: 'SELECT 2 AS two', params: [] },
        { sql: 'SELECT 3 AS three', params: [] },
      ]),
    ).toEqual([[{ two: 2 }], [{ three: 3 }]]);
    expect((await lazy.claim(5, 1_000)).ok).toBe(true);
    expect((await lazy.changesSince(0, 5)).ok).toBe(true);
    expect((await lazy.sweep()).ok).toBe(true);
    expect((await lazy.complete('nothing', 1)).ok).toBe(false);
    expect((await lazy.release('nothing', 1, 0)).ok).toBe(false);
    expect(lazy.inflight()).toBe(0);
    expect(lazy.health().state).toBe('restarting');
  });

  test('an open that failed is a typed failure on every call: a damaged file says damaged, anything else says failed', async () => {
    const damaged = new StoreDamagedError({
      file: 'asks.sqlite',
      reason: 'schema',
      sentence: 'built from another schema',
    });
    const lazyDamaged = lazyDb(Promise.reject(damaged));
    const answered = await lazyDamaged.read('SELECT 1');
    expect(!answered.ok && answered.error.kind).toBe('damaged');
    const lazyBroken = lazyDb(Promise.reject(new Error('no worker')));
    const broken = await lazyBroken.mutate({
      request: { caller: 'c', requestId: 'r', digest: 'd', result: '{}' },
      statements: [],
    });
    expect(!broken.ok && broken.error).toEqual({ kind: 'failed', message: 'no worker' });
    const text = await lazyDb(Promise.reject('plain text')).read('SELECT 1');
    expect(!text.ok && text.error).toEqual({ kind: 'failed', message: 'plain text' });
    await lazyBroken.close();
  });

  test('closing closes the real database once it is open', async () => {
    const rig = await fresh();
    let closed = 0;
    const real = rig.db();
    const spy = {
      ...real,
      close: async () => {
        closed += 1;
      },
    } as SnapshotWorkerDb;
    await lazyDb(Promise.resolve(spy)).close();
    expect(closed).toBe(1);
  });
});
