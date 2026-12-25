import { describe, expect, it } from 'bun:test';
import type { Task, TaskId } from '../../../contract/index.ts';
import { actorOf, type BoardCaller, requireValidTask } from '../../../daemon/lib/board/index.ts';
import type { ItemState } from '../../../daemon/lib/work/no-review-service.ts';
import type { RealChange } from '../../../daemon/lib/work/real-change.ts';
import { commitWords, type TinyItem, TinyService } from '../../../daemon/lib/work/tiny-service.ts';
import { AGENT_ASK, boardTask } from '../../support/board.ts';
import { workWorld } from '../../support/work.ts';
import { triage } from './fixtures.ts';

const F1 = 'F1' as TaskId;
const LEAD: BoardCaller = { kind: 'ferret', ferret: 'lead' };
const SHA = 'a'.repeat(40);
const LATER = 'b'.repeat(40);
const AT = 'aaaaaaaaaa';
/** The item about the first commit. */
const SHOWN = { task: F1, newest: AT };
const read = (lines: number, over: Partial<Extract<RealChange, { kind: 'read' }>> = {}): RealChange => ({
  kind: 'read',
  commits: lines === 0 ? [] : [SHA],
  files: lines === 0 ? [] : [{ path: 'src/badge.ts', lines }],
  uncommitted: [],
  others: [],
  ...over,
});

const rig = async (change: RealChange, over: Partial<Task> = {}, kind: 'make' | 'act' | 'find-out' = 'make') => {
  const world = workWorld([boardTask({ id: F1, owner: 'lead' })]);
  // Its ferret calls it tiny: the Board itself moves it to work with the quick mark.
  await world.work.triage(F1, { triage: triage({ kind, size: 'tiny' }) }, LEAD);
  world.store.cards.set(F1, { ...(world.store.cards.get(F1) as Task), ...over });
  const said: { ferret: string; text: string; key: string; start: boolean }[] = [];
  const state = {
    change,
    edited: true,
    rounds: true,
    raiseFails: false,
    planFails: false,
    doneFails: false,
    items: new Map<string, ItemState>(),
    closeFails: false,
    raised: [] as TinyItem[],
    said,
    notes: [] as (string | undefined)[],
    warned: [] as string[],
    closed: [] as string[],
  };
  const keep = async (ferret: string, text: string, key: string, about: { start: boolean }) => {
    if (!said.some(each => each.key === key)) said.push({ ferret, text, key, start: about.start });
  };
  const service = new TinyService({
    work: {
      ...world.ports,
      reviews: world.reviews,
      valid: requireValidTask,
      actorOf: caller => actorOf(caller, world.ports.names),
    },
    host: world.board,
    change: async () => state.change,
    edited: async () => state.edited,
    focusOf: async () => ({ id: F1 }),
    item: {
      raise: async (newest, item) => {
        if (state.raiseFails) throw new Error('asks is down');
        if (state.items.has(newest)) return;
        state.items.set(newest, 'open');
        state.raised.push(item);
      },
      state: async (_id, newest) => state.items.get(newest) ?? 'none',
      open: async () =>
        [...state.items]
          .filter(([, how]) => how === 'open')
          .map(([newest]) => ({
            task: F1,
            newest,
            close: async (why: string) => {
              if (state.closeFails) throw new Error('asks is down');
              state.items.set(newest, 'again');
              state.closed.push(why);
            },
          })),
    },
    say: keep,
    tell: async (_task, text, key) => await keep('lead', text, key, { start: true }),
    note: async (id, text) => void (await world.board.act(id, { action: 'note', text }, { kind: 'daemon' })),
    noteDone: async (_id, _ferret, message) => {
      if (state.doneFails) throw new Error('the store is down');
      state.notes.push(message);
    },
    move: async (id, request, caller) => await world.work.move(id, request, caller),
    plan: async task => {
      if (state.planFails) throw new Error('the rounds cannot be asked');
      return { text: `1. plan it, from ${task.work.stage}`, rounds: true };
    },
    rounds: async () => state.rounds,
    warn: message => void state.warned.push(message),
  });
  const now = (): Task => world.store.cards.get(F1) as Task;
  const stage = async (to: 'built' | 'done' | 'spec', reason?: string, caller: BoardCaller = LEAD) =>
    await service.around(
      F1,
      { stage: to, ...(reason === undefined ? {} : { reason }) },
      caller,
      async request => await world.work.move(F1, request, caller),
    );
  return { service, state, now, stage, world };
};

