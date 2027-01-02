import { describe, expect, test } from 'bun:test';
import { AskAnsweredV2 } from '@ferretry/core-asks/contract/v2';
import { StubAsksV2Store, withAgendas } from '@ferretry/core-asks/contract/v2/testing';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import type { Instant } from '@ferretry/std';
import { Course, RoundRoles, type TaskView, toReadOf } from '../../../contract/index.ts';
import { raiseOld } from '../../support/old-item.ts';
import { finishOf, resultEntry } from '../../../daemon/lib/work/job-result.ts';
import { triage } from '../../unit/work/fixtures.ts';
import { as, boot, makeTask } from './harness.ts';

/**
 * A tiny job's result reaches the owner by an item of a ferret, over the real Board half, its real store and the real agenda stand-in. When no ferret tells it, the
 * ferret is asked, then one above it, then it stands on the task: the Board raises no item.
 */
const LUMEN = ferretId('f9');
const SKY = ferretId('f8');
const NOVA = ferretId('f1');
const TOPIC = { ferret: 'f1', id: 'A7' };

/** What git answers in the ferret's folder: one commit from long before the task, and the files that lie there uncommitted. */
const gitSaying =
  (uncommitted: readonly string[], committed: boolean) => (_program: string, args: readonly string[]) => {
    const said = (stdout: string) => ({ stdout, stderr: '', exitCode: 0, signal: null });
    if (args.includes('--is-inside-work-tree')) return said('true\n');
    if (args.includes('--show-prefix')) return said('\n');
    if (args.includes('status')) return said(uncommitted.map(path => ` M ${path}\0`).join(''));
    if (args.includes('--diff-filter=D')) return said('');
    if (args.includes('-g') && committed)
      return said(`${'c'.repeat(40)}\0HEAD@{4102444800}\0commit: the change\0${'4102444800'}\n`);
    if (args.includes('-g')) return said(`${'a'.repeat(40)}\0HEAD@{1000}\0commit: long ago\0${'1000'}\n`);
    return said(`${'a'.repeat(40)}\n`);
  };

/** Loops as the Board sees it, which can say what a watch runs on. */
const loopsSaying = (watched: () => readonly string[]) =>
  implementDaemon(
    definePlugin({
      ...{ id: 'rounds', title: 'Rounds (fake)', version: '5.0.0', api: 5, core: false, kinds: [] },
      hooks: { takes: [{ hook: RoundRoles }, { hook: Course }] },
    }),
    {
      build: () => ({
        hooks: {
          'board.round-roles': () => [{ id: 'rounds', item: {} }],
          'board.course': () => [{ id: 'rounds', item: { open: async () => watched() } }],
        },
      }),
    },
  );

