import { describe, expect, test } from 'bun:test';
import { StubAsksV2, StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import type { ApiRequest, CallContext } from '@ferretry/kernel/contract';
import { deviceStanding, ferretStanding, ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import type { CallStanding } from '@ferretry/kernel/contract';
import { testHost } from '@ferretry/kernel/testing';
import { fakeBoard } from '@ferretry/plugin-board/contract/testing';
import {
  HousekeepingFile,
  ScratchPlanListSchema,
  TidyPlanSchema,
  TidyPort,
  TidyTotalsSchema,
} from '../../contract/index.ts';
import { ScratchCollector } from '../../daemon/lib/scratch-collector.ts';
import { tidyRoutes } from '../../daemon/lib/routes.ts';
import { SCRATCH_DEFAULTS } from '../../contract/index.ts';
import daemon from '../../daemon/index.ts';
import { at, HOUR, MemoryFolders, NOW, ROOT, scratchTrash } from './support.ts';

const call = (opts: { body?: unknown; query?: Record<string, string[]>; raw?: string } = {}): CallContext =>
  ({
    request: {
      query: new Map(Object.entries(opts.query ?? {})),
      text: async () => opts.raw ?? JSON.stringify(opts.body ?? {}),
    } as unknown as ApiRequest,
    params: new Map(),
  }) as CallContext;

function routes() {
  const folders = new MemoryFolders();
  const ferrets = new FakeFerrets();
  ferrets.add({ id: ferretId('f1'), state: 'stopped', folder: `${ROOT}/f1`, stateAt: at(NOW - 48 * HOUR) });
  folders.dir(`${ROOT}/f1`).file(`${ROOT}/f1/n`, 40);
  const collector = new ScratchCollector({
    ferrets,
    worktrees: folders,
    nowMs: () => NOW,
    config: () => SCRATCH_DEFAULTS,
    trash: scratchTrash(folders).trash,
    withFolderLease: async (_folder, move) => await move(),
  });
  const planner = {
    plan: async () => ({ ok: false as const, message: 'unused' }),
    known: async () => true,
    close: async () => ({ ok: true as const }),
  };
  return tidyRoutes(collector, planner);
}

const json = (response: { body: string }): unknown => JSON.parse(response.body);

describe('GET /v1/gc and POST /v1/gc', () => {
  test('GET answers the wire plan; a limit must be a whole number and nothing else is a parameter', async () => {
    const r = routes();
    expect(ScratchPlanListSchema.safeParse(json(await r['GET /v1/gc'](call()))).success).toBe(true);
    await expect(r['GET /v1/gc'](call({ query: { limit: ['0'] } }))).rejects.toMatchObject({
      status: 400,
      code: 'invalid_limit',
    });
    await expect(r['GET /v1/gc'](call({ query: { sort: ['x'] } }))).rejects.toMatchObject({
      status: 400,
      code: 'unknown_parameter',
    });
  });
  test('GET accepts a positive whole limit and still answers the wire plan', async () => {
    const r = routes();
    const listed = json(await r['GET /v1/gc'](call({ query: { limit: ['1'] } })));
    expect(ScratchPlanListSchema.safeParse(listed).success).toBe(true);
    expect(listed).toHaveLength(1); // the one stopped ferret
  });
  test('POST sweeps and answers what it reclaimed', async () => {
    const r = routes();
    expect(json(await r['POST /v1/gc'](call({ body: { force: false } })))).toEqual({
      ferrets: 1,
      bytes: 40,
      failures: 0,
    });
  });
  test('POST takes a JSON body of the sweep request and nothing else', async () => {
    const r = routes();
    await expect(r['POST /v1/gc'](call({ raw: '{oops' }))).rejects.toMatchObject({ status: 400 });
    await expect(r['POST /v1/gc'](call({ body: { force: true, extra: 1 } }))).rejects.toMatchObject({ status: 422 });
  });
});

describe('POST /v1/tidy/plan reads its body before anything else', () => {
  test('a body that cannot be read and a body that is not JSON are each refused, with a code to tell them apart', async () => {
    const r = routes();
    const unreadable = {
      request: {
        query: new Map(),
        text: async () => {
          throw new Error('the body was cut off');
        },
      } as unknown as ApiRequest,
      params: new Map(),
    } as CallContext;
    await expect(r['POST /v1/tidy/plan'](unreadable)).rejects.toMatchObject({ status: 400, code: 'unreadable_body' });
    await expect(r['POST /v1/tidy/plan'](call({ raw: '{oops' }))).rejects.toMatchObject({
      status: 400,
      code: 'invalid_json',
    });
  });
});

describe('POST /v1/tidy/close reads its body before anything else', () => {
  test('a body that is not JSON, or not the close request, is refused', async () => {
    const r = routes();
    await expect(r['POST /v1/tidy/close'](call({ raw: '{oops' }))).rejects.toMatchObject({
      status: 400,
      code: 'invalid_json',
    });
    await expect(r['POST /v1/tidy/close'](call({ body: { id: 'not-an-ask' } }))).rejects.toMatchObject({
      status: 422,
      code: 'invalid_request',
    });
  });
});

describe('POST /v1/tidy/close answers an ask it could not close', () => {
  test('503 unavailable when the asks cannot be reached', async () => {
    const planner = {
      plan: async () => ({ ok: false as const, message: 'unused' }),
      known: async () => true,
      close: async () => ({ ok: false as const, reason: 'unavailable' as const, message: 'asks offline' }),
    };
    const collector = new ScratchCollector({
      ferrets: new FakeFerrets(),
      worktrees: new MemoryFolders(),
      nowMs: () => NOW,
      config: () => SCRATCH_DEFAULTS,
      trash: scratchTrash(new MemoryFolders()).trash,
      withFolderLease: async (_folder, move) => await move(),
    });
    const r = tidyRoutes(collector, planner);
    const owner = { ...call({ body: { id: 'A1', ferret: 'lead' } }), standing: ownerStanding() } as CallContext;
    await expect(r['POST /v1/tidy/close'](owner)).rejects.toMatchObject({ status: 503, code: 'unavailable' });
  });
});

describe('tidy on the test host', () => {
  /** Gate's stand-in admission: who calls is whatever the test says, as the real Gate would stamp it. */
  const gateFor = (standing: () => CallStanding) => new StandInAdmission(() => standing());

  async function host(
    standing: () => CallStanding = () => ferretStanding(ferretId('lead')),
    store = new StubAsksV2Store(),
  ) {
    const ferrets = new FakeFerrets();
    ferrets.add({ id: ferretId('lead') });
    const base = fakeBoard();
    const board = {
      ...base,
      cards: async (query: Parameters<typeof base.cards>[0]) =>
        (await base.cards(query)).map(task => ({ ...task, origin: 'agent' as const })),
      switchOf: async (project: string) => ({
        projectId: project as never,
        on: false,
        setBy: 'default' as const,
        setAt: null,
      }),
    };
    await board.create(ferretId('lead'), {
      kind: 'chore',
      title: 'Throwaway',
      summary: '',
      ask: { text: 'x', source: 'test' },
      premise: '',
      context: '',
      terms: [],
      brief: '',
      howToTest: '',
      workflow: 'quick',
      parent: null,
      assignee: null,
      dependsOn: [],
      files: [],
      docs: [],
    });
    return await testHost({
      plugins: [daemon],
      gate: gateFor(standing),
      fakes: { ferrets, asks: store.view('tidy') },
      uses: { board },
    });
  }

  test('POST /v1/tidy/plan plans the calling ferret’s own work, named by its credential', async () => {
    const h = await host();
    const response = await h.request('POST', '/v1/tidy/plan');
    expect(response.status).toBe(200);
    const plan = response.json();
    expect(TidyPlanSchema.safeParse(plan).success).toBe(true);
    expect((plan as { ferret: string }).ferret).toBe('lead');
    expect((plan as { drop: unknown[] }).drop).toHaveLength(1);
    await h.stop();
  });

  test('the plan refuses the owner and a paired device that name no ferret, and says how to name one', async () => {
    let who: CallStanding = ownerStanding();
    const h = await host(() => who);
    for (const standing of [ownerStanding(), deviceStanding('phone')]) {
      who = standing;
      const response = await h.request('POST', '/v1/tidy/plan');
      expect([response.status, response.json<{ code: string }>().code]).toEqual([403, 'forbidden']);
      expect(response.json<{ error: string }>().error).toContain('--ferret');
    }
    await h.stop();
  });

  test('V-0494 the owner plans ANOTHER ferret’s tidy by naming it (v4 --session), and the plan is that ferret’s', async () => {
    const h = await host(() => ownerStanding());
    const response = await h.request('POST', '/v1/tidy/plan', { body: { ferret: 'lead' } });
    expect(response.status).toBe(200);
    const plan = response.json<{ ferret: string; drop: unknown[] }>();
    expect(TidyPlanSchema.safeParse(plan).success).toBe(true);
    expect(plan.ferret).toBe('lead');
    expect(plan.drop).toHaveLength(1);
    await h.stop();
  });

  test('the owner naming a ferret that does not exist is told so, and a malformed request is refused', async () => {
    const h = await host(() => ownerStanding());
    const missing = await h.request('POST', '/v1/tidy/plan', { body: { ferret: 'ghost' } });
    expect([missing.status, missing.json<{ code: string }>().code]).toEqual([404, 'unknown_ferret']);
    const odd = await h.request('POST', '/v1/tidy/plan', { body: { ferret: 'lead', extra: 1 } });
    expect(odd.status).toBe(422);
    await h.stop();
  });

  test('V-0494 a ferret credential naming ANY ferret but itself is refused with a sentence, and naming itself is fine', async () => {
    const h = await host();
    const other = await h.request('POST', '/v1/tidy/plan', { body: { ferret: 'someone-else' } });
    expect([other.status, other.json<{ code: string }>().code]).toEqual([403, 'not_yours']);
    expect(other.json<{ error: string }>().error).toContain('only its own');
    const own = await h.request('POST', '/v1/tidy/plan', { body: { ferret: 'lead' } });
    expect(own.status).toBe(200);
    expect(own.json<{ ferret: string }>().ferret).toBe('lead');
    await h.stop();
  });

  test('POST /v1/tidy/close closes the calling ferret’s own open ask, as that ferret', async () => {
    const store = new StubAsksV2Store();
    const mine = await store
      .view('lead')
      .raise(
        { kind: 'task', title: 'track', why: 'w', from: 'lead', raisedBy: 'agent' },
        { requestId: 'r1', by: 'lead' },
      );
    const h = await host(undefined, store);
    const response = await h.request('POST', '/v1/tidy/close', { body: { id: mine, note: 'tidy' } });
    expect(response.status).toBe(200);
    expect((await store.view('lead').show(mine))?.state).toBe('dismissed');
    await h.stop();
  });

  test('POST /v1/tidy/close: a ferret naming another ferret is refused 403', async () => {
    const h = await host();
    const response = await h.request('POST', '/v1/tidy/close', { body: { id: 'A1', ferret: 'someone-else' } });
    expect([response.status, response.json<{ code: string }>().code]).toEqual([403, 'not_yours']);
    await h.stop();
  });

  test('POST /v1/tidy/close: a device closing ferret X’s ask is recorded as the device, not X', async () => {
    const closed: Array<{ ferret: string; by: string }> = [];
    const planner = {
      plan: async () => ({ ok: false as const, message: 'unused' }),
      known: async () => true,
      close: async (ferret: string, _id: unknown, _note: unknown, by: string) => {
        closed.push({ ferret, by });
        return { ok: true as const };
      },
    };
    const r = tidyRoutes({} as ScratchCollector, planner as never);
    const withCredential = (credential: unknown, ferret?: string) =>
      ({
        ...call({ body: { id: 'A1', ...(ferret === undefined ? {} : { ferret }) } }),
        credential,
      }) as unknown as CallContext;
    await r['POST /v1/tidy/close'](
      withCredential({ kind: 'authenticated', tokenClass: 'device', principal: { holder: 'phone' } }, 'x'),
    );
    await r['POST /v1/tidy/close'](withCredential({ kind: 'authenticated', tokenClass: 'admin' }, 'x'));
    await r['POST /v1/tidy/close'](withCredential({ kind: 'authenticated', tokenClass: 'ferret', ferret: 'x' }));
    expect(closed).toEqual([
      { ferret: 'x', by: 'device:phone' },
      { ferret: 'x', by: 'host' },
      { ferret: 'x', by: 'x' },
    ]);
  });

  test('POST /v1/tidy/close refuses another ferret’s ask, even one on this ferret’s board', async () => {
    const store = new StubAsksV2Store();
    const theirs = await store
      .view('sub')
      .raise({ kind: 'task', title: 'sub', why: 'w', from: 'sub', raisedBy: 'agent' }, { requestId: 'r2', by: 'sub' });
    const h = await host(undefined, store);
    const response = await h.request('POST', '/v1/tidy/close', { body: { id: theirs } });
    expect([response.status, response.json<{ code: string }>().code]).toEqual([409, 'not_closeable']);
    expect((await store.view('sub').show(theirs))?.state).toBe('open');
    await h.stop();
  });

  test('POST /v1/tidy/close never lets a ferret close as the owner: `by` is the authenticated ferret, not the body', async () => {
    const store = new StubAsksV2Store();
    const owners = await store
      .view('someone')
      .raise(
        { kind: 'task', title: 'owner thing', why: 'w', from: 'someone', raisedBy: 'agent' },
        { requestId: 'r3', by: 'someone' },
      );
    const h = await host(undefined, store);
    for (const ferret of ['host', 'someone'])
      expect((await h.request('POST', '/v1/tidy/close', { body: { id: owners, ferret } })).status).toBe(403);
    // the ferret's own credential closes only what it raised, whatever it names
    expect((await h.request('POST', '/v1/tidy/close', { body: { id: owners } })).status).toBe(409);
    expect((await store.view('someone').show(owners))?.state).toBe('open');
    await h.stop();
  });

  test('without Board the plan says so, and the scratch routes still answer', async () => {
    const ferrets = new FakeFerrets();
    ferrets.add({ id: ferretId('lead') });
    const h = await testHost({
      plugins: [daemon],
      gate: gateFor(() => ferretStanding(ferretId('lead'))),
      fakes: { ferrets, asks: new StubAsksV2() },
    });
    const plan = await h.request('POST', '/v1/tidy/plan');
    expect([plan.status, plan.json<{ code: string }>().code]).toEqual([503, 'unavailable']);
    expect((await h.request('GET', '/v1/gc')).status).toBe(200);
    await h.stop();
  });

  test('the port reports the totals the sweeps kept, and the sweep is a job', async () => {
    const ferrets = new FakeFerrets();
    const h = await testHost({ plugins: [daemon], fakes: { ferrets, asks: new StubAsksV2() } });
    expect(await h.provided(TidyPort).totals()).toEqual({ enabled: true, reclaimedFerrets: 0, reclaimedBytes: 0 });
    h.state('tidy').plant(
      HousekeepingFile,
      JSON.stringify({ format: 2, trash: [], reclaimedFerrets: 3, reclaimedBytes: 900 }),
    );
    const totals = await h.provided(TidyPort).totals();
    expect(TidyTotalsSchema.safeParse(totals).success).toBe(true);
    expect(totals).toEqual({ enabled: true, reclaimedFerrets: 3, reclaimedBytes: 900 });
    expect(h.jobIds()).toContain('scratch-sweep');
    await h.stop();
  });
});
