import { describe, expect, test } from 'bun:test';
import { ApiError, type ConfigWriteOutcome } from '@ferretry/kernel/contract';
import type { WorkerDb } from '@ferretry/kernel/worker-db';
import { err } from '@ferretry/std';
import { loosenings } from '../../contract/loosens.ts';
import { loopCaller } from '../../daemon/lib/caller.ts';
import { answerOf } from '../../daemon/lib/rows.ts';
import { lazyDb } from '../../daemon/lib/lazy-db.ts';
import { LoopsService } from '../../daemon/lib/service.ts';
import { LoopSettings } from '../../daemon/lib/settings.ts';
import { LoopsStore, LoopsStoreError } from '../../daemon/lib/store.ts';
import { memoryDb } from '../support/memory-db.ts';
import { ownerStanding, PROJECT, ROUNDS, UNFILED, world } from '../support/world.ts';

/** The refusals and the odd corners of the verbs: each says what is wrong and changes nothing. */

const thrown = async (work: () => unknown): Promise<unknown> => {
  try {
    await work();
  } catch (error) {
    return error;
  }
  return undefined;
};

describe('a write the kernel did not take', () => {
  const loop = { id: 'L1', slug: 'rounds' };

  test('a file that changed since it was read is a 409, and a refusal names what is wrong', () => {
    const conflict = (() => {
      try {
        answerOf(loop, { kind: 'conflict' } as ConfigWriteOutcome);
      } catch (error) {
        return error;
      }
      return undefined;
    })();
    expect(conflict).toBeInstanceOf(ApiError);
    expect((conflict as ApiError).status).toBe(409);
    const refused = (issues: readonly { path: string; message: string }[]) => {
      try {
        answerOf(loop, { kind: 'refused', reason: 'invalid', issues } as unknown as ConfigWriteOutcome);
      } catch (error) {
        return error as ApiError;
      }
      return undefined;
    };
    expect(refused([{ path: 'on.every', message: 'is not a cron' }])?.message).toBe(
      'rounds.yaml was not changed (invalid): on.every is not a cron',
    );
    expect(refused([])?.message).toBe('rounds.yaml was not changed (invalid)');
    expect(refused([])?.status).toBe(400);
  });
});

describe('who is calling', () => {
  const ferretToken = { kind: 'authenticated', tokenClass: 'ferret', ferret: 'fy-a' } as never;
  const wardenToken = { kind: 'authenticated', tokenClass: 'warden' } as never;
  const adminToken = { kind: 'authenticated', tokenClass: 'admin' } as never;
  const deviceToken = { kind: 'authenticated', tokenClass: 'device', principal: {} } as never;
  const connectorToken = { kind: 'authenticated', tokenClass: 'connector', grant: 'g' } as never;

  test('a ferret is its own credential, whatever it says; the owner is the human admin or a paired device', () => {
    expect(loopCaller({ credential: ferretToken, actor: 'admin-cli' })).toEqual({ kind: 'ferret', ferret: 'fy-a' });
    expect(loopCaller({ credential: adminToken, actor: 'admin-cli' })).toEqual({ kind: 'owner' });
    expect(loopCaller({ credential: undefined, actor: 'admin-ui' })).toEqual({ kind: 'owner' });
    expect(loopCaller({ credential: deviceToken, actor: undefined })).toEqual({ kind: 'owner' });
    expect(loopCaller({ credential: undefined, actor: 'device:dev_a' })).toEqual({ kind: 'owner' });
  });

  test('an agent that names no ferret, and a caller that is nobody, are refused', () => {
    expect((loopCaller as (call: unknown) => unknown)({ credential: wardenToken, actor: 'ferret:fy-b' })).toEqual({
      kind: 'ferret',
      ferret: 'fy-b',
    });
    for (const call of [
      { credential: wardenToken, actor: 'ferret:' },
      { credential: wardenToken, actor: undefined },
      { credential: connectorToken, actor: 'somebody' },
      { credential: undefined, actor: undefined },
    ])
      expect(() => loopCaller(call)).toThrow(ApiError);
  });
});

