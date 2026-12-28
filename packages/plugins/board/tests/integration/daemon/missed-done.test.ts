import { afterEach, describe, expect, type Mock, spyOn, test } from 'bun:test';
import ferrets from '@ferretry/core-ferrets/daemon';
import { FerretFiles, FerretWaitFiles, type FerretRecord, Harnesses, Runners } from '@ferretry/core-ferrets/contract';
import { FakeHarness, FakeRunner, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { FakeGate } from '@ferretry/core-gate/contract/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { fakeProjects } from '@ferretry/plugin-projects/contract/testing';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { fixedClock } from '@ferretry/kernel/testing';
import { FerretTasks } from '../../../daemon/lib/board/ferret-tasks.ts';
import { HeldReady } from '../../../daemon/lib/board/held-ready.ts';
import { as, boot, NEW_TASK } from './harness.ts';

/**
 * A done the Board missed, over the REAL Ferrets signal route, the real Board half and a real restart: the daemon stopped right after it had answered, or the
 * Board's write failed. Everything is read back through the routes, as a person's page reads it.
 */
const SECOND = 1_000;
const HOUR = 3_600 * SECOND;
const START = '2026-11-06T09:00:00.000Z';

const taking = (id: string, hook: typeof Harnesses | typeof Runners, key: string, fake: object) =>
  implementDaemon(
    definePlugin({
      id,
      title: `${id} (fake)`,
      version: '5.0.0',
      api: 5,
      core: false,
      kinds: [],
      hooks: { takes: [{ hook: hook as never, key }] },
    }),
    {
      build: () =>
        ({ hooks: { [`${hook === (Harnesses as never) ? 'harnesses' : 'runners'}:${key}`]: fake } }) as never,
    },
  );

const record = (id: string, parent?: string): FerretRecord => ({
  format: 1,
  id: ferretId(id),
  name: id,
  ...(parent === undefined ? {} : { parent: ferretId(parent) }),
  role: parent === undefined ? 'lead' : 'helper',
  harness: 'claude-code',
  runner: 'tmux',
  folder: `/work/${id}`,
  state: 'working',
  createdAt: START as never,
  stateAt: START as never,
});

const TINY = {
  kind: 'make',
  size: 'tiny',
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

interface Seen {
  readonly laneId: string;
  readonly assignee: string | null;
  readonly work: { readonly stage: string; readonly doneSignalledAt?: string };
  readonly history: readonly { readonly type: string; readonly text?: string }[];
}

const deaf: (Mock<FerretTasks['signalled']> | Mock<HeldReady['turnEnded']>)[] = [];
afterEach(() => {
  for (const each of deaf.splice(0)) each.mockRestore();
});

/** `lead` has a task at work; its helper `helper` holds a part of it, on the quick path. */
async function world() {
  const clock = fixedClock(START);
  const projects = fakeProjects();
  const find = projects.find.bind(projects);
  /** The project is archived, so its board is read-only; the conversation of a ferret is there, or cannot be read. */
  const now = { archived: false, readable: true, said: [] as object[] };
  const booted = await boot({
    clock,
    uses: {
      projects: Object.assign(projects, {
        find: async (id: never) => (now.archived ? { id, name: 'Shop', archivedAt: START } : await find(id)),
      }),
      conversation: Object.assign(fakeConversation(), {
        transcriptEvents: async () =>
          now.readable
            ? { ok: true, value: { events: now.said } }
            : { ok: false, error: { code: 'unavailable', message: 'the journal is busy' } },
      }),
    },
    realFerrets: {
      plugins: [
        ferrets,
        taking('claude-code', Harnesses, 'claude-code', new FakeHarness()),
        taking('terminals', Runners, 'tmux', new FakeRunner()),
      ] as never,
      fakes: { gate: new FakeGate(), vault: {} },
    },
  });
  for (const each of [record('lead'), record('helper', 'lead')])
    booted.host.state('ferrets').plant(FerretFiles, JSON.stringify(each), each.id);
  let host = await booted.host.restart();
  const post = async (path: string, body: object, who = 'owner') => {
    const answer = await host.request('POST', path, { body, headers: as(who) });
    expect(answer.status === 200 ? 'ok' : answer.body).toBe('ok');
    return answer;
  };
  const above = (await post('/v1/board/tasks', { ...NEW_TASK, title: 'All badges', assignee: 'lead' })).json<{
    task: { id: string };
  }>().task.id;
  await post(`/v1/board/tasks/${above}/triage`, { triage: TINY });
  const id = (
    await post('/v1/board/tasks', {
      ...NEW_TASK,
      assignee: 'lead',
      ask: { text: 'Make the badge green.', source: 'session:lead' },
      parent: { id: above },
    })
  ).json<{ task: { id: string } }>().task.id;
  await clock.advance(SECOND);
  await post(`/v1/board/tasks/${id}`, { action: 'claim' }, 'ferret:helper');
  await clock.advance(SECOND);
  const task = async (of = id): Promise<Seen> =>
    (await host.request('GET', `/v1/board/tasks/${of}`, { headers: as('owner') })).json<{ task: Seen }>().task;
  const ferret = async () =>
    (await host.request('GET', '/v1/ferrets/helper', { headers: as('owner') })).json<{
      state: string;
      finishedAt?: string;
    }>();
  const signalDone = async (message?: string, by = 'helper') =>
    await post(
      `/v1/ferrets/${by}/signal`,
      { kind: 'done', ...(message === undefined ? {} : { message }) },
      `ferret:${by}`,
    );
  /** Real turns of the loop until `is` holds: the Board writes on a worker, and the clock here never moves by itself. */
  const until = async (what: string, is: () => Promise<boolean>) => {
    for (let tries = 0; tries < 400; tries += 1) {
      if (await is()) return;
      await Bun.sleep(25);
    }
    throw new Error(`never came: ${what}`);
  };
  return {
    ...booted,
    clock,
    id,
    post,
    task,
    ferret,
    signalDone,
    until,
    notes: async (of = id) =>
      (await task(of)).history.flatMap(event => (event.type === 'note' ? [event.text ?? ''] : [])),
    /** The ferret's done is answered, and the daemon stops before the Board has heard it, or has looked at its last turn. */
    lost: async (message?: string, by = 'helper') => {
      const ear = spyOn(FerretTasks.prototype, 'signalled').mockImplementation(async () => null);
      const eye = spyOn(HeldReady.prototype, 'turnEnded').mockImplementation(async () => undefined);
      deaf.push(ear, eye);
      await signalDone(message, by);
      await until('the hook of the done', async () => ear.mock.calls.length === 1);
      ear.mockRestore();
      eye.mockRestore();
      expect((await task()).work.stage).toBe('work');
      await clock.advance(SECOND);
    },
    /** The daemon starts again; `job` is the first of its jobs that runs. */
    start: async (job = 'board-missed-done') => {
      host = await host.restart();
      await host.runJob(job);
    },
    state: () => host.state('ferrets'),
    now,
    stop: async () => await host.stop(),
  };
}

const LINK = { action: 'link', pr: 'https://github.com/acme/widgets/pull/7' };

describe('the daemon stopped right after it had answered a done', () => {
  test('the next start makes it up with the ferret’s own words, once, and starts nobody', async () => {
    const w = await world();
    await w.lost('built and tested');
    expect(await w.notes()).toEqual([]);

    await w.start();
    const after = await w.task();
    expect(after.work.stage).toBe('done');
    expect(after.laneId).toBe('done');
    expect(await w.notes()).toEqual(['done: built and tested']);
    expect((await w.ferret()).state).toBe('stopped');

    await w.start();
    expect((await w.task()).history).toEqual(after.history);
    await w.stop();
  });

  for (const job of ['board-work-plan', 'board-sweep'])
    test(`${job} is the first to run: it waits for the made-up done, so nobody else gets the task`, async () => {
      const w = await world();
      await w.lost('built and tested');
      await w.clock.advance(HOUR);
      await w.start(job);
      const after = await w.task();
      expect(after.work.stage).toBe('done');
      expect(after.assignee).toBe('helper');
      await w.stop();
    });

  test('a pull request is still open: the done is recorded, and the task stays at work', async () => {
    const w = await world();
    await w.post(`/v1/board/tasks/${w.id}`, LINK, 'ferret:helper');
    await w.clock.advance(SECOND);
    await w.lost('PR is up');
    await w.start();
    const after = await w.task();
    expect(after.work.stage).toBe('work');
    expect(after.work.doneSignalledAt).toBeDefined();
    await w.stop();
  });

  test('the ferret gave no words: the stock sentence of its summary is not taken for its own', async () => {
    const w = await world();
    await w.lost();
    await w.start();
    expect((await w.task()).work.stage).toBe('done');
    expect(await w.notes()).toEqual(['signalled done']);
    await w.stop();
  });

  test('it stopped even before the finish was written: the cause of the ferret’s end says it', async () => {
    const w = await world();
    await w.lost('built and tested');
    w.state().plant(FerretWaitFiles, JSON.stringify({ format: 1 }), 'helper');
    await w.start();
    expect((await w.ferret()).finishedAt).toBeUndefined();
    expect((await w.task()).work.stage).toBe('done');
    await w.stop();
  });
});

describe('a missed done leaves the task alone', () => {
  const untouched = async (between: (w: Awaited<ReturnType<typeof world>>) => Promise<void>) => {
    const w = await world();
    await w.lost('built and tested');
    await between(w);
    const before = await w.task();
    await w.start();
    const after = await w.task();
    expect(after.history).toEqual(before.history);
    expect(after.work.stage).toBe('work');
    await w.stop();
  };

  test('its lead put it back to work since, because the owner wants it so', async () => {
    await untouched(async w => {
      await w.post(`/v1/board/tasks/${w.id}/stage`, { stage: 'built', reason: 'it looks right' }, 'ferret:lead');
      await w.clock.advance(SECOND);
      const back = { stage: 'work', reason: 'the colour is still wrong' };
      await w.post(`/v1/board/tasks/${w.id}/stage`, back, 'ferret:lead');
    });
  });

  test('it was given to another ferret since', async () => {
    await untouched(async w => void (await w.post(`/v1/board/tasks/${w.id}`, { action: 'assign', assignee: 'lead' })));
  });

  test('it finished more than 24 hours ago, and nobody knows when the daemon last ran', async () => {
    await untouched(async w => await w.clock.advance(25 * HOUR));
  });
});

test('a computer that was off for three days: the done from just before is made up', async () => {
  const w = await world();
  await w.start('board-sweep');
  await w.lost('built and tested');
  await w.clock.advance(72 * HOUR);
  await w.start();
  expect((await w.task()).work.stage).toBe('done');
  await w.stop();
});

describe('the Board’s write of a done fails', () => {
  test('once: it is there after the next try, with one note', async () => {
    const w = await world();
    w.refuseWrites();
    await w.signalDone('built and tested');
    await w.until('the first pause', async () => w.clock.pending() > 0);
    w.refuseWrites(null);
    await w.clock.advance(SECOND);
    await w.until('the done', async () => (await w.task()).work.stage === 'done');
    expect(await w.notes()).toEqual(['done: built and tested']);
    await w.stop();
  });

  test('every time: the tries end, and the next start makes it up', async () => {
    const w = await world();
    w.refuseWrites();
    await w.signalDone('built and tested');
    for (const pause of [1, 5, 30]) {
      await Bun.sleep(300);
      await w.clock.advance(pause * SECOND);
    }
    await Bun.sleep(300);
    w.refuseWrites(null);
    await w.clock.advance(HOUR);
    await Bun.sleep(300);
    expect((await w.task()).work.stage).toBe('work');
    await w.start();
    expect((await w.task()).work.stage).toBe('done');
    expect(await w.notes()).toEqual(['done: built and tested']);
    await w.stop();
  });

  test('it landed and only its answer was lost: it is not written a second time', async () => {
    const w = await world();
    w.failReadsAfterNextCommit();
    await w.signalDone('built and tested');
    await w.until('the first pause', async () => w.clock.pending() > 0);
    w.restoreReads();
    await w.clock.advance(SECOND);
    await Bun.sleep(300);
    expect((await w.task()).work.stage).toBe('done');
    expect(await w.notes()).toEqual(['done: built and tested']);
    await w.stop();
  });
});

describe('a done that wrote nothing on purpose is not a missed one', () => {
  test('its board is archived: nothing at two starts; unarchived, the next start makes it up', async () => {
    const w = await world();
    await w.lost('built and tested');
    const before = await w.task();
    w.now.archived = true;
    await w.start();
    await w.start();
    expect((await w.task()).history).toEqual(before.history);
    w.now.archived = false;
    await w.start();
    expect((await w.task()).work.stage).toBe('done');
    await w.stop();
  });

  /** `lead` works on the task the daemon made for the owner's first message, and nothing else ever happened to it. */
  const asked = async (w: Awaited<ReturnType<typeof world>>) => {
    const made = await w.post('/v1/board/tasks', {
      ...NEW_TASK,
      assignee: 'lead',
      ask: { text: 'On which day do we get new fruit?', source: 'owner (first message)' },
    });
    const id = made.json<{ task: { id: string } }>().task.id;
    await w.post(`/v1/board/tasks/${id}`, { action: 'focus' }, 'ferret:lead');
    await w.clock.advance(SECOND);
    return id;
  };
  const at = '2026-11-06T09:00:02.500Z';
  const question = { kind: 'message', role: 'user', text: 'On which day do we get new fruit?', timestamp: at };
  const answer = { kind: 'message', role: 'assistant', text: 'On Tuesdays.', timestamp: at };
  const change = {
    kind: 'tool-call',
    role: 'assistant',
    call: { id: '1', name: 'Edit', input: { file_path: '/shop/a.ts' } },
    timestamp: at,
  };

  test('it only answered a question: nothing at two starts', async () => {
    const w = await world();
    const id = await asked(w);
    w.now.said = [question, answer];
    await w.lost('told you', 'lead');
    const before = (await w.task(id)).history;
    await w.start();
    await w.start();
    expect((await w.task(id)).history).toEqual(before);
    await w.stop();
  });

  test('its conversation cannot be read yet: nothing, and right as soon as it can be', async () => {
    const w = await world();
    const id = await asked(w);
    w.now.said = [question, change, answer];
    w.now.readable = false;
    await w.lost('changed the day', 'lead');
    const before = (await w.task(id)).history;
    await w.start();
    expect((await w.task(id)).history).toEqual(before);
    w.now.readable = true;
    await w.until('the pause', async () => w.clock.pending() > 0);
    await w.clock.advance(60 * SECOND);
    await w.until('the note', async () => (await w.notes(id)).includes('done: changed the day'));
    await w.stop();
  });
});
