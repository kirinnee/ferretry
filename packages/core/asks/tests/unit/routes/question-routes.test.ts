import { afterEach, describe, expect, it } from 'bun:test';
import { ferretStanding, ownerStanding } from '@ferretry/core-gate/contract/testing';
import type { AskId, FerretQuestions, OpenQuestions } from '../../../contract/v2/index.ts';
import { agendaAll } from '../../../cli/lib/all.ts';
import { isTextElsewhere, type QuestionReads, questionRoutes } from '../../../daemon/lib/routes/question-routes.ts';
import { asksHalf } from '../../support/daemon/asks-half.ts';

const halves: { close(): Promise<void> }[] = [];
afterEach(async () => {
  for (const half of halves.splice(0)) await half.close();
});

/** Board's questions about F12 (the plan) and F13 (a result), and the ferrets of a task. */
const world = async (
  ferretsOf?: (task: string) => Promise<readonly string[]>,
  tasksOf?: (ferret: string) => Promise<readonly string[]>,
) => {
  const half = await asksHalf({
    'agenda.context:board': {
      focusOf: async () => null,
      ...(ferretsOf === undefined ? {} : { ferretsOf }),
      ...(tasksOf === undefined ? {} : { tasksOf }),
    },
  } as never);
  halves.push(half);
  const asks = half.asksV2For('board');
  const topic = (await asks.standingTopic?.({ key: 'shop', title: 'Shop', premise: 'The made-up shop.' })) as AskId;
  const ask = async (title: string, task: string) =>
    (await asks.raiseAgenda?.(
      {
        agenda: {
          title,
          topic,
          premise: `Why ${title}.`,
          context: '',
          whereWeAre: 'It waits.',
          rounds: [{ action: { type: 'got-it' }, after: 'It is put away.' }],
          links: { tasks: [task], artifacts: [] },
        },
        urgency: 1,
      },
      { requestId: `r-${task}`, raiseKey: `board.test:${task}` },
    )) as AskId;
  const two = async (title: string, tasks: string[]) =>
    await asks.raiseAgenda?.(
      {
        agenda: {
          title,
          topic,
          premise: `Why ${title}.`,
          context: '',
          whereWeAre: 'It waits.',
          rounds: [{ action: { type: 'got-it' }, after: 'It is put away.' }],
          links: { tasks, artifacts: [] },
        },
        urgency: 1,
      },
      { requestId: `r-${title}`, raiseKey: `board.test:${title}` },
    );
  const list = async (query: Record<string, string> = {}, standing?: Parameters<typeof half.call>[3]) =>
    await half.call('GET /v1/questions', {}, undefined, standing, undefined, query);
  const titles = async (query?: Record<string, string>) =>
    (await list(query)).json<OpenQuestions>().questions.map(each => each.read.agenda.title);
  return { half, asks, ask, two, list, titles };
};