describe('the store when the database fails', () => {
  test('a write the database refuses for any reason but staleness is an error, not a silent no-op', async () => {
    const db = { mutate: async () => err({ kind: 'failed', message: 'disk full' }) } as unknown as WorkerDb;
    const failure = await thrown(() =>
      new LoopsStore(db).write({ caller: 'c', requestId: 'r', payload: {} }, [], { entity: 'loop', id: 'x' }),
    );
    expect(failure).toBeInstanceOf(LoopsStoreError);
    expect((failure as LoopsStoreError).message).toBe('the loops database could not answer (failed)');
  });
});

describe('the loosening engine over lists', () => {
  test('a list compares by its contents, so only a changed list is a change', () => {
    const rules = { lower: [] };
    expect(loosenings({ a: [1, 2] }, { a: [1, 2] }, rules)).toEqual([]);
    expect(loosenings({ a: [1, 2] }, { a: [1, 3] }, rules)).toEqual(['a changed']);
  });
});

describe('the routes refuse what they cannot read', () => {
  test('a body that is not JSON is a 400, and so is a list limit that is not a number', async () => {
    const w = await world();
    expect((await w.call('POST', '/v1/loops/L1/edit', '{not json')).status).toBe(400);
    expect((await w.host.request('GET', '/v1/loops', { query: { limit: 'abc' } })).status).toBe(400);
    await w.host.stop();
  });

  test('a list can be asked for one project', async () => {
    const w = await world();
    const list = async (project: string) =>
      (await w.host.request('GET', '/v1/loops', { query: { project } })).json<{ rows: { id: string }[] }>();
    expect((await list(UNFILED)).rows.map(row => row.id)).toEqual(['L1']);
    expect((await list(PROJECT)).rows).toEqual([]);
    await w.host.stop();
  });
});

describe('a new loop that cannot be made', () => {
  const NEW = { template: 'review-rounds', project: UNFILED, runtime: 'claude-sonnet' };

  test('a name with 49 siblings is refused', async () => {
    const w = await world();
    w.db.exec("INSERT INTO loops (slug, project, state, creator) VALUES ('crowd', 'unfiled', 'off', 'owner')");
    for (let n = 2; n < 50; n += 1)
      w.db.exec(
        `INSERT INTO loops (slug, project, state, creator) VALUES ('crowd-${String(n)}', 'unfiled', 'off', 'owner')`,
      );
    const made = await w.call<{ message: string }>('POST', '/v1/loops', { ...NEW, title: 'Crowd' });
    expect(made.status).toBe(409);
    await w.host.stop();
  });

  test('a file the schema refuses leaves no row behind', async () => {
    const w = await world();
    const before = w.db.rows<{ n: number }>('SELECT count(*) AS n FROM loops')[0]?.n;
    const made = await w.call('POST', '/v1/loops', { ...NEW, title: 'Odd', on: { every: 'not a cron' } });
    expect(made.status).toBe(400);
    expect(w.db.rows<{ n: number }>('SELECT count(*) AS n FROM loops')[0]?.n).toBe(before);
    await w.host.stop();
  });

  test('a loop made with nothing in its budget or stop rule writes a short file', async () => {
    const w = await world();
    const made = await w.call<{ id: string }>('POST', '/v1/loops', {
      project: UNFILED,
      runtime: 'claude-sonnet',
      title: 'Bare',
      goal: 'Say hello',
      brief: 'Say hello once.',
      on: { manual: true },
    });
    expect(made.status).toBe(200);
    expect((await w.show(made.json.id)).definition.budget).toEqual({});
    await w.host.stop();
  });
});