const world = async (
  kind = 'make',
  size = 'tiny',
  uncommitted: readonly string[] = [],
  committed = false,
  watched?: () => readonly string[],
) => {
  const ferrets = new FakeFerrets();
  // Nova is a person's own ferret: it hears the Board for itself (the hearing rule), so does Lumen when it leads Nova.
  ferrets.add({ id: NOVA, name: 'nova', folder: '/work/f1', state: 'working', mode: 'interactive' });
  const time = { now: () => '2026-11-06T09:00:00.000Z' as Instant };
  const talk = fakeConversation({ now: () => time.now() });
  /** What the real Asks reads back of an agenda item; the stand-in keeps none. */
  const agendas = new Map<string, unknown>();
  /** What the Board put on an item of the ferret. */
  const facts: { readonly item: string; readonly line?: string; readonly by: string; readonly requestId: string }[] =
    [];
  /** The items of nova that are asked with another ferret's open one. */
  const standing = new Set<string>();
  const base = await boot({
    store: new StubAsksV2Store(),
    through: view =>
      new Proxy(withAgendas(view), {
        get: (target, name) =>
          name === 'readAgenda'
            ? async (id: string) => agendas.get(id)
            : name === 'standingItems'
              ? async (ferret: string) => (ferret === 'f1' ? [...standing] : [])
              : name === 'addFact'
                ? async (item: string, fact: { line?: string }, meta: { by: string; requestId: string }) => {
                    facts.push({ item, ...(fact.line === undefined ? {} : { line: fact.line }), ...meta });
                    return true;
                  }
                : (Reflect.get(target, name) as unknown),
      }),
    spawn: gitSaying(uncommitted, committed) as never,
    uses: { conversation: talk },
    realFerrets: { plugins: (watched === undefined ? [] : [loopsSaying(watched)]) as never, fakes: { ferrets } },
  });
  time.now = () => base.host.clock.now();
  const made = await makeTask(base.host, { title: 'Fix the typing mistake' });
  await base.store.write(made.id as never, async current => {
    const task = current as { readonly history: readonly { readonly seq: number }[] };
    const event = { seq: (task.history.at(-1)?.seq ?? 0) + 1, at: base.host.clock.now(), actor: { kind: 'daemon' } };
    const record = triage({ kind: kind as never, size: size as never, quick: true });
    const triaged = { ...event, type: 'triaged', kind, size, risk: 'low', route: 'spec', made: [], lane: 'doing' };
    return {
      task: {
        ...task,
        laneId: 'doing',
        work: { kind, stage: 'work', topic: TOPIC, triage: record },
        history: [...task.history, triaged],
      } as never,
      result: undefined,
    };
  });
  const says = (text: string) =>
    talk.setEvents(NOVA, [
      { kind: 'message', role: 'user', text: 'Fix the word.', timestamp: base.host.clock.now() } as never,
      { kind: 'message', role: 'assistant', text, timestamp: base.host.clock.now() } as never,
    ]);
  const stage = async (to: string, reason = 'the word is right now') => {
    const answer = await base.host.request('POST', `/v1/board/tasks/${made.id}/stage`, {
      body: { stage: to, reason },
      headers: as('ferret:f1'),
    });
    if (answer.status !== 200) throw new Error(answer.body);
  };
  const turnEnds = async () => {
    await base.observe('turn.ended', {
      ferret: NOVA,
      turn: 't1',
      outcome: 'completed',
      endedAt: new Date().toISOString(),
    });
    await base.host.settle();
  };
  const sweep = async () => await base.jobs.get('board-sweep')?.run(new AbortController().signal);
  /** The ferret is idle and has been quiet for the half minute the Board keeps after a turn end: the clock may now tell. */
  const quiet = async () => {
    ferrets.setState(NOVA, 'idle');
    await base.host.clock.advance(31_000);
    await sweep();
  };
  /** The ferret was asked once and did nothing for ten minutes: nobody is above it, so the result goes to the task. */
  const late = async () => {
    await quiet();
    await tenMinutes();
  };
  const tenMinutes = async () => {
    await base.host.clock.advance(10 * 60_000 + 1_000);
    await sweep();
  };
  const items = () => base.everyAsk().filter(ask => ask.raiseKey?.startsWith('board.result:'));
  /** Sky started lumen, and lumen started nova. */
  let led = false;
  const underLumen = () => {
    led = true;
    ferrets.add({ id: SKY, name: 'sky', folder: '/work/f8', state: 'idle' });
    ferrets.add({ id: LUMEN, name: 'lumen', folder: '/work/f9', state: 'idle', parent: SKY, mode: 'interactive' });
    ferrets.add({ id: NOVA, name: 'nova', folder: '/work/f1', state: 'working', parent: LUMEN, mode: 'auto' });
  };
  /** Nova (or the one that started it) ended: by itself, or because the owner stopped it. */
  const ends = (cause: 'completed' | 'stopped', ferret = NOVA) => {
    const [name, parent] = ferret === NOVA ? ['nova', led ? LUMEN : undefined] : ['lumen', SKY];
    ferrets.add({
      ...{ id: ferret, name, folder: `/work/${ferret}`, state: 'stopped', cause: { kind: cause } as never },
      ...{ mode: ferret === NOVA && led ? ('auto' as const) : ('interactive' as const) },
      ...(parent === undefined ? {} : { parent }),
    });
    if (cause === 'stopped')
      ferrets.setCauses(ferret, {
        kind: 'read',
        causes: [{ act: 'stop', actor: { kind: 'owner' }, at: base.host.clock.now() }] as never,
      });
  };
  /** The task as a page of the app reads it. */
  const view = async (): Promise<TaskView> =>
    (await base.host.request('GET', `/v1/board/tasks/${made.id}`, { headers: as('owner') })).json<{ task: TaskView }>()
      .task;
  const toRead = async () => toReadOf(await view());
  const act = async (body: object, caller = 'owner') =>
    await base.host.request('POST', `/v1/board/tasks/${made.id}`, { body, headers: as(caller) });
  /** The item the Board raised for this finish before it stopped doing so. */
  const fromBefore = async (commit: boolean) => {
    const task = (await base.store.get(made.id as never)) as never;
    const finish = finishOf(task);
    if (finish === undefined) throw new Error('it is not finished');
    await raiseOld(withAgendas(base.asks.view('board')) as never, resultEntry(made.id as never, finish), {
      task,
      ...(commit
        ? {
            presses: [
              { id: 'commit-it', label: 'Commit it', detail: 'x' },
              { id: 'leave-it', label: 'Leave it', detail: 'x' },
            ],
          }
        : {}),
    });
    const [item] = items();
    if (item === undefined) throw new Error('there is no item');
    return item;
  };
  /** The owner answers it, and Asks hands the answer on. */
  const answers = async (item: string, choice: string | undefined, text?: string) => {
    await base.ownerAnswer(item, choice, text);
    const answer = base.asks.answers.filter(each => each.ask === item).at(-1);
    base.host.emit(AskAnsweredV2, { ask: item as never, answerId: answer?.answerId as never, raiser: 'board' });
    await base.host.settle();
  };
  /** The ferret's own item about its task, with one press; `named`: it names the task. */
  const raisesItself = async (named = true, action = 'got-it') => {
    // The stand-in counts its own seconds from another day: it goes on from the Board's clock.
    base.asks.clock += Math.ceil((Date.parse(base.host.clock.now()) - Date.parse(base.asks.at())) / 1_000);
    const id = await base.asks.view('f1').raise(
      {
        kind: 'choice',
        title: 'The word is right now',
        why: 'You asked for it.',
        about: { kind: 'ferret', ref: 'f1' },
        raisedBy: 'agent',
        options: [{ label: 'Got it' }, { label: 'Not yet' }],
        from: 'f1',
      } as never,
      { requestId: 'own-1' },
    );
    // The real Asks files it as an item, under its ferret and never under a task; the stand-in raises none.
    const kept = base.asks.asks.get(id);
    if (kept !== undefined) base.asks.asks.set(id, { ...kept, full: { ...kept.full, type: 'agenda' } });
    agendas.set(id, {
      agenda: {
        ...{
          title: 'The word is right now',
          premise: 'You asked for it.',
          whereWeAre: 'Both words are right.',
          context: '',
        },
        links: { tasks: named ? [made.id] : [] },
        rounds: [{ action: { type: action, ...(action === 'choice' ? { options: [] } : {}) } }],
      },
    });
    return id;
  };
  /** Its question closes; `beside`: because it is asked with another ferret's open one. */
  const closes = async (id: Awaited<ReturnType<typeof raisesItself>>, beside: boolean) => {
    if (beside) standing.add(id);
    await base.asks.view('f1').close(id, { reason: 'withdrawn' }, { requestId: `closes:${id}` as never });
  };
  const read = async (ferret = NOVA) => (await talk.sends(ferret)).sends.map(sent => sent.message);
  /** The work begins now: whatever was told before is from before it. */
  const beginsAgain = async () =>
    await base.store.write(made.id as never, async current => {
      const task = current as { readonly history: readonly { readonly seq: number }[] };
      const event = { seq: (task.history.at(-1)?.seq ?? 0) + 1, at: base.host.clock.now(), actor: { kind: 'daemon' } };
      const staged = { ...event, type: 'staged', from: 'triage', to: 'work', reason: null, lane: 'doing' };
      return { task: { ...task, history: [...task.history, staged] } as never, result: undefined };
    });
  /** Everything its lead reads beside a message that comes anyway: each line is given once, so all are kept. */
  const heard: string[] = [];
  const told = async (): Promise<number> => {
    const rules = base.contribution('ferret.work-rule') as readonly {
      readonly item: { note(ferret: string): Promise<string | undefined> };
    }[];
    for (const rule of rules) heard.push((await rule.item.note(NOVA)) ?? '');
    return heard.filter(line => line.includes(`The owner has the result of &${made.id}`)).length;
  };
  const stageNow = async () => ((await base.store.get(made.id as never)) as { work: { stage: string } }).work.stage;
  return {
    ...base,
    id: made.id,
    ferrets,
    says,
    stage,
    turnEnds,
    sweep,
    quiet,
    ...{ late, tenMinutes, underLumen, ends, view, toRead, act, fromBefore, answers },
    items,
    read,
    raisesItself,
    closes,
    facts,
    beginsAgain,
    stageNow,
    told,
  };
};