describe('GET /v1/questions', () => {
  it('gives the owner every open agenda that waits on them, whole, and none that was answered', async () => {
    const w = await world();
    const plan = await w.ask('the plan', 'F12');
    await w.ask('the result', 'F13');
    expect((await w.titles()).toSorted()).toEqual(['the plan', 'the result']);
    const body = (await w.list()).json<OpenQuestions>();
    expect(body.more).toBe(false);
    expect(body.questions.every(each => each.read.etag !== '' && each.at !== '')).toBe(true);
    await w.asks.close(plan, { reason: 'withdrawn' }, { requestId: 'c1' });
    expect(await w.titles()).toEqual(['the result']);
  });

  it('narrows to a task, and to the tasks a ferret holds or works on', async () => {
    const w = await world(async task => (task === 'F13' ? ['f1', 'f3'] : ['f3']));
    await w.ask('the plan', 'F12');
    await w.ask('the result', 'F13');
    expect(await w.titles({ task: 'F12' })).toEqual(['the plan']);
    expect(await w.titles({ ferret: 'f1' })).toEqual(['the result']);
    expect((await w.titles({ ferret: 'f3' })).toSorted()).toEqual(['the plan', 'the result']);
    expect(await w.titles({ ferret: 'f2' })).toEqual([]);
  });

  it('leaves out the small agenda of a sign-in whose own question is drawn, and keeps the one that is said nowhere else', async () => {
    const w = await world();
    const accounts = w.half.asksV2For('accounts');
    const raise = async (kind: 'task' | 'notice', title: string) => {
      const key = `accounts.test:${kind}`;
      const id = await accounts.raise(
        {
          kind,
          title,
          why: `Why ${title}.`,
          howToResolve: `Do this for ${title}.`,
          urgency: 2,
          about: { kind: 'ferret', ref: 'f1' },
          raisedBy: 'daemon',
        },
        { requestId: `raise-${kind}`, raiseKey: key },
      );
      await accounts.oneOff?.({
        key,
        title,
        premise: `Why ${title}.`,
        context: 'It waits.',
        after: 'It closes by itself.',
      });
      return id;
    };
    const approval = await raise('task', 'a sign-in to approve');
    await raise('notice', 'a prompt on the phone');
    expect(await w.titles()).toEqual(['a prompt on the phone']);
    const [notice] = (await w.list()).json<OpenQuestions>().questions;
    expect(notice?.howTo).toBe('Do this for a prompt on the phone.');
    // Once the question itself is gone, what is left of it is said again rather than lost.
    await accounts.close(approval, { reason: 'withdrawn' }, { requestId: 'close-it' });
    expect((await w.titles()).toSorted()).toEqual(['a prompt on the phone', 'a sign-in to approve']);
  });

  it('leaves out a held change, which has its own box and takes no answer here, and only the kernel’s', async () => {
    const w = await world();
    for (const raiser of ['kernel', 'board']) {
      const asks = w.half.asksV2For(raiser);
      const topic = (await asks.standingTopic?.({ key: raiser, title: raiser, premise: 'Made up.' })) as AskId;
      const agenda = {
        title: `a change from ${raiser}`,
        topic,
        premise: 'Why it waits.',
        context: '',
        whereWeAre: 'It waits.',
        rounds: [{ action: { type: 'got-it' as const }, after: 'It is put away.' }],
        links: { tasks: [], artifacts: [] },
      };
      const meta = { requestId: `h-${raiser}`, raiseKey: 'config-held:0a1b2c' };
      expect(await asks.raiseAgenda?.({ agenda, urgency: 1 }, meta)).toBeString();
    }
    expect(await w.titles()).toEqual(['a change from board']);
  });

  it('a machine that cannot say whose a task is still answers', async () => {
    const w = await world(async () => {
      throw new Error('tasks are not there');
    });
    await w.ask('the plan', 'F12');
    expect(await w.titles({ ferret: 'f1' })).toEqual([]);
    const older = await world();
    await older.ask('the plan', 'F12');
    expect(await older.titles({ ferret: 'f1' })).toEqual([]);
  });

  it('an item that cannot be looked up whole stays for the owner, and is left out for a ferret', async () => {
    const reads = {
      find: async () => ({ rows: [{ id: 'A2', at: '2026-12-25T12:00:00.000Z', raiser: 'board' }], next: null }),
      show: async () => {
        throw new Error('the item cannot be looked up');
      },
      readAgenda: async () => ({
        ...{ id: 'A2', state: 'open' },
        agenda: { title: 'the plan', links: { tasks: ['F12'], artifacts: [] } },
      }),
      ferretsOf: async () => ['f1'],
    } as unknown as QuestionReads;
    const count = async (standing: object, query: Readonly<Record<string, string>>) => {
      const request = { query: new Map(Object.entries(query).map(([name, value]) => [name, [value]])) };
      const answer = await questionRoutes(reads)['GET /v1/questions']({ request, ...standing } as never);
      return (JSON.parse(answer.body) as OpenQuestions).questions.length;
    };
    expect(await count(ownerStanding(), {})).toBe(1);
    expect(await count(ferretStanding('f1' as never), { ferret: 'f1' })).toBe(0);
  });

  it('says the text of a design is elsewhere, worked out from its raiser and its key, and of nothing else', async () => {
    expect(isTextElsewhere('board', 'board.design:F12:v3')).toBe(true);
    expect(isTextElsewhere('board', 'board.spec:F12:v3')).toBe(false);
    // A key that could not be read is no guess for a yes: closed.
    expect(isTextElsewhere('board', undefined)).toBe(true);
    expect(isTextElsewhere(undefined, undefined)).toBe(false);
    expect(isTextElsewhere('f1', 'board.design:F12:v3')).toBe(false);
    expect(isTextElsewhere(undefined, 'board.design:F12:v3')).toBe(false);
    const read = (action: object, lead?: string) => ({
      id: 'A2',
      state: 'open',
      ...(lead === undefined ? {} : { lead }),
      action,
      agenda: { title: 'the design', links: { tasks: ['F12'], artifacts: [] } },
    });
    const ask = async (key: string | 'throws', action: object, lead?: string) => {
      const reads = {
        find: async () => ({ rows: [{ id: 'A2', at: '2026-12-25T12:00:00.000Z', raiser: 'board' }], next: null }),
        show: async () => {
          if (key === 'throws') throw new Error('the machine is busy');
          return { raiseKey: key };
        },
        readAgenda: async () => read(action, lead),
        ferretsOf: async () => ['f1'],
      } as unknown as QuestionReads;
      const request = { query: new Map<string, string[]>() };
      const answer = await questionRoutes(reads)['GET /v1/questions']({ request, ...ownerStanding() } as never);
      return (JSON.parse(answer.body) as OpenQuestions).questions[0]?.textElsewhere;
    };
    const choice = { type: 'choice', options: [{ id: 'approve', label: 'Approve' }] };
    expect(await ask('board.design:F12:v3', choice)).toBe(true);
    expect(await ask('board.spec:F12:v3', choice)).toBeUndefined();
    expect(await ask('board.design:F12:v3', { type: 'got-it' })).toBeUndefined();
    expect(await ask('board.design:F12:v3', choice, 'f1')).toBeUndefined();
    // The read of the item fails while the question was read: no press on a guess.
    expect(await ask('throws', choice)).toBe(true);
    expect(await ask('throws', { type: 'got-it' })).toBeUndefined();
  });

  it('finds a ferret\u2019s own question by its tasks, even when more than a hundred others wait on the owner before it', async () => {
    const w = await world(
      async task => (task === 'F900' ? ['f1'] : ['f2']),
      async ferret => (ferret === 'f1' ? ['F900'] : []),
    );
    // The ferret\u2019s own is the OLDEST: the machine\u2019s first hundred (newest first) hold none of it.
    await w.ask('the plan of the ferret', 'F900');
    for (let at = 0; at < 130; at += 1) await w.ask(`other ${String(at)}`, `F${String(1000 + at)}`);
    const mine = (await w.list({ ferret: 'f1' }, ferretStanding('f1' as never))).json<FerretQuestions>();
    expect(mine.questions.map(each => each.title)).toEqual(['the plan of the ferret']);
    expect(mine.more).toBe(false);
    // The owner still reads the machine's page of a hundred, and is told there is more.
    const all = (await w.list()).json<OpenQuestions>();
    expect(all.questions).toHaveLength(100);
    expect(all.more).toBe(true);
  });

  it('a ferret with no task is told of none, and a machine that does not know its tasks gives the machine\u2019s page', async () => {
    const none = await world(
      async () => ['f1'],
      async () => [],
    );
    await none.ask('a plan', 'F12');
    expect(
      (await none.list({ ferret: 'f1' }, ferretStanding('f1' as never))).json<FerretQuestions>().questions,
    ).toEqual([]);
    const unknown = await world(async () => ['f1']);
    await unknown.ask('a plan', 'F12');
    expect(
      (await unknown.list({ ferret: 'f1' }, ferretStanding('f1' as never)))
        .json<FerretQuestions>()
        .questions.map(each => each.title),
    ).toEqual(['a plan']);
  });

  it('finding is no leave to read: not what the ferret raised itself, nor a task that is no longer its own', async () => {
    const read = (id: string, lead: string, tasks: string[]) => ({
      ...{ id, state: 'open', lead },
      agenda: { title: `question ${id}`, links: { tasks, artifacts: [] } },
    });
    const all = [read('A1', 'board', ['F1', 'F2']), read('A2', 'f1', ['F1']), read('A3', 'board', ['F2'])];
    const asked: unknown[] = [];
    const reads = {
      find: async () => Promise.reject(new Error('the machine is not asked')),
      waitingAbout: async (tasks: readonly string[], limit: number) => {
        asked.push([tasks, limit]);
        return { rows: all.map(each => ({ id: each.id, at: '2026-12-25T12:00:00.000Z' })), next: 'more' };
      },
      tasksOf: async () => ['F1', 'F2'],
      show: async () => undefined,
      readAgenda: async (id: string) => all.find(each => each.id === id),
      ferretsOf: async (task: string) => (task === 'F1' ? ['f1'] : ['f2']),
    } as unknown as QuestionReads;
    const request = { query: new Map([['ferret', ['f1']]]) };
    const answer = await questionRoutes(reads)['GET /v1/questions']({
      request,
      ...ferretStanding('f1' as never),
    } as never);
    expect(JSON.parse(answer.body)).toEqual({
      questions: [{ id: 'A1', title: 'question A1', tasks: ['F1'] }],
      more: true,
    });
    expect(asked).toEqual([[['F1', 'F2'], 100]]);
  });

  it('a ferret with no task gets an empty page and nothing is looked for', async () => {
    const looked = async () => Promise.reject(new Error('nothing is to be looked for'));
    const reads = { find: looked, waitingAbout: looked, tasksOf: async () => [] } as unknown as QuestionReads;
    const request = { query: new Map([['ferret', ['f1']]]) };
    const answer = await questionRoutes(reads)['GET /v1/questions']({
      request,
      ...ferretStanding('f1' as never),
    } as never);
    expect(JSON.parse(answer.body)).toEqual({ questions: [], more: false });
  });

  it('fy agenda all names the newest of more questions than it lists, and counts the older ones', async () => {
    const tasks = Array.from({ length: 8 }, (_, at) => `F${String(50 + at)}`);
    const w = await world(
      async () => ['f1'],
      async () => tasks,
    );
    for (const [at, task] of tasks.entries()) await w.ask(`matter ${String(at)}`, task);
    const client = {
      call: async (route: string, given?: { params?: Record<string, string>; query?: Record<string, string> }) => {
        const answer = await w.half.call(
          route,
          given?.params ?? {},
          undefined,
          ferretStanding('f1' as never),
          undefined,
          given?.query ?? {},
        );
        if (answer.status >= 400) throw new Error(`${route}: ${String(answer.status)}`);
        return answer.json<unknown>();
      },
    };
    const page = await agendaAll(
      client as never,
      {
        ferret: 'f1',
        helper: false,
        nowMs: Date.now(),
        signal: new AbortController().signal,
      } as never,
    );
    const named = [...JSON.stringify(page).matchAll(/has asked the owner: matter (\d)/gu)].map(found => found[1]);
    expect(named).toEqual(['7', '6', '5', '4', '3']);
    expect(JSON.stringify(page)).toContain('…and 3 more the owner was asked about your tasks.');
  });

  it('a ferret whose tasks cannot be read gets the machine’s page, as before', async () => {
    const w = await world(
      async () => ['f1'],
      async () => Promise.reject(new Error('tasks are not there')),
    );
    await w.ask('a plan', 'F12');
    const own = (await w.list({ ferret: 'f1' }, ferretStanding('f1' as never))).json<FerretQuestions>();
    expect(own.questions.map(each => each.title)).toEqual(['a plan']);
  });

  it('reads more questions than it takes at once, and still gives them all, newest first', async () => {
    const w = await world();
    for (let at = 0; at < 14; at += 1) await w.ask(`q${String(at)}`, `F${String(100 + at)}`);
    const titles = await w.titles();
    expect(titles).toHaveLength(14);
    expect([...titles].toSorted()).toEqual(Array.from({ length: 14 }, (_, at) => `q${String(at)}`).toSorted());
  });

  it('is the owner’s, and a ferret’s only for its own tasks: any other asking is told it is not there', async () => {
    const w = await world(async task => (task === 'F12' ? ['f1'] : ['f3']));
    await w.ask('the plan', 'F12');
    await w.ask('the result', 'F13');
    expect((await w.list({}, ferretStanding('f1' as never))).status).toBe(404);
    expect((await w.list({ ferret: 'f3' }, ferretStanding('f1' as never))).status).toBe(404);
    expect((await w.list({ task: 'F12' }, ferretStanding('f1' as never))).status).toBe(404);
    const own = await w.list({ ferret: 'f1' }, ferretStanding('f1' as never));
    expect(own.status).toBe(200);
    // What a ferret reads of its own: the title and the task, and no word of the question or of what the owner answered.
    const body = own.json<FerretQuestions>();
    expect(body.questions.map(each => ({ title: each.title, tasks: each.tasks }))).toEqual([
      { title: 'the plan', tasks: ['F12'] },
    ]);
    expect(Object.keys(body.questions[0] ?? {}).toSorted()).toEqual(['id', 'tasks', 'title']);
    expect(JSON.stringify(body)).not.toContain('Why the plan');
    expect(JSON.stringify(body)).not.toContain('rounds');
    // An item on two tasks names only the one that is its own.
    await w.two('both', ['F12', 'F13']);
    const two = (await w.list({ ferret: 'f1' }, ferretStanding('f1' as never))).json<FerretQuestions>();
    expect(two.questions.find(each => each.title === 'both')?.tasks).toEqual(['F12']);
  });
});
