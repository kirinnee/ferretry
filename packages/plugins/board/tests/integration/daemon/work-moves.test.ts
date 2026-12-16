import { describe, expect, test } from 'bun:test';
import { as, boot, makeTask } from './harness.ts';

const CLEAR = {
  kind: 'make',
  size: 'small',
  clarity: {
    answers: {
      doneCheckable: true,
      placeKnown: true,
      approachKnown: true,
      inputsReachable: true,
      noBlockingUnknowns: true,
      easyToUndo: true,
    },
    goalUnclear: false,
  },
  assumptions: [],
  discovery: null,
  risk: { level: 'low', tags: [] },
  emergency: false,
};

type Answer = {
  task: { id: string; laneId: string; lane?: string; work?: { stage: string }; history: { type: string }[] };
  route?: string;
  made: { id: string }[];
};

const owner = { headers: as('owner') };

describe('board daemon half: triage and stage moves (Work E2)', () => {
  test('the owner triages a task, moves it through its stages and reads them back from the stored file', async () => {
    const { host, store } = await boot();
    const made = await makeTask(host);

    const triaged = await host.request('POST', `/v1/board/tasks/${made.id}/triage`, {
      body: { triage: CLEAR },
      ...owner,
    });
    expect(triaged.status).toBe(200);
    const answer = triaged.json<Answer>();
    expect(answer.route).toBe('spec');
    expect(answer.made).toEqual([]);
    expect(answer.task.work?.stage).toBe('triage');
    expect(answer.task.lane).toBe('new');

    for (const stage of ['spec', 'work', 'built', 'done']) {
      const moved = await host.request('POST', `/v1/board/tasks/${made.id}/stage`, { body: { stage }, ...owner });
      expect(moved.status).toBe(200);
      expect(moved.json<Answer>().task.work?.stage).toBe(stage);
    }

    // The stage and the lane are in the row, the events parse back from the stored history.
    const stored = await store.get(made.id as never);
    expect(stored?.work?.stage).toBe('done');
    expect(stored?.laneId).toBe('done');
    expect(stored?.history.map(event => event.type)).toEqual([
      'created',
      'triaged',
      'staged',
      'staged',
      'staged',
      'staged',
    ]);

    const read = await host.request('GET', `/v1/board/tasks/${made.id}`, owner);
    expect(read.json<Answer>().task.lane).toBe('done');
  });

  test('an emergency makes the mitigation child and the parent waits on it; both are read back from sqlite', async () => {
    const { host, store } = await boot();
    const made = await makeTask(host);

    const triaged = await host.request('POST', `/v1/board/tasks/${made.id}/triage`, {
      body: { triage: { ...CLEAR, emergency: true } },
      ...owner,
    });
    expect(triaged.status).toBe(200);
    const answer = triaged.json<Answer>();
    expect(answer.route).toBe('mitigate-first');
    const child = answer.made[0]?.id ?? '';
    expect(child).toMatch(/^F[1-9][0-9]*$/);

    const stored = await store.get(child as never);
    expect(stored?.work).toEqual({ kind: 'act', stage: 'triage', emergency: true, priority: 'urgent' });
    expect(stored?.parent).toEqual({ id: made.id });
    const parent = await store.get(made.id as never);
    expect(parent?.dependsOn.map(each => each.task.id)).toEqual([child]);

    // The parent may not start while the mitigation is open.
    for (const stage of ['spec']) {
      const ok = await host.request('POST', `/v1/board/tasks/${made.id}/stage`, { body: { stage }, ...owner });
      expect(ok.status).toBe(200);
    }
    const blocked = await host.request('POST', `/v1/board/tasks/${made.id}/stage`, {
      body: { stage: 'work' },
      ...owner,
    });
    expect(blocked.status).toBe(409);
    expect(blocked.json<{ code: string }>().code).toBe('blocked-by');
  });

  test('refusals are answered with their code: a bad body, a missing task, a stage the table refuses, failed', async () => {
    const { host } = await boot();
    const made = await makeTask(host);
    const triage = (id: string, body: unknown) =>
      host.request('POST', `/v1/board/tasks/${id}/triage`, { body: body as never, ...owner });
    const stage = (id: string, body: unknown) =>
      host.request('POST', `/v1/board/tasks/${id}/stage`, { body: body as never, ...owner });

    expect((await triage(made.id, { triage: { kind: 'nope' } })).status).toBe(400);
    expect((await triage(made.id, {})).status).toBe(400);
    expect((await triage('F999', { triage: CLEAR })).status).toBe(404);
    expect((await triage('nonsense', { triage: CLEAR })).status).toBe(400);
    expect((await stage(made.id, { stage: 'spec' })).status).toBe(400);
    await triage(made.id, { triage: CLEAR });
    const jump = await stage(made.id, { stage: 'done' });
    expect(jump.status).toBe(400);
    expect(jump.json<{ error: string }>().error).toContain('no-such-move');
    const failed = await stage(made.id, { stage: 'failed' });
    expect(failed.status).toBe(400);
    expect(failed.json<{ error: string }>().error).toContain('only by the scheduler');
    expect((await stage(made.id, { stage: 'nonsense' })).status).toBe(400);
    expect((await stage(made.id, { stage: 'spec', extra: 1 })).status).toBe(400);
  });

  test('a ferret with no standing on the task is refused, its owner ferret is not', async () => {
    const { host } = await boot();
    const made = await makeTask(host);

    const stranger = await host.request('POST', `/v1/board/tasks/${made.id}/triage`, {
      body: { triage: CLEAR },
      headers: as('ferret:nobody'),
    });
    expect(stranger.status).toBe(403);

    const holder = await host.request('POST', `/v1/board/tasks/${made.id}/triage`, {
      body: { triage: CLEAR },
      headers: as('ferret:f1'),
    });
    expect(holder.status).toBe(200);
  });

  test('a retried request carrying the same id answers the first one and writes nothing more', async () => {
    const { host, store } = await boot();
    const made = await makeTask(host);
    const headers = { ...as('owner'), 'x-fy-request-id': 'click-1' };

    const first = await host.request('POST', `/v1/board/tasks/${made.id}/triage`, { body: { triage: CLEAR }, headers });
    const second = await host.request('POST', `/v1/board/tasks/${made.id}/triage`, {
      body: { triage: CLEAR },
      headers,
    });

    expect([first.status, second.status]).toEqual([200, 200]);
    const stored = await store.get(made.id as never);
    expect(stored?.history.filter(event => event.type === 'triaged').length).toBe(1);
  });
});