describe('tighten and resume refuse what would not be a tightening or a start', () => {
  test('`until` may be set or moved earlier, never later and never to a word', async () => {
    const w = await world();
    const tighten = (until: string) => w.call<{ outcome: string }>('POST', '/v1/loops/L1/tighten', { stop: { until } });
    expect((await tighten('2027-06-01T00:00:00Z')).json.outcome).toBe('applied');
    expect((await tighten('2027-01-01T00:00:00Z')).json.outcome).toBe('applied');
    expect((await tighten('2027-03-01T00:00:00Z')).status).toBe(422);
    expect((await tighten('soon')).status).toBe(400);
    await w.host.stop();
  });

  test('a loop with no file in effect has nothing to tighten (a new loop waits for the owner)', async () => {
    const w = await world();
    const answer = await w.call('POST', '/v1/loops/L2/tighten', { budget: { minutes: 5 } });
    expect(answer.status).toBe(409);
    await w.host.stop();
  });

  test('a loop whose file switches it off is not resumed', async () => {
    const w = await world({ loops: { rounds: { ...ROUNDS, enabled: false } } });
    w.db.exec("UPDATE loops SET state = 'paused' WHERE slug = 'rounds'");
    w.as(ownerStanding());
    const answer = await w.call('POST', '/v1/loops/L1/resume', {});
    expect(answer.status).toBe(409);
    await w.host.stop();
  });
});

describe('project settings that are not settings', () => {
  const path = `/v1/loop-settings/${PROJECT}`;

  test('only run.* and perLoop.* have sections, and a value the schema refuses is a 400', async () => {
    const w = await world();
    expect((await w.call('PATCH', path, { set: { 'run.minutes.x': 1 } })).status).toBe(400);
    expect((await w.call('PATCH', path, { set: { 'concurrentRuns.x': 1 } })).status).toBe(400);
    expect((await w.call('PATCH', path, { set: { concurrentRuns: -5 } })).status).toBe(400);
    await w.host.stop();
  });
});

describe('a write the kernel refuses or finds changed under it', () => {
  const owner = { kind: 'owner' } as const;
  const allowAll = { may: async () => ({ allowed: true }) } as never;

  test('a new loop whose file is refused takes its row back, and says why', async () => {
    const db = memoryDb(() => 1_800_000_000_000);
    const config = {
      collection: () => new Map(),
      fileState: () => ({ state: 'absent', inEffect: false, sentences: [] }),
      etag: async () => 'absent',
      write: async () => ({ kind: 'refused', reason: 'invalid', issues: [{ path: 'brief', message: 'is too long' }] }),
    };
    const service = new LoopsService({
      store: new LoopsStore(db),
      config: config as never,
      authority: allowAll,
      reconciler: { slug: async () => undefined } as never,
    });
    const failure = await thrown(() =>
      service.create(owner, 'r1', { template: 'review-rounds', project: UNFILED, runtime: 'claude-sonnet' }),
    );
    expect((failure as ApiError).status).toBe(400);
    expect(db.rows<{ n: number }>('SELECT count(*) AS n FROM loops')[0]?.n).toBe(0);
  });

  test('settings that changed under the write are a 409, and nothing is saved', async () => {
    const config = {
      file: () => undefined,
      collection: () => new Map(),
      fileState: () => ({ state: 'absent', inEffect: false, sentences: [] }),
      etag: async () => 'absent',
      writeAsOwner: async () => ({ kind: 'conflict' }),
    };
    const settings = new LoopSettings(config as never, allowAll);
    const failure = await thrown(() => settings.write(owner, 'machine', { set: { usdPerDay: 1 }, unset: [] }));
    expect((failure as ApiError).status).toBe(409);
  });

  test('a loop whose file is gone has nothing to patch', async () => {
    const db = memoryDb(() => 1_800_000_000_000);
    db.exec("INSERT INTO loops (slug, project, state, creator) VALUES ('ghost', 'unfiled', 'off', 'owner')");
    const config = {
      collection: () => new Map(),
      fileState: () => ({ state: 'absent', inEffect: false, sentences: [] }),
      etag: async () => 'absent',
      write: async () => ({ kind: 'written', loosened: [] }),
    };
    const service = new LoopsService({
      store: new LoopsStore(db),
      config: config as never,
      authority: allowAll,
      reconciler: { slug: async () => undefined } as never,
    });
    const failure = await thrown(() => service.edit(owner, 'L1', { brief: 'Another.' }));
    expect((failure as ApiError).status).toBe(409);
  });
});

describe('closing a database that opened', () => {
  test('closes what it opened, once', async () => {
    let closed = 0;
    const opened = {
      close: async () => {
        closed += 1;
      },
    };
    const db = lazyDb(Promise.resolve(opened as unknown as WorkerDb));
    await db.close();
    expect(closed).toBe(1);
  });
});
