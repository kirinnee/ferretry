import { describe, expect, test } from 'bun:test';
import { AskAnsweredV2, type AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import { StubAsksV2Store, withAgendas } from '@ferretry/core-asks/contract/v2/testing';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { queuedMessageInstruction } from '@ferretry/plugin-conversation/contract';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import type { Instant } from '@ferretry/std';
import { requiredSections, RoundRoles, toReadOf, triageDepth } from '../../../contract/index.ts';
import { onHisLeave } from '../../../daemon/lib/work/his-yes.ts';
import { APPROVED_SPEC } from '../../support/work.ts';
import { triage } from '../../unit/work/fixtures.ts';
import { as, boot, makeTask } from './harness.ts';

/**
 * A lead that builds before its task is at work, or with no rounds, over the real Board half: a turn ends, and what the lead and the
 * owner read is looked at. The transcript, git and whoever runs the rounds are made up.
 */
const LEAD = ferretId('f1');
const HELPER = ferretId('h1');
const FOLDER = '/work/f1';
const TOPIC = { ferret: 'f1', id: 'A7' };

type Event = Parameters<ReturnType<typeof fakeConversation>['setEvents']>[1][number];
const edit = (path: string): Event =>
  ({ kind: 'tool-call', role: 'assistant', call: { id: 'c1', name: 'Edit', input: { file_path: path } } }) as Event;
const shell = (command: string): Event =>
  ({ kind: 'tool-call', role: 'assistant', call: { id: 'c2', name: 'Bash', input: { command } } }) as Event;

const world = async (
  work: Record<string, unknown> = { stage: 'triage' },
  through: (view: AsksApiV2) => AsksApiV2 = view => view,
) => {
  const machine = { oneRuntime: false, started: false as boolean, changed: [] as string[] };
  const rounds = implementDaemon(
    definePlugin({
      id: 'rounds',
      title: 'Rounds (fake)',
      version: '5.0.0',
      api: 5,
      core: false,
      kinds: [],
      hooks: { takes: [{ hook: RoundRoles }] },
    }),
    {
      build: () => ({
        hooks: {
          'board.round-roles': () => [
            {
              id: 'rounds',
              item: {
                oneRuntime: async () => machine.oneRuntime,
                runtimes: async () => ['haiku-one', 'sonnet-two'],
                started: async () => machine.started,
              },
            },
          ],
        },
      }),
    },
  );
  let viewed: AsksApiV2 | undefined;
  const ferrets = new FakeFerrets();
  ferrets.add({ id: LEAD, name: 'nova', folder: FOLDER, runtime: 'haiku-one' as never });
  ferrets.add({ id: HELPER, parent: LEAD, folder: FOLDER });
  const time = { now: () => '2026-11-06T09:00:00.000Z' as Instant };
  const talk = fakeConversation({ now: () => time.now() });
  const base = await boot({
    store: new StubAsksV2Store(),
    through: view => {
      viewed = withAgendas(view);
      return through(viewed);
    },
    uses: { conversation: talk },
    realFerrets: { plugins: [rounds] as never, fakes: { ferrets } },
    spawn: (_program, args) => {
      const said = (stdout: string) => ({ stdout, stderr: '', exitCode: 0, signal: null });
      if (args.includes('--is-inside-work-tree')) return said('true\n');
      if (args.includes('--show-prefix')) return said('\n');
      if (args.includes('-g')) {
        const now = String(Math.floor(Date.now() / 1000) + 60);
        return said(`${'a'.repeat(40)}\0HEAD@{${now}}\0commit: the change\0${now}\n`);
      }
      if (args.includes('for-each-ref')) return said('refs/heads/main\n');
      if (args.includes('rev-list')) return said(`${'a'.repeat(40)}\n`);
      if (args.includes('diff')) return said(machine.changed.map(path => `3\t1\t${path}\0`).join(''));
      return said(args.includes('HEAD') ? `${'a'.repeat(40)}\n` : '');
    },
  });
  time.now = () => base.host.clock.now();
  await base.host.request('PUT', '/v1/board/projects/unfiled/switch', { body: { on: true }, headers: as('owner') });
  const made = await makeTask(base.host);
  await base.store.write(made.id as never, async current => ({
    task: { ...(current as object), work: { kind: 'make', topic: TOPIC, ...work } } as never,
    result: undefined,
  }));
  /** One turn of a ferret: what opened it, what it did, and its end. A second end of the same turn is `again`. */
  const again = async (ferret = LEAD) => {
    await base.observe('turn.ended', { ferret, turn: 't1', outcome: 'completed', endedAt: new Date().toISOString() });
    await base.host.settle();
  };
  const turn = async (opener: string, events: readonly Event[], ferret = LEAD) => {
    await base.host.clock.advance(1_000);
    const timestamp = base.host.clock.now();
    talk.setEvents(ferret, [{ kind: 'message', role: 'user', text: opener, timestamp } as Event, ...events]);
    await base.host.clock.advance(1_000);
    await again(ferret);
  };
  const read = async (ferret = LEAD) => (await talk.sends(ferret)).sends.map(sent => sent.message);
  const items = () => base.everyAsk().filter(ask => ask.raiseKey?.startsWith('board.built-first:'));
  const press = async (choice: string) => {
    const open = items().find(ask => ask.state === 'open');
    if (open === undefined) throw new Error('there is no open item');
    await base.ownerAnswer(open.id, choice);
    const answer = base.asks.answers.filter(each => each.ask === open.id).at(-1);
    for (let twice = 0; twice < 2; twice += 1) {
      base.host.emit(AskAnsweredV2, { ask: open.id as never, answerId: answer?.answerId as never, raiser: 'board' });
      await base.host.settle();
    }
  };
  const put = async (block: Record<string, unknown>) =>
    await base.store.write(made.id as never, async current => ({
      task: { ...(current as object), work: { kind: 'make', topic: TOPIC, ...block } } as never,
      result: undefined,
    }));
  /** An item as the Board raised it BEFORE a lead was left to decide: two presses. It stands in Asks still, and can be answered. */
  const oldItem = async (kind: 'before' | 'work' = 'before') => {
    await viewed?.raiseAgenda?.(
      {
        agenda: {
          title: 'Not looked at: Badge colour',
          premise: 'nova changed files in its folder, but the task has no plan you said yes to.',
          context: '- nova changed files in its folder, but the task has no plan you said yes to.',
          whereWeAre: 'It stands where it was.',
          rounds: [
            {
              action: {
                type: 'choice',
                options: [
                  { id: 'review', label: 'Have it reviewed', detail: 'You get a short plan for your yes.' },
                  { id: 'leave-open', label: 'Leave it', detail: 'Nothing moves, and nothing is taken back.' },
                ],
                recommended: 'review',
                why: 'Only the ferret that wrote it has seen it.',
              },
              after: 'nova is told what you pressed.',
            },
          ],
          links: { tasks: [made.id], artifacts: [] },
        },
        urgency: 1,
      } as never,
      { requestId: `old-item-${kind}`, raiseKey: `board.built-first:${made.id}:${kind}` },
      'f1',
    );
  };
  return { ...base, id: made.id, machine, talk, turn, again, read, items, press, put, ferrets, oldItem };
};

/** The plan of a small task, sent as its ferret sends it; `decision` is its one line under Decisions. */
const writePlan = async (w: Awaited<ReturnType<typeof world>>, decision = '- as it was [rule]') => {
  const record = triage();
  const said: Readonly<Record<string, string>> = {
    Decisions: decision,
    'Done when': '- G1: the time stands first',
    'Built check': '- run: `bun test` (proves G1)',
  };
  const markdown = requiredSections(record.kind, triageDepth(record))
    .map(name => `## ${name}\n\n${said[name] ?? 'said'}\n`)
    .join('\n');
  return await w.host.request('PUT', `/v1/board/tasks/${w.id}/spec`, {
    body: { markdown: `# Spec\n\n${markdown}` },
    headers: as('ferret:f1'),
  });
};

/** One answered item of the lead's, as Asks reads it: it names no task and lies on a small topic of its own. */
const pressed = (choice = 'build-it', text?: string) => {
  const clock = { at: '', dark: false };
  const agenda = () => ({
    id: 'A900',
    etag: 'A900.v3',
    topic: 'A899',
    agenda: {
      context: '',
      links: { tasks: [], artifacts: [] },
      rounds: [
        {
          action: {
            type: 'choice',
            options: [
              { id: 'build-it', label: 'Build it', detail: 'The time stands first on small cards. Large cards stay.' },
              { id: 'no', label: 'No', detail: 'The cards stay as they are.' },
            ],
          },
          reply: {
            at: clock.at,
            by: 'device:phone',
            answer: { effect: 'choose', choice, version: 1, ...(text === undefined ? {} : { text }) },
          },
        },
      ],
    },
  });
  const through = (view: AsksApiV2): AsksApiV2 =>
    new Proxy(view, {
      get: (target, name) => {
        if (name === 'find')
          return async (query: { in?: string }) => {
            if (clock.dark) throw new Error('the store is busy');
            return query.in === 'ferret:f1' && clock.at !== ''
              ? { rows: [{ id: 'A900', raiser: 'f1', at: clock.at }], next: null }
              : await target.find(query as never);
          };
        if (name === 'readAgenda') return async (id: string) => (id === 'A900' ? agenda() : undefined);
        if (name === 'child') return async () => ({ rows: [], next: null });
        const value = Reflect.get(target, name) as unknown;
        return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value;
      },
    });
  const press = (w: { host: { clock: { now(): string } } }): void => {
    clock.at = w.host.clock.now();
  };
  return { through, press, dark: (is: boolean) => Object.assign(clock, { dark: is }) };
};

const WISH = 'On the small cards, show the time first.';

/** The lead has ended on its own (it said done) before the Board could send it back: the one case in which the owner is told. */
const endsByItself = (w: Awaited<ReturnType<typeof world>>): void => {
  w.ferrets.add({
    ...{ id: LEAD, name: 'nova', folder: FOLDER, runtime: 'haiku-one' as never },
    state: 'stopped' as const,
    cause: { kind: 'completed' } as never,
  });
  w.ferrets.setCauses(LEAD, {
    kind: 'read',
    causes: [{ at: '2026-11-06T08:00:00.000Z', act: 'stop', actor: { kind: 'ferret', id: 'f1' }, bootId: 'b1' }],
  } as never);
};

describe('a lead that builds before its task is at work', () => {
  test('the run’s own case: New, code in 24 seconds, no word of a plan — one message with the steps', async () => {
    const w = await world({ stage: 'triage', triage: triage() });
    await w.turn(WISH, [edit(`${FOLDER}/src/card.ts`)]);
    const [message, ...more] = await w.read();
    expect(more).toEqual([]);
    expect(message).toStartWith(`You changed files, but &${w.id} has no plan the owner said yes to`);
    expect(message).toContain(`fy task stage ${w.id} spec --reason`);
    expect(message).toContain(`fy task spec ${w.id} --file /tmp/plan-${w.id}.md`);
    expect(message).toContain('Then build it, run its checks');
    expect(message).not.toMatch(/\bloops?\b|\brounds?\b|review/iu);
    // The same end told twice is one message.
    await w.again();
    expect(await w.read()).toHaveLength(1);
    expect(w.items()).toHaveLength(0);
    await w.host.stop();
  });

  test('a lead that signalled done before the Board could send it back: it stands on the task at once, nothing is typed into it, and nothing after the owner’s own stop', async () => {
    const ended = {
      ...{ id: LEAD, name: 'nova', folder: FOLDER, runtime: 'haiku-one' as never },
      state: 'stopped' as const,
      cause: { kind: 'completed' } as never,
    };
    const byItself = await world({ stage: 'triage', triage: triage() });
    byItself.ferrets.add(ended);
    byItself.ferrets.setCauses(LEAD, {
      kind: 'read',
      causes: [{ at: '2026-11-06T08:00:00.000Z', act: 'stop', actor: { kind: 'ferret', id: 'f1' }, bootId: 'b1' }],
    } as never);
    await byItself.turn(WISH, [edit(`${FOLDER}/src/card.ts`)]);
    expect(await byItself.read()).toEqual([]);
    const toRead = async (w: typeof byItself) => toReadOf((await w.store.get(w.id as never)) as never);
    expect(await toRead(byItself)).toEqual([expect.stringContaining('the task has no plan')]);
    // A second look at the same end says nothing more.
    await byItself.again();
    expect(await toRead(byItself)).toHaveLength(1);
    expect(byItself.items()).toEqual([]);
    await byItself.host.stop();

    const byOwner = await world({ stage: 'triage', triage: triage() });
    byOwner.ferrets.add({ ...ended, cause: { kind: 'stopped' } as never });
    byOwner.ferrets.setCauses(LEAD, {
      kind: 'read',
      causes: [{ at: '2026-11-06T08:00:00.000Z', act: 'stop', actor: { kind: 'owner' }, bootId: 'b1' }],
    } as never);
    await byOwner.turn(WISH, [edit(`${FOLDER}/src/card.ts`)]);
    expect([await toRead(byOwner), byOwner.items()]).toEqual([[], []]);
    await byOwner.host.stop();
  });

  test('the rehearsal’s own events: the Board’s line about the new task comes after the wish and opens the turn', async () => {
    const w = await world();
    const line = `&${w.id} is the owner's own ask, so it is triaged before a helper starts on it: run \`fy task triage &${w.id} --kind <find-out|make|act|watch>\``;
    await w.talk.send(LEAD, { kind: 'owner' }, { message: WISH });
    await w.talk.send(LEAD, { kind: 'owner' }, { message: line, sendId: 'board-triage-f1' });
    await w.turn(line, [
      shell('cat /state/turns/turn-001.md'),
      shell('git status --short && git ls-files | head -100'),
      shell(`fy task triage '&${w.id}' --kind make --size small --risk low 2>&1; bun test 2>&1 | tail -5`),
      edit(`${FOLDER}/src/preview.js`),
      { kind: 'message', role: 'assistant', text: 'I added it, with tests and docs. All 18 tests pass.' } as Event,
    ]);
    const told = (await w.read()).slice(2);
    expect(told).toHaveLength(1);
    expect(told[0]).toStartWith(`You changed files, but &${w.id} has no plan the owner said yes to`);
    await w.host.stop();
  });

  test.each([
    ['as a paste', (message: string) => `<pasted_content id="p1">\n${message}\n</pasted_content id="p1">`],
    [
      'as a file to read',
      (_message: string, id: string, time: number) =>
        queuedMessageInstruction(`/state/channel/queued-board-built-first-${id}-before-${String(time)}.md`),
    ],
  ])('our message handed over %s and only answered: the next message, then nothing more', async (_name, handed) => {
    const w = await world();
    await w.turn(WISH, [edit('src/card.ts')]);
    await w.turn(handed((await w.read())[0] ?? '', w.id, 1), []);
    expect(await w.read()).toHaveLength(2);
    await w.turn(handed((await w.read())[1] ?? '', w.id, 2), []);
    expect(await w.read()).toHaveLength(2);
    expect(w.items()).toHaveLength(0);
    await w.host.stop();
  });

  test('once its plan is sent it is quiet: the owner has it', async () => {
    const w = await world({ stage: 'triage', triage: triage() });
    await w.turn(WISH, [edit('src/card.ts')]);
    const { approved: _yes, ...waiting } = APPROVED_SPEC;
    await w.put({ stage: 'spec', triage: triage(), spec: waiting });
    await w.turn((await w.read())[0] ?? '', [edit('src/card.ts')]);
    expect(await w.read()).toHaveLength(1);
    expect(w.items()).toHaveLength(0);
    await w.host.stop();
  });

  test('two messages and nothing done, then silence: the lead decides, no item for the owner, never a third message', async () => {
    const w = await world();
    await w.turn(WISH, [edit('src/card.ts')]);
    await w.turn((await w.read())[0] ?? '', []);
    expect(await w.read()).toHaveLength(2);
    expect(w.items()).toHaveLength(0);
    await w.turn((await w.read())[1] ?? '', []);
    await w.turn('and make it blue', [edit('src/card.ts')]);
    await w.turn('go on', [edit('src/card.ts')]);
    expect(await w.read()).toHaveLength(2);
    expect(w.items()).toHaveLength(0);
    await w.jobs.get('board-sweep')?.run(new AbortController().signal);
    expect(w.items()).toHaveLength(0);
    await w.host.stop();
  });

  test('a plan with its yes stands in Ready also when its ferret changes a file: its lead reads that once, and puts itself on it', async () => {
    const w = await world({ stage: 'work', triage: triage(), spec: APPROVED_SPEC });
    const now = async () => await w.store.get(w.id as never);
    // The ferret has it in focus and owns it; nobody is on it.
    const focused = await w.host.request('POST', `/v1/board/tasks/${w.id}`, {
      body: { action: 'focus' },
      headers: as('ferret:f1'),
    });
    expect(focused.status).toBe(200);
    await w.store.write(w.id as never, async current => ({
      task: { ...(current as object), owner: LEAD, assignee: null, laneId: 'ready' } as never,
      result: undefined,
    }));
    await w.turn('look at it', [shell('rg card src')]);
    expect((await now())?.assignee).toBeNull();
    await w.turn('go on', [edit('src/card.ts')]);
    await w.again();
    await w.turn('go on', [edit('src/card.ts')]);
    expect((await now())?.assignee).toBeNull();
    const said = 'its ferret changed a file for it, and nobody is on it';
    expect((await now())?.history.filter(event => event.type === 'note' && event.text === said)).toHaveLength(1);
    const rules = w.contribution('ferret.work-rule') as readonly {
      readonly item: { note(ferret: string): Promise<string | undefined> };
    }[];
    const beside = async () => (await Promise.all(rules.map(async rule => await rule.item.note(LEAD)))).join('');
    expect(await beside()).toContain(`has your first change and nobody is on it (next: fy task claim ${w.id})`);
    expect(await beside()).not.toContain('Since your last turn');
    await w.host.stop();
  });

  test('Leave it on an item raised before: nothing moves, the task says so, and nobody is asked again', async () => {
    const w = await world();
    await w.oldItem();
    await w.press('leave-open');
    await w.turn('go on', [edit('src/card.ts')]);
    expect(w.items()).toHaveLength(1);
    const task = await w.store.get(w.id as never);
    expect(task?.work.stage).toBe('triage');
    expect(JSON.stringify(task?.history)).toContain('the owner leaves it as it is');
    await w.host.stop();
  });

  test('Have it reviewed on an item raised before: its lead is sent for a plan once, and no new item comes', async () => {
    const w = await world();
    await w.turn(WISH, [edit('src/card.ts')]);
    await w.oldItem();
    const before = (await w.read()).length;
    await w.press('review');
    const told = (await w.read()).slice(before);
    expect(told).toHaveLength(1);
    expect(told[0]).not.toMatch(/\bloops?\b|\brounds?\b|somebody else/iu);
    expect(told[0]).toContain('fy task spec --template make');
    expect(w.items()).toHaveLength(1);
    await w.host.stop();
  });

  test('an item of an ended lead stays while it is stopped, closes when its lead runs again, and closes once a plan is there', async () => {
    const running = await world();
    endsByItself(running);
    await running.oldItem();
    expect(running.items()[0]?.state).toBe('open');
    await running.jobs.get('board-sweep')?.run(new AbortController().signal);
    expect(running.items()[0]?.state).toBe('open');
    running.ferrets.setState(LEAD, 'idle');
    await running.jobs.get('board-sweep')?.run(new AbortController().signal);
    expect(running.items()[0]?.state).not.toBe('open');
    await running.host.stop();

    const w = await world();
    endsByItself(w);
    await w.oldItem();
    expect(w.items()[0]?.state).toBe('open');
    await w.jobs.get('board-sweep')?.run(new AbortController().signal);
    expect(w.items()[0]?.state).toBe('open');
    await w.put({ stage: 'work', triage: triage(), spec: APPROVED_SPEC });
    await w.jobs.get('board-sweep')?.run(new AbortController().signal);
    expect(w.items()[0]?.state).not.toBe('open');
    await w.host.stop();
  });

  test('a write through the shell counts when git saw the file change; a file of somebody else does not', async () => {
    const w = await world();
    w.machine.changed = ['src/his.ts'];
    await w.turn(WISH, [shell("sed -i 's/a/b/' src/card.ts")]);
    expect(await w.read()).toEqual([]);
    w.machine.changed = ['src/card.ts'];
    await w.turn(WISH, [shell("sed -i 's/a/b/' src/card.ts")]);
    expect(await w.read()).toHaveLength(1);
    await w.host.stop();
  });
});

describe('a lead at work with no loop', () => {
  const AT_WORK = { stage: 'work', triage: triage(), spec: APPROVED_SPEC };
  test('under a plan with a yes reads nothing: it builds by itself', async () => {
    const w = await world(AT_WORK);
    for (let turn = 0; turn < 4; turn += 1) await w.turn('go', [edit('src/card.ts')]);
    expect(await w.read()).toEqual([]);
    expect(w.items()).toHaveLength(0);
    await w.host.stop();
  });
});

describe('no false alarm', () => {
  test('a question, a file outside the project, the plan’s own file, a skipped ferret', async () => {
    const w = await world();
    await w.turn('what does this file do?', [shell('cat src/card.ts 2>/dev/null')]);
    await w.turn(WISH, [edit('/tmp/notes.md'), edit('/work/elsewhere/a.ts')]);
    await w.turn(WISH, [shell(`fy task spec &${w.id} --file plan.md`), edit(`${FOLDER}/plan.md`)]);
    expect(await w.read()).toEqual([]);
    const skipped = await w.host.request('POST', '/v1/board/skip', {
      body: { reason: 'he said not to' },
      headers: as('ferret:f1'),
    });
    expect(skipped.status).toBe(200);
    await w.turn(WISH, [edit('src/card.ts')]);
    expect(await w.read()).toEqual([]);
    await w.host.stop();
  });

  test('a helper’s turn is checked by nobody: no message, not to it and not to its lead', async () => {
    const w = await world();
    await w.turn('build it', [edit('src/card.ts'), shell('git commit -m x')], HELPER);
    expect(await w.read(HELPER)).toEqual([]);
    expect(await w.read(LEAD)).toEqual([]);
    await w.host.stop();
  });

  test('a notice that changed nothing says nothing; after one, changed files count as in any turn', async () => {
    const w = await world();
    const notice = 'Your pull request was merged.';
    await w.talk.send(LEAD, { kind: 'owner' }, { message: notice, sendId: 'board-alert-1' });
    await w.turn(notice, [shell('git status')]);
    expect(await w.read()).toHaveLength(1);
    await w.turn(notice, [edit('src/card.ts')]);
    expect(await w.read()).toHaveLength(2);
    await w.host.stop();
  });

  test('a lead with no task still reads the old reminder', async () => {
    const w = await world();
    await w.store.write(w.id as never, async current => ({
      task: { ...(current as object), owner: 'somebody', assignee: 'somebody' } as never,
      result: undefined,
    }));
    await w.turn(WISH, [edit('src/card.ts')]);
    expect((await w.read())[0]).toStartWith('You changed code this turn without a task.');
    await w.host.stop();
  });
});

describe('the owner’s own "just do it, no plan"', () => {
  const HIS = 'On the small cards, show the time first. Just do it, no plan.';
  const begin = async (w: Awaited<ReturnType<typeof world>>, words = 'just do it, no plan') =>
    await w.host.request('POST', `/v1/board/tasks/${w.id}/stage`, {
      body: { stage: 'work', reason: `the owner said: "${words}"` },
      headers: as('ferret:f1'),
    });
  const build = async (w: Awaited<ReturnType<typeof world>>) =>
    await w.host.request('POST', `/v1/board/tasks/${w.id}/stage`, {
      body: { stage: 'built', reason: 'it is done' },
      headers: as('ferret:f1'),
    });
  type W = Awaited<ReturnType<typeof world>>;
  /** Words that are no leave: the lead's move goes through all the same, says that the quote was not found, and nothing is approved. */
  const movedOnNoLeave = async (w: W, words?: string) => {
    const said = await begin(w, words);
    expect(said.status).toBe(200);
    expect((JSON.parse(said.body) as { next?: string }).next ?? '').toContain('what the reason quotes was not found');
    const task = await w.store.get(w.id as never);
    expect(task?.work.stage).toBe('work');
    expect(task?.work.spec?.approved).toBeUndefined();
    expect(onHisLeave(task as never)).toBe(false);
    expect(task?.history.some(event => event.type === 'note' && event.text.includes('taken as his leave'))).toBe(false);
    return said;
  };
  /** The task as it stood before the move: at triage again, its story kept. */
  const backToTriage = async (w: W) =>
    await w.store.write(w.id as never, async current => ({
      task: { ...(current as object), work: { ...(current as { work: object }).work, stage: 'triage' } } as never,
      result: undefined,
    }));
  const unreviewed = (w: Awaited<ReturnType<typeof world>>) =>
    w.everyAsk().filter(ask => ask.raiseKey?.startsWith('board.no-review:'));

  test('his real words begin the work, and its ferret ends it by itself', async () => {
    const w = await world({ stage: 'triage', triage: triage() });
    await w.talk.send(LEAD, { kind: 'owner' }, { message: HIS });
    expect((await begin(w)).status).toBe(200);
    const begun = await w.store.get(w.id as never);
    expect(begun?.work.stage).toBe('work');
    // The history shows his whole sentence, not the piece the ferret quoted.
    const lines = begun?.history.flatMap(event => (event.type === 'note' ? [event.text] : []));
    expect(lines).toContain(
      'the owner\'s own words, taken as his leave to begin without a plan: "Just do it, no plan."',
    );

    const built = await build(w);
    expect(`${String(built.status)} ${built.body}`).toStartWith('200');
    expect((await w.store.get(w.id as never))?.work.stage).toBe('built');
    expect(unreviewed(w)).toEqual([]);
    await w.host.stop();
  });

  test('a written plan that still waited for his yes asks nothing more once he let it begin; quoted words that are not his move it and begin nothing', async () => {
    const w = await world({ stage: 'spec', triage: triage() });
    const sent = await writePlan(w);
    expect(`${String(sent.status)} ${sent.body}`).toStartWith('200');
    const asked = () => w.everyAsk().find(ask => ask.raiseKey === `board.spec:${w.id}:v1`)?.state;
    expect(asked()).toBe('open');
    await w.talk.send(LEAD, { kind: 'owner' }, { message: HIS });
    expect(asked()).toBe('open');
    const other = await world({ stage: 'spec', triage: triage() });
    await writePlan(other);
    await other.talk.send(LEAD, { kind: 'owner' }, { message: HIS });
    await movedOnNoLeave(other, 'not his words, no plan');
    expect(other.everyAsk().find(ask => ask.raiseKey === `board.spec:${other.id}:v1`)?.state).not.toBe('answered');
    expect((await begin(w)).status).toBe(200);
    expect(asked()).not.toBe('open');
    await other.host.stop();
    await w.host.stop();
  });

  test.each([
    ['read by the Board already: it stands, and nothing is taken back', true],
    ['recorded a moment before the Board reads it: the work begins all the same, and nobody gets an error', false],
  ])('he approves the waiting plan in the same moment, %s', async (_name, readFirst) => {
    const w = await world({ stage: 'spec', triage: triage() });
    await writePlan(w);
    await w.talk.send(LEAD, { kind: 'owner' }, { message: HIS });
    const question = () => w.everyAsk().find(ask => ask.raiseKey === `board.spec:${w.id}:v1`);
    const deliver = async () => {
      const answer = w.asks.answers.find(each => each.ask === question()?.id);
      w.host.emit(AskAnsweredV2, {
        ask: question()?.id as never,
        answerId: answer?.answerId as never,
        raiser: 'board',
      });
      await w.host.settle();
    };
    await w.ownerAnswer(question()?.id ?? '', 'approve');
    if (readFirst) await deliver();
    const status = (await begin(w)).status;
    if (!readFirst) {
      expect(status).toBe(200);
      await deliver();
    }

    const task = await w.store.get(w.id as never);
    expect(task?.work.stage).toBe('work');
    expect(question()?.state).not.toBe('open');
    // Read too late, his yes to the plan has nothing left to approve: the work began on his other word, and built still asks him.
    expect(task?.work.spec?.approved?.via).toBe(readFirst ? 'owner' : undefined);
    if (readFirst) expect(question()?.state).toBe('answered');
    await w.host.stop();
  });

  test('words he wrote before this task was made, about something else, are no leave for it', async () => {
    const w = await world({ stage: 'triage', triage: triage() });
    await w.talk.send(LEAD, { kind: 'owner' }, { message: HIS });
    await w.store.write(w.id as never, async current => ({
      task: { ...(current as object), createdAt: new Date(w.host.clock.nowMs() + 60_000).toISOString() } as never,
      result: undefined,
    }));
    await movedOnNoLeave(w);
    await w.host.stop();
  });

  test('invented words, another ferret’s words and a notice’s words are no leave', async () => {
    const w = await world({ stage: 'triage', triage: triage() });
    await movedOnNoLeave(w);
    await backToTriage(w);
    await w.talk.send(LEAD, { kind: 'ferret', ferret: HELPER } as never, { message: 'just do it, no plan' });
    await movedOnNoLeave(w);
    await backToTriage(w);
    await w.talk.send(LEAD, { kind: 'owner' }, { message: 'just do it, no plan', sendId: 'board-alert-9' });
    await movedOnNoLeave(w);
    await backToTriage(w);
    // He was asked for it and picked the other: the title of that item is the ferret's sentence.
    const answered = 'The owner answered ^A4 (just do it, no plan?): Write a plan';
    await w.talk.send(LEAD, { kind: 'owner' }, { message: answered, sendId: 'deliver:a1' });
    await movedOnNoLeave(w);
    await backToTriage(w);
    await w.talk.send(LEAD, { kind: 'owner' }, { message: 'why is there no plan?' });
    await movedOnNoLeave(w, 'no plan');
    await backToTriage(w);
    // His own rule holds the same words: the sentence is judged, not the piece.
    await w.talk.send(LEAD, { kind: 'owner' }, { message: 'nothing starts without a plan' });
    await movedOnNoLeave(w, 'without a plan');
    await w.host.stop();
  });

  test('a reason with no such quote meets the ordinary rule: the move goes through and says that no plan the owner said yes to stands', async () => {
    const w = await world({ stage: 'spec', triage: triage() });
    const moved = await begin(w, 'show the time first');
    expect(moved.status).toBe(200);
    expect((JSON.parse(moved.body) as { next?: string }).next ?? '').toContain('Moved without');
    expect((JSON.parse(moved.body) as { next?: string }).next ?? '').not.toContain(
      'what the reason quotes was not found',
    );
    const task = await w.store.get(w.id as never);
    expect(task?.work.stage).toBe('work');
    expect(task?.work.spec?.approved).toBeUndefined();
    await w.host.stop();
  });
});

describe('"Build it" is the yes to a small plan', () => {
  const plans = (w: Awaited<ReturnType<typeof world>>) =>
    w.everyAsk().filter(ask => ask.raiseKey?.startsWith('board.spec:'));
  const at = async (choice?: string, work: Record<string, unknown> = {}) => {
    const his = pressed(choice);
    const w = await world({ stage: 'spec', triage: triage(), topic: undefined, ...work }, his.through);
    await w.host.clock.advance(1_000);
    his.press(w);
    await w.host.clock.advance(1_000);
    return w;
  };

  test('the first of the ten wishes: one press, the plan is approved as it is written, and no second item comes', async () => {
    const w = await at();
    const sent = await writePlan(w);
    expect(`${String(sent.status)} ${sent.body}`).toStartWith('200');
    const answer = JSON.parse(sent.body) as { approval: { state: string; reasons: { code: string; text: string }[] } };
    expect(answer.approval.state).toBe('approved');
    expect(answer.approval.reasons.map(reason => reason.code)).toEqual(['his-press']);
    const task = await w.store.get(w.id as never);
    expect(task?.work.stage).toBe('work');
    expect(task?.work.spec?.approved?.via).toBe('owner');
    expect(task?.history.some(event => event.type === 'note' && event.text.includes('"Build it" on ^A900'))).toBe(true);
    expect(plans(w)).toEqual([]);
    await w.host.stop();
  });

  test('a small new detail in the plan is told in the history, and he is asked nothing', async () => {
    const w = await at();
    const sent = await writePlan(w, '- as it was [rule]\n- dots instead of dashes [new]');
    expect(`${String(sent.status)} ${sent.body}`).toStartWith('200');
    const task = await w.store.get(w.id as never);
    expect(task?.work.stage).toBe('work');
    const told = (text: string) => text.includes('Decided on the way: dots instead of dashes');
    expect(task?.history.some(event => event.type === 'note' && told(event.text))).toBe(true);
    expect(plans(w)).toEqual([]);
    await w.host.stop();
  });

  test('sent back for its plan, the lead reads that his yes is there already and how to mark what it added', async () => {
    const w = await at(undefined, { stage: 'triage' });
    await w.turn(WISH, [edit('src/card.ts')]);
    const [message] = await w.read();
    expect(message).toContain('He said "Build it" on ^A900');
    expect(message).toContain('(new) for a detail you settled yourself. He is told of it, not asked');
    expect(message).toContain('If the answer says approved, go on at once');
    await w.host.stop();
  });

  test.each([
    ['he pressed No', 'no', {}, '- as it was [rule]'],
    ['the plan decides a new price', undefined, {}, '- the badge has a price of 7 [new]'],
    ['it is bigger', undefined, { triage: triage({ size: 'medium' }) }, '- as it was [rule]'],
    ['the task has a topic of its own', undefined, { topic: TOPIC }, '- as it was [rule]'],
  ])(
    'his press is no yes to the plan when %s: its lead decides who says one',
    async (_what, choice, work, decision) => {
      const w = await at(choice, work);
      const sent = await writePlan(w, decision);
      expect(`${String(sent.status)} ${sent.body}`).toStartWith('200');
      expect((await w.store.get(w.id as never))?.work.stage).toBe('spec');
      expect((JSON.parse(sent.body) as { approval: { state: string } }).approval.state).toBe('waiting-lead');
      await w.host.stop();
    },
  );

  test('a message of his after the press may change what he wants, and a chat that cannot be read is no yes: the plan waits for one', async () => {
    const w = await at();
    await w.talk.send(LEAD, { kind: 'owner' }, { message: 'on second thought, the date too' });
    await writePlan(w);
    expect((await w.store.get(w.id as never))?.work.stage).toBe('spec');
    await w.host.stop();

    const dark = await at();
    dark.talk.sends = async () => await Promise.reject(new Error('the ledger is locked'));
    await writePlan(dark);
    expect((await dark.store.get(dark.id as never))?.work.stage).toBe('spec');
    await dark.host.stop();
  });

  test('in doubt which task he meant, the press is no yes, and words of deleting beside it still keep a tiny task from starting', async () => {
    const tiny = {
      triage: triage({ size: 'tiny', risk: { level: 'low', tags: [] } }),
    };
    const started = async (text: string, dark = false) => {
      const his = pressed('build-it', text);
      const w = await world({ stage: 'triage', topic: undefined }, his.through);
      // A second task of the same ferret, and an item that names neither.
      await makeTask(w.host);
      await w.host.clock.advance(1_000);
      his.press(w);
      his.dark(dark);
      const sent = await w.host.request('POST', `/v1/board/tasks/${w.id}/triage`, {
        body: tiny,
        headers: as('ferret:f1'),
      });
      his.dark(false);
      const stage = (await w.store.get(w.id as never))?.work.stage;
      await w.host.stop();
      return { status: sent.status, body: sent.body, stage };
    };
    const held = await started('and delete the old accounts');
    expect(held.body).toContain('about deleting something');
    expect(held.stage).toBe('triage');
    expect(await started('in blue, please', true)).toMatchObject({ stage: 'triage' });
    const small = await started('in blue, please');
    expect(`${String(small.status)} ${small.body}`).toStartWith('200');
  });

  test('two plans written together: neither takes the press, both ask', async () => {
    const w = await at();
    const second = await makeTask(w.host);
    await w.store.write(second.id as never, async current => ({
      task: {
        ...(current as object),
        createdAt: (await w.store.get(w.id as never))?.createdAt,
        work: { kind: 'make', stage: 'spec', triage: triage() },
      } as never,
      result: undefined,
    }));
    await Promise.all([writePlan(w), writePlan({ ...w, id: second.id })]);
    for (const id of [w.id, second.id]) expect((await w.store.get(id as never))?.work.stage).toBe('spec');
    await w.host.stop();
  });
});
