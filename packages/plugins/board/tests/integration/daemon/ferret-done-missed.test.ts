import { afterEach, describe, expect, type Mock, spyOn, test } from 'bun:test';
import { StubAsksV2Store, withAgendas } from '@ferretry/core-asks/contract/v2/testing';
import { FerretFiles, FerretWaitFiles } from '@ferretry/core-ferrets/contract';
import { T0 } from '@ferretry/core-ferrets/contract/testing';
import ferrets from '@ferretry/core-ferrets/daemon';
import { FakeGate } from '@ferretry/core-gate/contract/testing';
import { fixedClock } from '@ferretry/kernel/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { fakeProjects } from '@ferretry/plugin-projects/contract/testing';
import { FerretTasks } from '../../../daemon/lib/board/ferret-tasks.ts';
import { HeldReady } from '../../../daemon/lib/board/held-ready.ts';
import { harnessPlugin, record, runnerPlugin, TINY, unusedVault } from './ferret-done-world.ts';
import { as, boot, NEW_TASK } from './harness.ts';

/**
 * A DONE THE BOARD MISSED (`daemon/lib/board/missed-done.ts`): the daemon stopped right after it had answered, or the Board's write failed. The same real signal
 * route and real Board half, a real restart, and everything read back through the routes, as a person's page reads it.
 */
const SECOND = 1_000;
const HOUR = 3_600 * SECOND;

interface Seen {
  readonly laneId: string;
  readonly assignee: string | null;
  readonly work: {
    readonly stage: string;
    readonly doneSignalledAt?: string;
    readonly answer?: { readonly text: string };
  };
  readonly parent: { readonly id: string };
  readonly history: readonly { readonly type: string; readonly text?: string }[];
}

const deaf: (Mock<FerretTasks['signalled']> | Mock<HeldReady['turnEnded']>)[] = [];
afterEach(() => {
  for (const each of deaf.splice(0)) each.mockRestore();
});

/** `lead` has a task at work and holds a part of it, on the quick path; `helper` is its helper. `full`: no project may run anything, with dispatch on or off. */
async function missedWorld(full?: 'on' | 'off') {
  const driven = fixedClock(T0);
  const sleep = driven.sleep;
  /** The pauses somebody waits in right now, by their length. */
  const pauses = new Set<{ readonly ms: number }>();
  const clock = Object.assign(driven, {
    sleep: async (...[ms, signal]: Parameters<typeof sleep>) => {
      const pause = { ms };
      pauses.add(pause);
      try {
        await sleep(ms, signal);
      } finally {
        pauses.delete(pause);
      }
    },
  });
  const projects = fakeProjects();
  const find = projects.find.bind(projects);
  /** The project is archived, so its board is read-only; the conversation of a ferret is there, or cannot be read. */
  const now = { archived: false, readable: true, said: [] as object[] };
  const booted = await boot({
    clock,
    store: new StubAsksV2Store(),
    through: withAgendas,
    ...(full === undefined
      ? {}
      : { config: { 'board.yaml': { work: { dispatch: full, capacity: { defaultProject: { maxRunning: 0 } } } } } }),
    uses: {
      projects: Object.assign(projects, {
        find: async (id: never) => (now.archived ? { id, name: 'Shop', archivedAt: T0 } : await find(id)),
      }),
      conversation: Object.assign(fakeConversation(), {
        transcriptEvents: async () =>
          now.readable
            ? { ok: true, value: { events: now.said } }
            : { ok: false, error: { code: 'unavailable', message: 'the journal is busy' } },
      }),
    },
    realFerrets: {
      plugins: [ferrets, harnessPlugin, runnerPlugin] as never,
      fakes: { gate: new FakeGate(), vault: unusedVault },
    },
  });
  for (const each of [
    record('lead'),
    record('helper', 'lead'),
    { ...record('gone', 'lead'), state: 'stopped' as const },
  ])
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
  await post(`/v1/board/tasks/${id}/triage`, { triage: TINY }, 'ferret:lead');
  await post(`/v1/board/tasks/${id}`, { action: 'focus' }, 'ferret:lead');
  await clock.advance(SECOND);
  const task = async (of = id): Promise<Seen> =>
    (await host.request('GET', `/v1/board/tasks/${of}`, { headers: as('owner') })).json<{ task: Seen }>().task;
  const ferret = async () =>
    (await host.request('GET', '/v1/ferrets/lead', { headers: as('owner') })).json<{
      state: string;
      finishedAt?: string;
    }>();
  const signalDone = async (message?: string, by = 'lead') =>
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
    const waits = [...pauses].map(pause => pause.ms).join(', ');
    throw new Error(`never came: ${what}; the daemon stands in pauses of ${waits === '' ? 'no' : waits} ms`);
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
    /** The Board stands in a pause of `ms`. Another timer of the daemon says nothing of it: the clock moved before the pause began never ends it. */
    paused: async (ms: number) =>
      await until(`a pause of ${String(ms)} ms`, async () => [...pauses].some(pause => pause.ms === ms)),
    notes: async (of = id) =>
      (await task(of)).history.flatMap(event => (event.type === 'note' ? [event.text ?? ''] : [])),
    /** The ferret's done is answered, and the daemon stops before the Board has heard it, or has looked at its last turn. */
    lost: async (message?: string, by = 'lead') => {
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
    /** The planner looks once: in a full project what nobody works on waits for a slot. */
    plan: async () => {
      await host.runJob('board-work-plan');
    },
    sweep: async () => {
      await host.runJob('board-sweep');
    },
    state: () => host.state('ferrets'),
    now,
    stop: async () => await host.stop(),
  };
}