describe('a tiny task that says it is finished', () => {
  it('should stand at built with ONE item when the change is small and committed, however it is said', async () => {
    const byStage = await rig(read(8));
    await byStage.stage('built');
    expect(byStage.now().work.stage).toBe('built');
    const byDone = await rig(read(8));
    expect(await byDone.service.done('lead', 'shipped')).toBe(true);
    expect(await byDone.service.done('lead', 'shipped')).toBe(true);
    expect(byDone.now().work.stage).toBe('built');
    for (const { state } of [byStage, byDone]) {
      expect(state.raised).toHaveLength(1);
      expect(state.raised[0]?.review).toBe(true);
    }
  });

  it('should go back to its spec with the reason when the change is more, and raise nothing', async () => {
    const byStage = await rig(read(20));
    await expect(byStage.stage('built')).rejects.toThrow('is not tiny: it changed 20 lines in 1 file');
    const byDone = await rig(read(20));
    expect(await byDone.service.done('lead', undefined)).toBe(true);
    expect(byDone.state.said[0]?.text).toContain('It is back at its spec');
    for (const { state, now } of [byStage, byDone]) {
      expect(now().work.stage).toBe('spec');
      expect(now().work.triage?.quick).toBeUndefined();
      expect(state.raised).toHaveLength(0);
    }
  });

  it('should move nothing when the words about the plan cannot be made', async () => {
    const world = await rig(read(20));
    world.state.planFails = true;
    await expect(world.stage('built')).rejects.toThrow('the rounds cannot be asked');
    expect(world.now().work.stage).toBe('work');
    world.state.planFails = false;
    await expect(world.stage('built')).rejects.toThrow('1. plan it, from spec');
    expect(world.now().work.stage).toBe('spec');
  });

  it('should not be finished while its change is not committed, and take "not mine" for an answer', async () => {
    const dirty = read(0, { uncommitted: ['src/badge.ts'] });
    const world = await rig(dirty);
    await expect(world.stage('built')).rejects.toThrow('Commit the ones YOU changed, by name');
    expect(world.now().work.stage).toBe('work');
    await world.service.done('lead', 'done');
    expect(world.state.said[0]?.text).toContain('is not finished');
    await world.stage('built', 'not mine');
    expect(world.now().work.stage).toBe('built');
    expect(world.state.raised[0]?.review).toBe(false);
  });

  it('should pass a look-up, a helper’s task and the owner through as today, with no item', async () => {
    const lookUp = await rig(read(0), {}, 'find-out');
    await lookUp.stage('done');
    expect(lookUp.now().work.stage).toBe('done');
    const owner = await rig(read(20));
    await owner.stage('built', 'mine', { kind: 'owner' });
    expect(owner.now().work.stage).toBe('built');
    const agents = await rig(read(20), { ask: AGENT_ASK, askedBy: 'agent' });
    expect(await agents.service.done('lead', 'x')).toBe(false);
    await agents.stage('built');
    expect(agents.now().work.stage).toBe('built');
    for (const { state } of [lookUp, owner, agents]) expect(state.raised).toHaveLength(0);
  });

  it('should build an act that changed files like a made thing', async () => {
    const act = await rig(read(3), {}, 'act');
    await act.stage('done');
    expect(act.now().work).toMatchObject({ kind: 'make', stage: 'built' });
    expect(act.state.raised).toHaveLength(1);
  });

  it('should move nothing when git or the item fails, say so, and end in one item when it is said again', async () => {
    const slow = await rig({ kind: 'later', why: 'git took too long' });
    await expect(slow.stage('built')).rejects.toThrow('say it again in a moment');
    await slow.service.done('lead', 'x');
    expect(slow.state.said[0]?.text).toContain('cannot be read right now');
    const down = await rig(read(3));
    down.state.raiseFails = true;
    await expect(down.stage('built')).rejects.toThrow('asks is down');
    await down.service.done('lead', 'x');
    expect(down.state.said[0]?.text).toContain('could not be finished just now');
    expect(down.now().work.stage).toBe('work');
    down.state.raiseFails = false;
    await down.stage('built');
    expect(down.state.raised).toHaveLength(1);
  });

  it('should finish with an item that offers no review where the folder has no git', async () => {
    const world = await rig({ kind: 'unread', lacks: 'git', why: 'the folder has no git' });
    await world.stage('built');
    expect(world.now().work.stage).toBe('built');
    expect(world.state.raised[0]).toMatchObject({ review: false });
    expect(world.state.raised[0]?.change).toBeUndefined();
    const byDone = await rig({ kind: 'unread', lacks: 'git', why: 'the folder has no git' });
    expect(await byDone.service.done('lead', 'x')).toBe(true);
    expect(byDone.now().work.stage).toBe('built');
  });

  it('should never end a make task on the bare word that it is done', async () => {
    const nothing = await rig(read(0));
    nothing.state.edited = false;
    // A turn in which it only read or asked something is no reason to say so.
    expect(await nothing.service.turnEnded('lead')).toBe(true);
    expect(nothing.state.said).toHaveLength(0);
    expect(await nothing.service.done('lead', 'all done')).toBe(true);
    expect(nothing.state.said[0]?.text).toContain('is not finished: no change of yours was committed in this folder');
    // Somebody who only looks at the task finishes nothing.
    const other = await rig(read(3));
    expect(await other.service.done('somebody-else', 'done')).toBe(true);
    expect(other.state.notes).toEqual(['done']);
    // While it waits on another task its done is not taken, and nobody is told of a change too early.
    const waits = await rig(read(3), { dependsOn: [{ task: { id: 'F2' as TaskId }, until: 'shipped' }] });
    waits.world.store.cards.set('F2' as TaskId, boardTask({ id: 'F2' as TaskId, owner: 'lead' }));
    expect(await waits.service.done('lead', 'done')).toBe(true);
    expect(waits.state.said[0]?.text).toContain('waits on another task');
    // It has nothing to do until that one is over, so the done that ended it does not start it again.
    expect(waits.state.said[0]?.start).toBe(false);
    await expect(waits.stage('built')).rejects.toThrow();
    expect(waits.state.raised).toHaveLength(0);
    for (const { now } of [nothing, other, waits]) expect(now().work.stage).toBe('work');
  });

  it('should start its ferret again for a done that finished nothing, twice at most until the task moves', async () => {
    const world = await rig(read(0, { uncommitted: ['src/badge.ts'] }));
    for (const start of [true, true, false]) {
      world.state.said.length = 0;
      expect(await world.service.done('lead', 'x')).toBe(true);
      expect(world.state.said.map(each => each.start)).toEqual([start]);
      await world.world.board.act(F1, { action: 'note', text: 'done: x' }, { kind: 'daemon' });
    }
  });

  it('should count a done that failed too, and start nobody for one that could not be kept', async () => {
    const world = await rig(read(3));
    world.state.raiseFails = true;
    for (const start of [true, true, false]) {
      world.state.said.length = 0;
      world.state.notes.length = 0;
      expect(await world.service.done('lead', 'x')).toBe(true);
      expect(world.state.said[0]?.text).toContain('could not be finished just now');
      expect(world.state.said.map(each => each.start)).toEqual([start]);
      expect(world.state.notes).toEqual(['x']);
      await world.world.board.act(F1, { action: 'note', text: 'done: x' }, { kind: 'daemon' });
    }
    const lost = await rig(read(3));
    lost.state.raiseFails = true;
    lost.state.doneFails = true;
    expect(await lost.service.done('lead', 'x')).toBe(true);
    expect(lost.state.said.map(each => each.start)).toEqual([false]);
  });

  it('should let the ferret itself take it back to its spec', async () => {
    const world = await rig(read(0));
    await world.stage('spec', 'the name of the button is open');
    expect(world.now().work).toMatchObject({ stage: 'spec', triage: { size: 'small' } });
    await expect(world.stage('spec', 'x', { kind: 'ferret', ferret: 'stranger' })).rejects.toThrow();
  });
});

