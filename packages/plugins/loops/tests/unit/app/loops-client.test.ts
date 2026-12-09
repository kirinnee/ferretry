import { describe, expect, test } from 'bun:test';
import { memoryHeldStore } from '@ferretry/kernel/manifest';
import { LIST_PAGE, LoopsClient, isRetryable } from '../../../app/lib/loops-client.ts';
import { headerOf, listAnswer, loopRow, Refused, runRow, scriptedClient } from '../../support/app-fixtures.ts';

const DAY = '2026-12-09T08:00:00.000Z';

/** A client with a device store and an etag-aware `conditional`, like the shell's. */
const heldClient = (body: () => unknown, etag = 'e1') => {
  const calls: { readonly route: string; readonly ifNoneMatch: string | undefined; readonly query: unknown }[] = [];
  const client = {
    call: async () => {
      throw new Error('a held read goes through `conditional`');
    },
    conditional: async (route: string, _params: unknown, init?: { ifNoneMatch?: string; query?: unknown }) => {
      calls.push({ route, ifNoneMatch: init?.ifNoneMatch, query: init?.query });
      return init?.ifNoneMatch === etag ? { status: 304, etag } : { status: 200, etag, body: body() };
    },
    heldStore: memoryHeldStore(),
    keeps: () => true,
  };
  return { client: client as never, calls };
};

describe('the list is one request, asked with the viewer’s day', () => {
  test('a page of 25 and the day start, parsed with the contract’s schema', async () => {
    const { client, calls } = scriptedClient({ 'GET /v1/loops': listAnswer() });
    const answer = await new LoopsClient(client).list(DAY);
    expect(answer.ok && answer.value.rows).toHaveLength(1);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.init?.query).toEqual({ limit: String(LIST_PAGE), dayStart: DAY });
  });

  test('a cursor asks for the next page', async () => {
    const { client, calls } = scriptedClient({ 'GET /v1/loops': listAnswer() });
    await new LoopsClient(client).list(DAY, '7');
    expect(calls[0]?.init?.query).toEqual({ limit: '25', dayStart: DAY, cursor: '7' });
  });

  test('painted from what was held, then confirmed with an etag (a 304 when nothing moved)', async () => {
    const { client, calls } = heldClient(() => listAnswer());
    const loops = new LoopsClient(client);
    expect(await loops.peekList(DAY)).toBeUndefined();
    const first = await loops.list(DAY);
    expect(first.ok).toBe(true);
    const held = await loops.peekList(DAY);
    expect(held?.rows).toHaveLength(1);
    const second = await loops.list(DAY);
    expect(second.ok && second.value.rows).toHaveLength(1);
    expect(calls.map(call => call.ifNoneMatch)).toEqual([undefined, 'e1']);
  });

  test('a held body this screen cannot read is ignored, not drawn', async () => {
    const { client } = heldClient(() => ({ rows: 'nope' }));
    const loops = new LoopsClient(client);
    expect((await loops.list(DAY)).ok).toBe(false);
    expect(await loops.peekList(DAY)).toBeUndefined();
  });
});

describe('a refusal is a value', () => {
  test('the daemon’s status, code and words come back; a call that never answered is status 0', async () => {
    const { client } = scriptedClient({
      'GET /v1/loops/:loopId': new Refused(404, 'no loop L9', 'not-found'),
      'GET /v1/loop-settings/:scope': new Error(''),
    });
    const loops = new LoopsClient(client);
    expect(await loops.loop('L9')).toEqual({
      ok: false,
      error: { status: 404, code: 'not-found', message: 'no loop L9' },
    });
    const none = await loops.settings('machine');
    expect(!none.ok && none.error).toEqual({ status: 0, code: undefined, message: 'The machine did not answer.' });
  });

  test('a body this screen cannot read is a refusal, not a crash', async () => {
    const { client } = scriptedClient({ 'GET /v1/loops/:loopId': { nonsense: true } });
    const answer = await new LoopsClient(client).loop('L1');
    expect(!answer.ok && answer.error.code).toBe('unreadable');
  });

  test('which refusals are worth sending again', () => {
    expect(isRetryable({ status: 0, code: undefined, message: '' })).toBe(true);
    expect(isRetryable({ status: 503, code: undefined, message: '' })).toBe(true);
    expect(isRetryable({ status: 501, code: 'not-built', message: '' })).toBe(false);
    expect(isRetryable({ status: 403, code: undefined, message: '' })).toBe(false);
  });
});