const LINK = { action: 'link', pr: 'https://github.com/acme/widgets/pull/7' };

describe('the daemon stopped right after it had answered a done', () => {
  test('the next start makes it up with the ferret’s own words, once, and starts nobody', async () => {
    const w = await missedWorld();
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
      const w = await missedWorld();
      await w.lost('built and tested');
      await w.clock.advance(HOUR);
      await w.start(job);
      const after = await w.task();
      expect(after.work.stage).toBe('done');
      expect(after.assignee).toBe('lead');
      await w.stop();
    });

  test('a pull request is still open: the done is recorded, and the task stays at work', async () => {
    const w = await missedWorld();
    await w.post(`/v1/board/tasks/${w.id}`, LINK, 'ferret:lead');
    await w.clock.advance(SECOND);
    await w.lost('PR is up');
    await w.start();
    const after = await w.task();
    expect(after.work.stage).toBe('work');
    expect(after.work.doneSignalledAt).toBeDefined();
    await w.stop();
  });

  test('the ferret gave no words: the stock sentence of its summary is not taken for its own', async () => {
    const w = await missedWorld();
    await w.lost();
    await w.start();
    expect((await w.task()).work.stage).toBe('done');
    expect(await w.notes()).toEqual(['signalled done']);
    await w.stop();
  });

  test('of a helper: it is made up as its word on the task, and moves nothing', async () => {
    const w = await missedWorld();
    await w.post(`/v1/board/tasks/${w.id}`, { action: 'assign', assignee: 'helper' });
    await w.post(`/v1/board/tasks/${w.id}`, { action: 'focus' }, 'ferret:helper');
    await w.clock.advance(SECOND);
    await w.lost('built and tested', 'helper');
    await w.start();
    await w.start();
    expect((await w.task()).work.stage).toBe('work');
    expect(await w.notes()).toEqual(['done: built and tested']);
    await w.stop();
  });

  test('it stopped even before the finish was written: the cause of the ferret’s end says it', async () => {
    const w = await missedWorld();
    await w.lost('built and tested');
    w.state().plant(FerretWaitFiles, JSON.stringify({ format: 1 }), 'lead');
    await w.start();
    expect((await w.ferret()).finishedAt).toBeUndefined();
    expect((await w.task()).work.stage).toBe('done');
    await w.stop();
  });
});

describe('a missed done leaves the task alone', () => {
  const untouched = async (between: (w: Awaited<ReturnType<typeof missedWorld>>) => Promise<void>) => {
    const w = await missedWorld();
    await w.lost('built and tested');
    await between(w);
    const before = await w.task();
    await w.start();
    const after = await w.task();
    expect(after.history).toEqual(before.history);
    expect(after.work.stage).toBe('work');
    await w.stop();
  };

  test('its lead went on and put it back to work since, because the owner wants it so', async () => {
    await untouched(async w => {
      await w.post(`/v1/board/tasks/${w.id}/stage`, { stage: 'built', reason: 'it looks right' }, 'ferret:lead');
      await w.clock.advance(SECOND);
      const back = { stage: 'work', reason: 'the colour is still wrong' };
      await w.post(`/v1/board/tasks/${w.id}/stage`, back, 'ferret:lead');
    });
  });

  test('its lead went on and moved it to built since', async () => {
    const w = await missedWorld();
    await w.lost('built and tested');
    await w.post(`/v1/board/tasks/${w.id}/stage`, { stage: 'built', reason: 'one look more' }, 'ferret:lead');
    const before = await w.task();
    await w.start();
    expect((await w.task()).history).toEqual(before.history);
    expect((await w.task()).work.stage).toBe('built');
    await w.stop();
  });

  test('but a move of its lead BEFORE the done is no reason: the done ends it', async () => {
    const w = await missedWorld();
    for (const stage of ['built', 'work'])
      await w.post(`/v1/board/tasks/${w.id}/stage`, { stage, reason: 'the colour is wrong' }, 'ferret:lead');
    await w.clock.advance(SECOND);
    await w.lost('built and tested');
    await w.start();
    expect((await w.task()).work.stage).toBe('done');
    await w.stop();
  });

  test('it was given to another ferret since', async () => {
    await untouched(
      async w => void (await w.post(`/v1/board/tasks/${w.id}`, { action: 'assign', assignee: 'helper' })),
    );
  });

  test('it went to another ferret since and came back: a new round', async () => {
    await untouched(async w => {
      const give = async (to: string) => await w.post(`/v1/board/tasks/${w.id}`, { action: 'assign', assignee: to });
      await give('helper');
      await w.clock.advance(SECOND);
      await give('lead');
    });
  });

  test('it finished more than 24 hours ago, and nobody knows when the daemon last ran', async () => {
    await untouched(async w => await w.clock.advance(25 * HOUR));
  });
});