describe('a tiny task whose ferret says nothing', () => {
  it('should be looked at when the turn ends, and told once what is owed', async () => {
    const dirty = await rig(read(0, { uncommitted: ['src/badge.ts'] }));
    await dirty.service.turnEnded('lead');
    await dirty.service.turnEnded('lead');
    expect(dirty.state.said.map(each => each.key)).toEqual(['tiny-commit-F1']);
    dirty.state.change = read(20);
    await dirty.service.turnEnded('lead');
    expect(dirty.now().work.stage).toBe('spec');
    const small = await rig(read(4));
    await small.service.turnEnded('lead');
    await small.service.turnEnded('lead');
    expect(small.state.said).toHaveLength(1);
    expect(small.state.said[0]?.text).toContain('When it is finished, say so');
    expect(small.now().work.stage).toBe('work');
  });

  it('should judge its own tiny task only, and leave every other turn to the other checks', async () => {
    const tiny = await rig(read(4));
    expect(await tiny.service.turnEnded('lead')).toBe(true);
    expect(await tiny.service.turnEnded('somebody-else')).toBe(false);
    const agents = await rig(read(20), { ask: AGENT_ASK, askedBy: 'agent' });
    expect(await agents.service.turnEnded('lead')).toBe(false);
    expect(agents.state.said).toHaveLength(0);
  });

  it('should take the item back and send the task to its spec when the change grew after the owner was asked', async () => {
    const world = await rig(read(4));
    await world.stage('built');
    expect(await world.service.turnEnded('lead')).toBe(true);
    expect(world.state.closed).toHaveLength(0);
    expect(world.state.said).toHaveLength(0);
    world.state.change = read(20);
    expect(await world.service.answered(SHOWN, 'got-it', 'an1', false)).toMatchObject({ kind: 'final' });
    expect(await world.service.turnEnded('lead')).toBe(true);
    expect(world.now().work.stage).toBe('spec');
    expect(world.state.closed[0]).toContain('It is more than a small change: it changed 20 lines in 1 file');
    expect(await world.service.answered(SHOWN, 'got-it', 'an2', false)).toMatchObject({ kind: 'gone' });
    expect(world.state.said[0]?.text).toContain('is not tiny');
  });

  it('should warn, not throw, when it cannot be looked at', async () => {
    const world = await rig(read(4));
    world.world.store.cards.delete(F1);
    expect(await world.service.turnEnded('lead')).toBe(false);
    expect(world.state.said).toHaveLength(0);
    const slow = await rig(read(20));
    slow.world.store.get = async () => {
      throw new Error('the store is busy');
    };
    expect(await slow.service.turnEnded('lead')).toBe(false);
    expect(slow.state.warned[0]).toContain('the store is busy');
  });
});

