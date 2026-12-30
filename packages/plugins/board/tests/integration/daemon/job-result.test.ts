import { describe, expect, test } from 'bun:test';
import { AskAnsweredV2 } from '@ferretry/core-asks/contract/v2';
import { StubAsksV2Store, withAgendas } from '@ferretry/core-asks/contract/v2/testing';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import type { Instant } from '@ferretry/std';
import { Course, RoundRoles } from '../../../contract/index.ts';
import { triage } from '../../unit/work/fixtures.ts';
import { as, boot, makeTask } from './harness.ts';

/** A tiny job ends on ONE item, over the real Board half and the real agenda stand-in: the ferret's own, or the Board's in its words. */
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
  ferrets.add({ id: NOVA, name: 'nova', folder: '/work/f1', state: 'working' });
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
  /** The ferret has heard once that no item of its own tells the owner and said nothing for ten minutes: the Board's plain notice may come. */
  const late = async () => {
    await quiet();
    await base.host.clock.advance(10 * 60_000 + 1_000);
    await sweep();
  };
  const items = () => base.everyAsk().filter(ask => ask.raiseKey?.startsWith('board.result:'));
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
  const read = async () => (await talk.sends(NOVA)).sends.map(sent => sent.message);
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
    late,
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
    test(`its question ${beside ? 'is asked with another ferret’s open one: the Board tells nothing beside it' : 'was only taken back: the Board tells the result as ever'}`, async () => {
      const w = await world();
      w.says('The word is right now. I read the page again.');
      await w.closes(await w.raisesItself(true, 'choice'), beside);
      await w.stage('built');
      await w.turnEnds();
      await w.late();
      expect(w.items()).toHaveLength(beside ? 0 : 1);
    });
});

describe('a tiny job', () => {
  test('its ferret told the owner nothing: one plain item in its words, and never a second', async () => {
    const w = await world();
    w.says('The word is right now. I read the page again.');
    await w.stage('built');
    await w.sweep();
    expect(w.items()).toHaveLength(0);
    await w.turnEnds();
    expect(w.items()).toHaveLength(0);
    await w.quiet();
    // The ferret hears it first, once; the owner has nothing yet.
    expect(w.items()).toHaveLength(0);
    expect((await w.read()).filter(text => text.includes('no item of yours tells the owner'))).toHaveLength(1);
    await w.host.clock.advance(5 * 60_000);
    await w.sweep();
    expect(w.items()).toHaveLength(0);
    await w.host.clock.advance(5 * 60_000 + 1_000);
    await w.sweep();
    expect(w.items()).toHaveLength(1);
    expect((await w.read()).filter(text => text.includes('no item of yours tells the owner'))).toHaveLength(1);
    const [item] = w.items();
    expect(item?.title).toBe('Done: Fix the typing mistake');
    expect(item?.why).toBe('It is finished.');
    expect(item?.context).toBe('nova says: The word is right now. I read the page again.');
    expect(JSON.stringify(item)).not.toMatch(/nobody|reviewed|looked/iu);

    await w.stage('done');
    await w.turnEnds();
    await w.sweep();
    expect(w.items()).toHaveLength(1);
    await w.host.stop();
  });

  test('its ferret stopped with the last word unsaid: the clock tells the owner', async () => {
    const w = await world('act');
    await w.stage('done', 'the old list is thrown away');
    w.ferrets.setState(NOVA, 'stopped');
    await w.sweep();
    expect(w.items()[0]?.context).toBe('nova says: the old list is thrown away');
    await w.host.stop();
  });

  test('its ferret has ended: it is not started again only to hear where the result goes, and no note is left on the task', async () => {
    const w = await world('act');
    await w.stage('done', 'the old list is thrown away');
    w.ferrets.setState(NOVA, 'stopped');
    await w.sweep();
    // The owner's plain notice stands on the first look, as before, and nothing woke the ended ferret for it.
    expect(w.items()).toHaveLength(1);
    expect(w.ferrets.resumes).toEqual([]);
    expect(await w.read()).toEqual([]);
    const task = (await w.store.get(w.id as never)) as { history: readonly { type: string; text?: string }[] };
    expect(task.history.filter(event => event.type === 'note' && (event.text ?? '').includes('Not delivered'))).toEqual(
      [],
    );
    await w.host.stop();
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

  test('what the owner writes on it reaches the ferret; a Got it only puts it away', async () => {
    const w = await world();
    await w.stage('built');
    await w.turnEnds();
    await w.late();
    const [item] = w.items();
    if (item === undefined) throw new Error('there is no item');
    const before = (await w.read()).length;
    await w.ownerAnswer(item.id, undefined, 'the other word is wrong too');
    const answer = w.asks.answers.filter(each => each.ask === item.id).at(-1);
    w.host.emit(AskAnsweredV2, { ask: item.id as never, answerId: answer?.answerId as never, raiser: 'board' });
    await w.host.settle();
    const told = (await w.read()).slice(before);
    expect(told.some(text => text.includes('which you finished: the other word is wrong too'))).toBe(true);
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

  test('its change is not committed and it told nothing: the Board’s item says so first, and Commit it reaches the ferret', async () => {
    const w = await world('make', 'tiny', ['src/badge.ts']);
    await w.stage('built');
    await w.turnEnds();
    await w.late();
    const [item] = w.items();
    if (item === undefined) throw new Error('there is no item');
    expect(item.why).toBe('The change lies in the folder, not committed. It is finished.');
    const before = (await w.read()).length;
    await w.ownerAnswer(item.id, 'commit-it');
    const answer = w.asks.answers.filter(each => each.ask === item.id).at(-1);
    w.host.emit(AskAnsweredV2, { ask: item.id as never, answerId: answer?.answerId as never, raiser: 'board' });
    await w.host.settle();
    const told = (await w.read()).slice(before);
    expect(told.filter(text => text.includes('The owner pressed "Commit it"'))).toHaveLength(1);
    await w.host.stop();
  });

  test('Leave it on the Board’s item tells the ferret nothing', async () => {
    const w = await world('make', 'tiny', ['src/badge.ts']);
    await w.stage('built');
    await w.turnEnds();
    await w.late();
    const [item] = w.items();
    if (item === undefined) throw new Error('there is no item');
    const before = (await w.read()).length;
    await w.ownerAnswer(item.id, 'leave-it');
    const answer = w.asks.answers.filter(each => each.ask === item.id).at(-1);
    w.host.emit(AskAnsweredV2, { ask: item.id as never, answerId: answer?.answerId as never, raiser: 'board' });
    await w.host.settle();
    expect((await w.read()).slice(before)).toEqual([]);
    await w.host.stop();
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

  test('an older Got it and a change git cannot see: the Board’s item comes', async () => {
    const w = await world();
    await w.raisesItself(false);
    await w.host.clock.advance(60_000);
    await w.beginsAgain();
    await w.stage('built');
    await w.turnEnds();
    await w.late();
    expect(w.items()).toHaveLength(1);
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