describe('a job whose ferret asked something', () => {
  for (const beside of [true, false])
    test(`its question ${beside ? 'is asked with another ferret’s open one: the Board tells nothing beside it' : 'was only taken back: the result stands on the task'}`, async () => {
      const w = await world();
      w.says('The word is right now. I read the page again.');
      await w.closes(await w.raisesItself(true, 'choice'), beside);
      await w.stage('built');
      await w.turnEnds();
      await w.late();
      expect(await w.toRead()).toHaveLength(beside ? 0 : 1);
      expect(w.items()).toHaveLength(0);
    });
});

describe('a tiny job', () => {
  test('its ferret told the owner nothing: it is asked once, and ten minutes later the result stands on the task in its words, with no item', async () => {
    const w = await world();
    w.says('The word is right now. I read the page again.');
    await w.stage('built');
    await w.sweep();
    await w.turnEnds();
    expect(await w.read()).toHaveLength(0);
    await w.quiet();
    expect((await w.read()).filter(text => text.includes('no item of yours tells the owner'))).toHaveLength(1);
    await w.host.clock.advance(5 * 60_000);
    await w.sweep();
    expect(await w.toRead()).toEqual([]);
    expect((await w.view()).badges).not.toContain('needs-you');
    await w.host.clock.advance(5 * 60_000 + 1_000);
    await w.sweep();
    expect(await w.toRead()).toEqual(['It is finished.\n\nnova says: The word is right now. I read the page again.']);
    expect((await w.view()).badges).toContain('needs-you');
    expect((await w.view()).badges).not.toContain('blocked');

    await w.stage('done');
    await w.turnEnds();
    await w.sweep();
    // A finished task waits for him too, and is not at work again for it.
    const done = await w.view();
    expect([done.lane, done.badges.includes('needs-you')]).toEqual(['done', true]);
    expect(await w.toRead()).toHaveLength(1);
    expect((await w.read()).filter(text => text.includes('no item of yours tells the owner'))).toHaveLength(1);
    expect(w.items()).toHaveLength(0);
    await w.host.stop();
  });

  test('its ferret ended by itself: it is started once and asked, and no item is raised', async () => {
    const w = await world('act');
    await w.stage('done', 'the old list is thrown away');
    w.ends('completed');
    await w.sweep();
    await w.sweep();
    expect(w.ferrets.resumes).toEqual([{ ferret: NOVA }]);
    expect((await w.read()).filter(text => text.includes('no item of yours tells the owner'))).toHaveLength(1);
    // It ends again and did nothing: it is not started for the same thing a second time.
    w.ends('completed');
    await w.tenMinutes();
    await w.sweep();
    expect(w.ferrets.resumes).toHaveLength(1);
    expect(await w.toRead()).toEqual(['It is finished.\n\nnova says: the old list is thrown away']);
    expect(w.items()).toHaveLength(0);
    await w.host.stop();
  });

  test('another ferret started it: that one is asked, and nobody types to the helper or starts it', async () => {
    const w = await world('act');
    w.underLumen();
    await w.stage('done', 'the old list is thrown away');
    w.ends('completed');
    await w.sweep();
    await w.sweep();
    expect([w.ferrets.resumes, await w.read()]).toEqual([[], []]);
    const [asked, ...more] = await w.read(LUMEN);
    expect(more).toEqual([]);
    expect(asked).toContain(`nova finished &${w.id} (Fix the typing mistake), which the owner asked for`);
    expect(asked).toContain("nova's last words: the old list is thrown away");
    // It does nothing for ten minutes: the result stands on the task, and nobody above it is asked.
    await w.tenMinutes();
    expect([(await w.read(LUMEN)).length, (await w.read(SKY)).length, (await w.toRead()).length]).toEqual([1, 0, 1]);
    await w.tenMinutes();
    expect([(await w.read(LUMEN)).length, (await w.read(SKY)).length, (await w.toRead()).length]).toEqual([1, 0, 1]);
    expect(w.items()).toHaveLength(0);
    await w.host.stop();
  });

  test('the one that is to be asked was stopped by the owner: the result stands on the task at once, nobody above it is asked, and it is not started', async () => {
    const w = await world('act');
    w.underLumen();
    await w.stage('done', 'the old list is thrown away');
    w.ends('completed');
    w.ends('stopped', LUMEN);
    await w.sweep();
    expect([w.ferrets.resumes, await w.read(LUMEN)]).toEqual([[], []]);
    expect([(await w.read(SKY)).length, (await w.toRead()).length]).toEqual([0, 1]);
    expect(w.items()).toHaveLength(0);
    await w.host.stop();
  });

  test('it is in the middle of a long turn: nobody else is asked for the same thing beside it', async () => {
    const w = await world();
    w.underLumen();
    await w.stage('built');
    await w.turnEnds();
    const now = (): string => w.host.clock.now();
    w.ferrets.add({
      id: LUMEN,
      name: 'lumen',
      folder: '/work/f9',
      state: 'working',
      stateAt: now() as never,
      parent: SKY,
      mode: 'interactive',
    });
    await w.quiet();
    expect(await w.read(LUMEN)).toHaveLength(1);
    await w.host.clock.advance(15 * 60_000);
    await w.sweep();
    expect([(await w.read(SKY)).length, (await w.toRead()).length]).toEqual([0, 0]);
    // That turn ends: its ten minutes begin now.
    w.ferrets.add({
      id: LUMEN,
      name: 'lumen',
      folder: '/work/f9',
      state: 'idle',
      stateAt: now() as never,
      parent: SKY,
      mode: 'interactive',
    });
    await w.sweep();
    expect(await w.read(SKY)).toHaveLength(0);
    await w.tenMinutes();
    expect([(await w.read(SKY)).length, (await w.toRead()).length]).toEqual([0, 1]);
    await w.host.stop();
  });

  test('nobody is there any more: the task waits for the owner until it was read, and only the owner ends that', async () => {
    const w = await world('act');
    await w.stage('done', 'the old list is thrown away');
    w.ends('stopped');
    await w.sweep();
    expect(await w.toRead()).toHaveLength(1);
    const refused = await w.act({ action: 'unblock', kind: 'unread-result' }, 'ferret:f1');
    expect([refused.status, refused.body.includes('ends when the owner has read it')]).toEqual([403, true]);
    expect((await w.act({ action: 'drop', reason: 'tidy' }, 'ferret:f1')).status).toBe(403);
    expect((await w.act({ action: 'block', kind: 'unread-result', reason: 'x' }, 'ferret:f1')).status).toBe(403);
    // Nor is it joined away: what waits to be read would go with it.
    const other = await makeTask(w.host, { title: 'Another mistake' });
    const joined = await w.host.request('POST', `/v1/board/tasks/${other.id}/merge`, {
      body: { from: [w.id], why: 'one thing' },
      headers: as('ferret:f1'),
    });
    expect([joined.status, joined.body.includes('ends when the owner has read it')]).toEqual([403, true]);
    // Ten more lines on the task hide nothing of what is to be read.
    for (let line = 0; line < 60; line += 1) await w.act({ action: 'note', text: `line ${String(line)}` });
    expect(await w.toRead()).toHaveLength(1);

    expect((await w.act({ action: 'unblock', kind: 'unread-result' })).status).toBe(200);
    expect((await w.view()).badges).not.toContain('needs-you');
    // A second device that read it as well is told so, and nothing changes; the next look does not put it there again.
    expect((await w.act({ action: 'unblock', kind: 'unread-result' })).status).toBe(400);
    await w.sweep();
    expect((await w.view()).badges).not.toContain('needs-you');
    await w.host.stop();
  });

  test('an item that tells it after all, or a drop, ends it on the task by itself', async () => {
    const told = await world();
    await told.stage('built');
    await told.turnEnds();
    await told.late();
    expect((await told.view()).badges).toContain('needs-you');
    await told.raisesItself();
    await told.sweep();
    expect((await told.view()).badges).not.toContain('needs-you');
    await told.host.stop();

    const dropped = await world();
    await dropped.stage('built');
    await dropped.turnEnds();
    await dropped.late();
    await dropped.act({ action: 'drop', reason: 'Not needed any more' });
    await dropped.sweep();
    const task = await dropped.view();
    expect([task.badges.includes('needs-you'), task.worldBlocks]).toEqual([false, []]);
    await dropped.host.stop();
  });

  test('its ferret raised the item itself: nothing more', async () => {
    const w = await world();
    await w.raisesItself();
    await w.stage('built');
    await w.turnEnds();
    await w.sweep();
    expect(w.items()).toHaveLength(0);
    await w.host.stop();
  });

  test('what the owner writes on an item the Board raised before this reaches the ferret', async () => {
    const w = await world();
    await w.stage('built');
    const item = await w.fromBefore(false);
    await w.turnEnds();
    await w.late();
    expect([(await w.read()).length, (await w.toRead()).length, w.items().length]).toEqual([0, 0, 1]);
    await w.answers(item.id, undefined, 'the other word is wrong too');
    expect(await w.read()).toEqual([`The owner wrote about &${w.id}, which you finished: the other word is wrong too`]);
    await w.host.stop();
  });

  test('what the owner writes on one reaches no ferret: it stands on the task, whole', async () => {
    const w = await world();
    await w.stage('built');
    const item = await w.fromBefore(false);
    w.ends('stopped');
    const words = 'the other word is wrong too. '.repeat(150).trim();
    await w.answers(item.id, undefined, words);
    expect(await w.read()).toEqual([]);
    const lines = await w.toRead();
    expect(lines.length).toBeGreaterThan(1);
    expect(lines.join(' ')).toBe(`You wrote: ${words}`);
    expect((await w.view()).badges).toContain('needs-you');
    // An item with the result says nothing of these words: they stay until they were read.
    await w.raisesItself();
    await w.sweep();
    expect((await w.view()).badges).toContain('needs-you');
    expect(w.items()).toHaveLength(1);
    await w.host.stop();
  });

  test('its change is not committed: the ferret’s own item is told so, and no second item comes', async () => {
    const w = await world('make', 'tiny', ['src/badge.ts']);
    const own = await w.raisesItself();
    await w.stage('built');
    await w.turnEnds();
    await w.quiet();
    expect(w.facts).toMatchObject([{ item: own, line: 'The change lies in the folder, not committed.', by: 'f1' }]);
    expect(w.facts[0]?.requestId).toMatch(/^[A-Za-z0-9_.:-]{1,128}$/u);
    expect(w.items()).toHaveLength(0);
    await w.sweep();
    expect(w.facts).toHaveLength(1);
    await w.host.stop();
  });

  test('its change is not committed and it told nothing: it is asked to ask for the commit, and the task says so first', async () => {
    const w = await world('make', 'tiny', ['src/badge.ts']);
    await w.stage('built');
    await w.turnEnds();
    await w.late();
    expect((await w.read())[0]).toContain(
      'Its change lies in the folder, not committed: ask the owner on the same item',
    );
    expect((await w.toRead())[0]).toStartWith('The change lies in the folder, not committed. It is finished.');
    await w.host.stop();
  });

  test('Commit it on an item from before reaches the ferret, and Leave it tells it nothing', async () => {
    for (const choice of ['commit-it', 'leave-it']) {
      const w = await world('make', 'tiny', ['src/badge.ts']);
      await w.stage('built');
      const item = await w.fromBefore(true);
      await w.answers(item.id, choice);
      expect((await w.read()).filter(text => text.includes('The owner pressed "Commit it"'))).toHaveLength(
        choice === 'commit-it' ? 1 : 0,
      );
      await w.host.stop();
    }
  });

  test('its ferret told the result and says no done: its lead reads that once, the task stays, and no second item comes', async () => {
    const w = await world('make', 'tiny', [], true, () => []);
    await w.raisesItself();
    await w.turnEnds();
    expect(await w.told()).toBe(0);
    await w.quiet();
    expect(await w.told()).toBe(1);
    expect(await w.stageNow()).toBe('work');
    await w.turnEnds();
    await w.quiet();
    expect(await w.told()).toBe(1);
    expect(w.items()).toHaveLength(0);
    await w.host.stop();
  });

  test('it waits for a slot when the Board starts, and the owner has the result: its lead reads so all the same, and nothing of one on its way to a plan', async () => {
    // With a place free the planner puts the first one back to work, and nothing else moves it.
    for (const [resumeTo, lines, stands] of [
      ['work', 1, 'work'],
      ['spec', 0, 'stalled'],
    ] as const) {
      const w = await world('make', 'tiny', [], true);
      await w.raisesItself();
      await w.store.write(w.id as never, async current => {
        const task = current as { readonly work: object };
        return { task: { ...task, work: { ...task.work, stage: 'stalled', resumeTo } } as never, result: undefined };
      });
      // No turn of it ends any more: the look after the start finds it.
      await w.quiet();
      expect(await w.told()).toBe(lines);
      expect(await w.stageNow()).toBe(stands);
      await w.host.stop();
    }
  });

  test('with Loops switched off nothing can watch it: its lead reads it just the same', async () => {
    const w = await world('make', 'tiny', [], true);
    await w.raisesItself();
    await w.turnEnds();
    await w.quiet();
    expect(await w.told()).toBe(1);
    await w.host.stop();
  });

  test('with nothing told, or no work in git, nothing is said', async () => {
    const silent = await world('make', 'tiny', [], true, () => []);
    await silent.turnEnds();
    await silent.quiet();
    expect(await silent.told()).toBe(0);
    await silent.host.stop();
    const begun = await world('make', 'tiny', [], false, () => []);
    await begun.raisesItself();
    await begun.turnEnds();
    await begun.quiet();
    expect(await begun.told()).toBe(0);
    await begun.host.stop();
  });

  test('its change is not committed: the item asks first and nothing is said', async () => {
    const w = await world('make', 'tiny', ['src/badge.ts'], false, () => []);
    await w.raisesItself();
    await w.turnEnds();
    await w.quiet();
    expect(w.facts).toHaveLength(1);
    expect(await w.told()).toBe(0);
    await w.host.stop();
  });

  test('a watch on the task, or a machine that cannot say: nothing is said until it is over', async () => {
    const on: string[] = [];
    const w = await world('make', 'tiny', [], true, () => on);
    on.push(w.id);
    await w.raisesItself();
    await w.turnEnds();
    await w.quiet();
    expect(await w.told()).toBe(0);
    on.length = 0;
    await w.sweep();
    expect(await w.told()).toBe(1);
    await w.host.stop();
    const broken = await world('make', 'tiny', [], true, () => {
      throw new Error('the watches cannot be read');
    });
    await broken.raisesItself();
    await broken.turnEnds();
    await broken.quiet();
    expect(await broken.told()).toBe(0);
    await broken.host.stop();
  });

  test('an older Got it and a change git cannot see: the result is asked for all the same', async () => {
    const w = await world();
    await w.raisesItself(false);
    await w.host.clock.advance(60_000);
    await w.beginsAgain();
    await w.stage('built');
    await w.turnEnds();
    await w.late();
    expect(await w.toRead()).toHaveLength(1);
    await w.host.stop();
  });

  test('one word ends it: stage done on a tiny task at work builds it and finishes it', async () => {
    const w = await world();
    await w.stage('done');
    expect(await w.stageNow()).toBe('done');
    const task = (await w.store.get(w.id as never)) as { history: readonly { type: string; to?: string }[] };
    expect(task.history.flatMap(each => (each.type === 'staged' ? [each.to] : []))).toEqual(['built', 'done']);
    await w.host.stop();
  });

  test('a bigger job is told by its ferret, as before', async () => {
    const w = await world('make', 'medium');
    await w.stage('built');
    await w.turnEnds();
    w.ferrets.setState(NOVA, 'stopped');
    await w.sweep();
    expect(w.items()).toHaveLength(0);
    await w.host.stop();
  });
});