describe('a small change that is not the whole story', () => {
  const EDITED = read(3, { uncommitted: ['src/notes.ts'] });

  it('should ask its ferret ONCE whose the rest is, and name it to the owner when nobody says', async () => {
    const world = await rig(EDITED);
    await expect(world.stage('built')).rejects.toThrow('Is any of it yours?');
    expect(world.now().work.stage).toBe('work');
    await world.stage('built');
    expect(world.now().work.stage).toBe('built');
    expect(world.state.raised[0]?.change?.uncommitted).toEqual(['src/notes.ts']);

    const mine = await rig(EDITED);
    await mine.stage('built', 'not mine');
    expect(mine.now().work.stage).toBe('built');
    // It said so: the end of its turn does not ask the same again.
    await mine.service.turnEnded('lead');
    expect(mine.state.said).toHaveLength(0);

    const linked = await rig(read(3, { others: [LATER] }));
    await linked.service.done('lead', 'shipped');
    expect(linked.state.said[0]?.text).toContain('commits not linked to it: bbbbbbbbbb');
    await linked.service.turnEnded('lead');
    expect(linked.state.said.map(each => each.text)).toHaveLength(2);
    expect(linked.state.said[1]?.text).toContain('When it is finished, say so');
    await linked.service.done('lead', 'shipped');
    expect(linked.now().work.stage).toBe('built');
  });

  it('should ask it at the end of the turn too, once, and move nothing when the task changed meanwhile', async () => {
    const world = await rig(EDITED);
    await world.service.turnEnded('lead');
    expect(world.state.said.map(each => each.key)).toEqual([`tiny-rest-F1-${AT}`]);
    await world.service.turnEnded('lead');
    expect(world.state.said.map(each => each.key)).toEqual([`tiny-rest-F1-${AT}`, `tiny-say-F1-${AT}`]);

    const gone = await rig(read(3), {}, 'act');
    gone.world.board.write = (async (_id: TaskId, decide: (current: undefined) => Promise<unknown>) =>
      await decide(undefined)) as never;
    await expect(gone.stage('done')).rejects.toThrow('the task changed meanwhile');
    expect(gone.state.raised).toHaveLength(0);
  });

  it('should ask where the work is when its ferret worked and no commit of it is in this folder', async () => {
    const world = await rig(read(0));
    await expect(world.stage('built')).rejects.toThrow('fy task link F1 --commit <sha>');
    await world.service.turnEnded('lead');
    await world.service.turnEnded('lead');
    expect(world.state.said.map(each => each.key)).toEqual(['tiny-link-F1']);
    // Linked, it is judged like any other: two hundred lines are not tiny.
    world.state.change = read(200);
    await expect(world.stage('built')).rejects.toThrow('is not tiny');

    const nothing = await rig(read(0));
    await nothing.stage('built', 'nothing changed');
    expect(nothing.now().work.stage).toBe('built');
    expect(nothing.state.raised[0]).toMatchObject({ review: false });
    // An act that changed nothing and was not seen working ends as before.
    const idle = await rig(read(0), {}, 'act');
    idle.state.edited = false;
    await idle.stage('done');
    expect(idle.now().work.stage).toBe('done');
    expect(idle.state.raised).toHaveLength(0);
  });

  it('should judge what comes after the owner answered in words, however it is said to be done', async () => {
    for (const lines of [30, 3]) {
      for (const how of ['stage', 'done', 'signal', 'turn'] as const) {
        const world = await rig(read(3));
        await world.stage('built');
        world.state.items.set(AT, 'again');
        world.state.change = read(lines, { commits: [SHA, LATER] });
        if (how === 'stage') await world.stage('built').catch(() => undefined);
        else if (how === 'done') await world.stage('done').catch(() => undefined);
        else if (how === 'signal') await world.service.done('lead', 'did it');
        else await world.service.turnEnded('lead');
        expect(world.now().work.stage).toBe(lines === 30 ? 'spec' : 'built');
        // The end of a turn only tells its ferret to say it: the owner is asked on its word.
        expect(world.state.items.get('bbbbbbbbbb')).toBe(lines === 30 || how === 'turn' ? undefined : 'open');
      }
    }
  });

  it('should ask him about work beside the linked commit he was shown', async () => {
    const world = await rig(read(3));
    await world.stage('built');
    world.state.items.set(AT, 'again');
    world.state.change = read(3, { others: [LATER] });
    await world.service.done('lead', 'done');
    await world.service.done('lead', 'done');
    expect(world.now().work.stage).toBe('built');
    expect(world.state.items.get(`${AT}bbbbbbbbbb`)).toBe('open');
    expect(world.state.raised.at(-1)?.change?.others).toEqual([LATER]);
  });

  it('should finish the ordinary way when he was shown exactly this and answered in words', async () => {
    const world = await rig(read(3));
    await world.stage('built');
    world.state.items.set(AT, 'again');
    await world.stage('done');
    expect(world.now().work.stage).toBe('done');
  });

  it('should leave a task alone that the owner himself called built', async () => {
    const world = await rig(read(200));
    await world.stage('built', 'I looked', { kind: 'owner' });
    expect(await world.service.turnEnded('lead')).toBe(false);
    expect(await world.service.done('lead', 'x')).toBe(false);
    await world.stage('done');
    expect(world.now().work.stage).toBe('done');
  });

  it('should hold one open item, about the newest work, and close one whose task is no tiny one any more', async () => {
    const world = await rig(read(3));
    await world.stage('built');
    world.state.change = read(5, { commits: [SHA, LATER] });
    await world.stage('built');
    expect([...world.state.items]).toEqual([
      [AT, 'again'],
      ['bbbbbbbbbb', 'open'],
    ]);
    await world.service.tidy();
    expect(world.state.closed).toHaveLength(1);
    world.state.closeFails = true;
    await world.stage('spec', 'the colour is open');
    expect(world.now().work.stage).toBe('spec');
    await world.service.tidy();
    expect(world.state.warned).toEqual([
      'asks is down',
      'the items about small changes were not looked at: asks is down',
    ]);
    world.state.closeFails = false;
    await world.service.tidy();
    expect(world.state.items.get('bbbbbbbbbb')).toBe('again');
  });
});