test('a computer that was off for three days: the done from just before is made up', async () => {
  const w = await missedWorld();
  await w.start('board-sweep');
  await w.lost('built and tested');
  await w.clock.advance(72 * HOUR);
  await w.start();
  expect((await w.task()).work.stage).toBe('done');
  await w.stop();
});

describe('the Board’s write of a done fails', () => {
  test('once: it is there after the next try, with one note', async () => {
    const w = await missedWorld();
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
    const w = await missedWorld();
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
    const w = await missedWorld();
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
    const w = await missedWorld();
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
  const asked = async (w: Awaited<ReturnType<typeof missedWorld>>) => {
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
  const at = new Date(Date.parse(T0) + 2.5 * SECOND).toISOString();
  const question = { kind: 'message', role: 'user', text: 'On which day do we get new fruit?', timestamp: at };
  const answer = { kind: 'message', role: 'assistant', text: 'On Tuesdays.', timestamp: at };
  const change = {
    kind: 'tool-call',
    role: 'assistant',
    call: { id: '1', name: 'Edit', input: { file_path: '/shop/a.ts' } },
    timestamp: at,
  };

  test('it only answered a question: nothing at two starts', async () => {
    const w = await missedWorld();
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
    const w = await missedWorld();
    const id = await asked(w);
    w.now.said = [question, change, answer];
    w.now.readable = false;
    await w.lost('changed the day', 'lead');
    const before = (await w.task(id)).history;
    await w.start();
    expect((await w.task(id)).history).toEqual(before);
    w.now.readable = true;
    await w.paused(60 * SECOND);
    await w.clock.advance(60 * SECOND);
    await w.until('the note', async () => (await w.notes(id)).includes('done: changed the day'));
    await w.stop();
  });
});

/** The owner's own question, a Discovery at work with `lead`. */
const discovery = async (w: Awaited<ReturnType<typeof missedWorld>>): Promise<string> => {
  const made = await w.post('/v1/board/tasks', {
    ...NEW_TASK,
    title: 'Gate opening time',
    assignee: 'lead',
    ask: { text: 'When does the gate open?', source: 'owner' },
  });
  const id = made.json<{ task: { id: string } }>().task.id;
  await w.post(`/v1/board/tasks/${id}/triage`, { triage: { ...TINY, kind: 'find-out' } }, 'ferret:lead');
  await w.store.write(id as never, async current => ({
    task: { ...(current as object), work: { ...(current as Seen).work, topic: { ferret: 'lead', id: 'A7' } } } as never,
    result: undefined,
  }));
  await w.post(`/v1/board/tasks/${id}`, { action: 'focus' }, 'ferret:lead');
  await w.clock.advance(SECOND);
  expect((await w.task(id)).work.stage).toBe('work');
  return id;
};
const WORDS = 'The gate opens at seven.';
const NOT_TOLD = ': the owner does not have the result yet';
const answersTold = (w: Awaited<ReturnType<typeof missedWorld>>) =>
  w.everyAsk().filter(ask => JSON.stringify(ask).includes(WORDS) && ask.state === 'open');

for (const dispatch of ['off', 'on'] as const)
  describe(`a done while the task waits for a slot, dispatch ${dispatch}`, () => {
    /** Its ferret said done and ended, the Board did not hear it, and the planner lets the task wait. */
    const waiting = async () => {
      const w = await missedWorld(dispatch);
      const id = await discovery(w);
      await w.lost(WORDS, 'lead');
      await w.plan();
      expect((await w.task(id)).work.stage).toBe('stalled');
      return { ...w, id };
    };
    const ended = async (w: Awaited<ReturnType<typeof waiting>>) => {
      const after = await w.task(w.id);
      expect({ stage: after.work.stage, lane: after.laneId, answer: after.work.answer?.text }).toEqual({
        ...{ stage: 'done', lane: 'done', answer: WORDS },
      });
      expect((await w.notes(w.id)).filter(note => note.startsWith('done'))).toEqual([`done: ${WORDS}`]);
      // No item tells the owner, and the Board raises none: the result goes its one road, each step once. Nobody reads what goes to a ferret here.
      await w.sweep();
      await w.sweep();
      expect(answersTold(w)).toEqual([]);
      await w.sweep();
      // Its ferret said done, so it is over for good: nobody is told in its place, and the task has it.
      expect((await w.notes(w.id)).filter(note => note.endsWith(NOT_TOLD))).toEqual([
        `no ferret did it, so it stands here${NOT_TOLD}`,
      ]);
    };

    /** Its ferret said done, and the planner lets the task wait before the Board hears it: `hears` lets it. */
    const early = async () => {
      const w = await missedWorld(dispatch);
      const id = await discovery(w);
      const real = FerretTasks.prototype.signalled;
      let hears = (): void => undefined;
      const heard = new Promise<void>(resolve => {
        hears = resolve;
      });
      const ear = spyOn(FerretTasks.prototype, 'signalled').mockImplementation(async function (
        this: FerretTasks,
        ...said: Parameters<FerretTasks['signalled']>
      ) {
        await heard;
        return await real.apply(this, said);
      });
      deaf.push(ear);
      await w.signalDone(WORDS, 'lead');
      await w.until('the done', async () => ear.mock.calls.length === 1);
      await w.plan();
      expect((await w.task(id)).work.stage).toBe('stalled');
      return { ...w, id, hears };
    };

    test('the planner was faster than the done: the task ends, and its result is handed on once', async () => {
      const w = await early();
      w.hears();
      await w.until('the end', async () => (await w.task(w.id)).work.stage === 'done');
      await ended(w);
      await w.stop();
    });

    test('the task went to its helper before the done was heard: it is the word of its lead all the same, and ends it', async () => {
      const w = await early();
      await w.post(`/v1/board/tasks/${w.id}`, { action: 'assign', assignee: 'helper' });
      w.hears();
      await w.until('the word', async () => (await w.notes(w.id)).includes(`done: ${WORDS}`));
      const after = await w.task(w.id);
      expect([after.assignee, after.work.stage, after.work.answer?.text]).toEqual(['helper', 'done', WORDS]);
      await w.stop();
    });

    test('the done was missed and is made up at the next start: the same', async () => {
      const w = await waiting();
      await w.start();
      await ended(w);
      await w.stop();
    });

    test('an older Board only noted the done: the next start ends the task and writes no second note', async () => {
      const w = await waiting();
      await w.post(`/v1/board/tasks/${w.id}`, { action: 'note', text: `done: ${WORDS}` }, 'ferret:lead');
      await w.start();
      await ended(w);
      const { history } = await w.task(w.id);
      await w.start();
      expect((await w.task(w.id)).history).toEqual(history);
      await w.stop();
    });

    test('it was only noted, and the owner gave the task to another ferret since: it stays', async () => {
      const w = await waiting();
      await w.post(`/v1/board/tasks/${w.id}`, { action: 'note', text: `done: ${WORDS}` }, 'ferret:lead');
      await w.clock.advance(SECOND);
      await w.post(`/v1/board/tasks/${w.id}`, { action: 'assign', assignee: 'helper' });
      await w.start();
      const after = await w.task(w.id);
      expect([after.assignee, after.work.stage, after.work.answer]).toEqual(['helper', 'stalled', undefined]);
      await w.stop();
    });

    test('a done without a word ends it too, and the story says that no answer stands', async () => {
      const w = await missedWorld(dispatch);
      const id = await discovery(w);
      await w.lost(undefined, 'lead');
      await w.plan();
      await w.start();
      const after = await w.task(id);
      expect([after.work.stage, after.work.answer]).toEqual(['done', undefined]);
      expect(await w.notes(id)).toContain('signalled done');
      expect((await w.notes(id)).join()).toContain('a word on what it found');
      await w.stop();
    });

    test('a task that waits and was never done goes on waiting', async () => {
      const w = await waiting();
      const made = await w.post('/v1/board/tasks', {
        ...NEW_TASK,
        title: 'Second badge',
        assignee: 'lead',
        ask: { text: 'Make the second badge green.', source: 'session:lead' },
        parent: { id: (await w.task()).parent.id },
      });
      const other = made.json<{ task: { id: string } }>().task.id;
      await w.post(`/v1/board/tasks/${other}`, { action: 'claim' }, 'ferret:gone');
      await w.plan();
      const before = await w.task(other);
      expect(before.work.stage).toBe('stalled');
      await w.start();
      await w.plan();
      await ended(w);
      expect(await w.task(other)).toMatchObject({
        assignee: 'gone',
        work: { stage: 'stalled' },
        history: before.history,
      });
      await w.stop();
    });
  });