describe('one loop, its runs and its limits', () => {
  test('each reads its own route with its own parameters', async () => {
    const { client, calls } = scriptedClient({
      'GET /v1/loops/:loopId': loopRow(),
      'GET /v1/loops/:loopId/runs': { rows: [runRow()], nextCursor: null },
      'GET /v1/loops/:loopId/runs/:runId': runRow({ report: 'ok' }),
      'GET /v1/loop-settings/:scope': { scope: 'machine', file: 'absent', settings: {}, defaults: {}, sentences: [] },
    });
    const loops = new LoopsClient(client);
    expect((await loops.loop('L1')).ok).toBe(true);
    const runs = await loops.runs('L1', '9', 10);
    expect(runs.ok && runs.value.rows).toHaveLength(1);
    await loops.runs('L1');
    expect((await loops.run('L1', 'L1:r1')).ok).toBe(true);
    expect((await loops.settings('machine')).ok).toBe(true);
    expect(calls.map(call => call.init?.params)).toEqual([
      { loopId: 'L1' },
      { loopId: 'L1' },
      { loopId: 'L1' },
      { loopId: 'L1', runId: 'L1:r1' },
      { scope: 'machine' },
    ]);
    expect(calls[1]?.init?.query).toEqual({ limit: '10', cursor: '9' });
    expect(calls[2]?.init?.query).toEqual({ limit: '25' });
  });

  test('one loop and a project’s limits are held and peeked too', async () => {
    const loopHeld = heldClient(() => loopRow());
    const loops = new LoopsClient(loopHeld.client);
    expect(await loops.peekLoop('L1')).toBeUndefined();
    await loops.loop('L1');
    expect((await loops.peekLoop('L1'))?.id).toBe('L1');
    const settingsHeld = heldClient(() => ({
      scope: 'unfiled',
      file: 'absent',
      settings: {},
      defaults: {},
      sentences: [],
    }));
    const other = new LoopsClient(settingsHeld.client);
    await other.settings('unfiled');
    expect((await other.peekSettings('unfiled'))?.file).toBe('absent');
  });
});

describe('writes carry one request id and say what the daemon did', () => {
  test('create, edit and settings send the id; applied and held come back as the daemon said', async () => {
    const written = { id: 'L1', slug: 'rounds', outcome: 'held', sentences: ['brief changed'] };
    const { client, calls } = scriptedClient({
      'POST /v1/loops': written,
      'POST /v1/loops/:loopId/edit': written,
      'PATCH /v1/loop-settings/:scope': {
        scope: 'unfiled',
        file: 'valid',
        settings: {},
        defaults: {},
        outcome: 'held',
        sentences: ['x'],
      },
      'POST /v1/loop-halt': { halted: { at: 5, by: 'owner' } },
    });
    const loops = new LoopsClient(client);
    expect((await loops.create({ project: 'unfiled', runtime: 'r' }, 'id-1')).ok).toBe(true);
    expect((await loops.edit('L1', { brief: 'b' }, 'id-2')).ok).toBe(true);
    const patched = await loops.patchSettings('unfiled', { set: { haltAfter: 3 }, unset: [] }, 'id-3');
    expect(patched.ok && patched.value.outcome).toBe('held');
    const halted = await loops.halt('halt', 'id-4');
    expect(halted.ok && halted.value.halted?.by).toBe('owner');
    expect(calls.map(call => headerOf(call.init))).toEqual(['id-1', 'id-2', 'id-3', 'id-4']);
  });

  test('Run now, Pause, Resume and Stop go to their own routes; held is read from the answer', async () => {
    const { client, calls } = scriptedClient({
      'POST /v1/loops/:loopId/run': new Refused(501, 'the runner is not built yet', 'not-built'),
      'POST /v1/loops/:loopId/pause': { id: 'L1', slug: 'rounds', outcome: 'applied', sentences: [] },
      'POST /v1/loops/:loopId/resume': { id: 'L1', slug: 'rounds', outcome: 'held', sentences: ['x'] },
      'POST /v1/loops/:loopId/stop': { id: 'L1', runId: 'L1:r1' },
    });
    const loops = new LoopsClient(client);
    const run = await loops.act('L1', 'run', 'a');
    expect(!run.ok && run.error).toMatchObject({ status: 501, message: 'the runner is not built yet' });
    expect(await loops.act('L1', 'pause', 'b')).toEqual({ ok: true, value: { held: false } });
    expect(await loops.act('L1', 'resume', 'c')).toEqual({ ok: true, value: { held: true } });
    expect(await loops.act('L1', 'stop', 'd')).toEqual({ ok: true, value: { held: false } });
    expect(calls.map(call => call.route)).toEqual([
      'POST /v1/loops/:loopId/run',
      'POST /v1/loops/:loopId/pause',
      'POST /v1/loops/:loopId/resume',
      'POST /v1/loops/:loopId/stop',
    ]);
  });
});