describe('the owner’s press on a small change', () => {
  const atBuilt = async (lines = 4) => {
    const world = await rig(read(lines));
    await world.stage('built');
    return world;
  };

  it('should finish the task on Got it, from the recorded answer only, and once', async () => {
    const world = await atBuilt();
    expect(await world.service.answered(SHOWN, 'got-it', 'an1', false)).toBe('applied');
    expect(world.now().work.stage).toBe('built');
    await world.service.answered(SHOWN, 'got-it', 'an1', true);
    expect(await world.service.answered(SHOWN, 'got-it', 'an1', true)).toBe('applied');
    expect(world.now().work.stage).toBe('done');
  });

  it('should send it back to its spec on Have it reviewed, tell its ferret once, and refuse a later one', async () => {
    const world = await atBuilt();
    expect(await world.service.answered(SHOWN, 'review', 'an1', false)).toBe('applied');
    expect(world.now().work.stage).toBe('built');
    await world.service.answered(SHOWN, 'review', 'an1', true);
    await world.service.answered(SHOWN, 'review', 'an1', true);
    expect(world.now().work.stage).toBe('spec');
    const told = world.state.said.filter(each => each.key === 'tiny-review-an1');
    expect(told).toHaveLength(1);
    expect(told[0]?.text).toContain('Take back only the ones YOU made');
    const done = await atBuilt();
    await done.service.answered(SHOWN, 'got-it', 'an1', true);
    expect(await done.service.answered(SHOWN, 'review', 'an2', false)).toMatchObject({ kind: 'gone' });
    done.world.store.cards.delete(F1);
    expect(await done.service.answered(SHOWN, 'review', 'an2', false)).toMatchObject({ kind: 'gone' });
  });

  it('should not take a Got it for more than he was shown, and have its ferret ask again', async () => {
    const world = await atBuilt();
    world.state.change = read(5, { commits: [SHA, LATER] });
    expect(await world.service.answered(SHOWN, 'got-it', 'an1', false)).toMatchObject({
      refused: expect.stringContaining('you have not been shown all of it'),
    });
    expect(world.state.said.map(each => each.key)).toEqual(['tiny-say-F1-bbbbbbbbbb']);
    world.state.change = { kind: 'later', why: 'git took too long' };
    expect(await world.service.answered(SHOWN, 'got-it', 'an1', false)).toMatchObject({
      refused: expect.stringContaining('press again in a moment'),
    });
    expect(world.now().work.stage).toBe('built');
  });

  it('should pass on what the owner writes instead of pressing', async () => {
    const world = await atBuilt();
    await world.service.wrote(F1, 'make it red', 'an1');
    expect(world.state.said.at(-1)?.text).toContain('your small change: make it red');
    expect(world.state.said.at(-1)?.text).toContain('fy task stage F1 built');
    world.world.store.cards.delete(F1);
    await world.service.wrote(F1, 'make it blue', 'an2');
    expect(world.state.said).toHaveLength(1);
  });

  it('should hold the ferret’s own done while the owner has not answered', async () => {
    const world = await atBuilt();
    await expect(world.stage('done')).rejects.toThrow('a Got it there finishes it');
    expect(await world.service.done('lead', 'done')).toBe(true);
    expect(world.now().work.stage).toBe('built');
  });
});

it('names the commits as the owner reads them', () => {
  expect([commitWords([SHA]), commitWords([SHA, 'b'.repeat(40)])]).toEqual([
    'commit aaaaaaaaaa',
    'commits aaaaaaaaaa, bbbbbbbbbb',
  ]);
});
