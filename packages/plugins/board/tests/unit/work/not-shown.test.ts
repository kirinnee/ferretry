import { describe, expect, test } from 'bun:test';
import type { Task, TaskId } from '../../../contract/index.ts';
import {
  dueFor,
  type LeadStands,
  NotShown,
  type NotShownPorts,
  type YesQuestion,
} from '../../../daemon/lib/work/not-shown.ts';
import { boardTask } from '../../support/board.ts';

const MINUTE = 60_000;
const ASKED = Date.parse('2026-11-06T09:00:00.000Z');
const at = (minutes: number): number => ASKED + minutes * MINUTE;
const resting = (minutes: number): LeadStands => ({ is: 'resting', since: at(minutes) });
const stopped = (minutes: number): LeadStands => ({ is: 'stopped', since: at(minutes) });
const WORKING: LeadStands = { is: 'working' };
const OVER: LeadStands = { is: 'over' };

describe('what is due for a yes nobody sees', () => {
  test.each<[string, LeadStands | undefined, number | undefined, number, ReturnType<typeof dueFor>]>([
    ['its ferret works on for nine minutes', WORKING, undefined, 9, 'nothing'],
    ['its ferret works on for ten', WORKING, undefined, 10, 'tell'],
    ['its turn ended half a minute ago', resting(1), undefined, 1.5, 'nothing'],
    ['its turn ended a minute ago', resting(1), undefined, 2, 'tell'],
    ['one short turn after another, for ten minutes', resting(9.5), undefined, 10, 'tell'],
    ['it rested long before the plan was there', resting(-60), undefined, 0.5, 'nothing'],
    ['told, and its next turn ended just now', resting(24), at(12), 25, 'nothing'],
    ['told, and nothing it did showed it in thirty minutes', resting(29), at(12), 30, 'notice'],
    ['told ten minutes ago, and it rests since', resting(13), at(12), 23, 'notice'],
    ['told, and it works on', WORKING, at(12), 29, 'nothing'],
    ['told, and it works on for thirty minutes', WORKING, at(12), 30, 'notice'],
    ['it ended for good', OVER, undefined, 0, 'notice'],
    ['it stopped nine minutes ago', stopped(1), undefined, 10, 'nothing'],
    ['it stopped ten minutes ago: nobody starts it for this', stopped(1), undefined, 11, 'notice'],
    ['nobody can read it', undefined, undefined, 29, 'nothing'],
    ['nobody can read it for thirty', undefined, undefined, 30, 'notice'],
    ['nobody looked for an hour: its ferret hears it first', WORKING, undefined, 60, 'tell'],
    ['and has ten minutes then', WORKING, at(60), 69, 'nothing'],
    ['no more', WORKING, at(60), 70, 'notice'],
  ])('%s', (_name, lead, toldAt, now, due) => {
    expect(dueFor(ASKED, lead, toldAt, at(now))).toBe(due);
  });
});

const QUESTION: YesQuestion = {
  id: 'A12',
  of: 'spec',
  task: 'F3' as TaskId,
  version: 2,
  askedAt: ASKED,
  stands: 'alone',
};

const world = (asked: readonly YesQuestion[], lead: LeadStands | undefined = resting(0), task?: Partial<Task>) => {
  const held = {
    questions: asked,
    moved: false,
    task: boardTask({ id: 'F3' as TaskId, owner: 'f1', ...task }) as Task | undefined,
    now: at(11),
    whose: { yes: 'owner' } as { readonly yes: 'owner' | 'lead'; readonly changed?: true },
  };
  const did: string[] = [];
  const kept: string[][] = [];
  const warned: string[] = [];
  const ports: NotShownPorts = {
    questions: {
      open: async () => held.questions,
      ledBy: async () => held.moved,
      notice: async (question, about, runs) => void did.push(`notice ${question.id} ${about.id} runs=${String(runs)}`),
      keepOnly: async ids => void kept.push([...ids]),
    },
    whose: async () => held.whose,
    get: async () => held.task,
    lead: async () => lead,
    note: async (_id, text) => {
      did.push('note');
      const { task: now } = held;
      if (now === undefined) return;
      const line = { type: 'note', text, actor: { kind: 'daemon' }, at: new Date(held.now).toISOString(), seq: 99 };
      held.task = { ...now, history: [...now.history, line as never] };
    },
    tell: async (ferret, text, key) => void did.push(`tell ${ferret} ${key}: ${text}`),
    nowMs: () => held.now,
    warn: message => void warned.push(message),
  };
  return { rule: new NotShown(ports), held, did, kept, warned, ports };
};

describe('the second word and the notice', () => {
  test('once each: the line in the story first, then the word, then one notice ten minutes later', async () => {
    const w = world([QUESTION]);
    await w.rule.look();
    expect(w.did).toEqual([
      'note',
      expect.stringContaining('tell f1 not-shown-A12-1: The spec of &F3 (version 2) waits'),
    ]);
    await w.rule.look();
    expect(w.did).toHaveLength(2);
    w.held.now = at(21);
    await w.rule.look();
    expect(w.did.slice(2)).toEqual(['notice A12 F3 runs=true']);
  });

  test('a question that stands on an item says nothing, and only the hidden ones keep their notice', async () => {
    const w = world([{ ...QUESTION, id: 'A10', stands: 'seen' }, QUESTION], stopped(0));
    await w.rule.look();
    expect(w.kept).toEqual([['A12']]);
    expect(w.did).toEqual(['notice A12 F3 runs=false']);
  });

  test('seen on an item and out of sight again: the word comes once more, a minute after that, then the notice', async () => {
    const w = world([QUESTION]);
    await w.rule.look();
    w.held.now = at(15);
    w.held.questions = [{ ...QUESTION, stands: 'seen' }];
    await w.rule.look();
    w.held.questions = [QUESTION];
    w.held.now = at(15.5);
    await w.rule.look();
    expect(w.did.filter(each => each !== 'note')).toHaveLength(1);
    w.held.now = at(16);
    await w.rule.look();
    expect(w.did.at(-1)).toContain('tell f1 not-shown-A12-2:');
    w.held.now = at(26);
    await w.rule.look();
    expect(w.did.at(-1)).toBe('notice A12 F3 runs=true');
  });

  test('its item was answered with words: the word is to write that item again', async () => {
    const w = world([{ ...QUESTION, stands: 'rests' }]);
    await w.rule.look();
    expect(w.did.at(-1)).toContain('Approve is away until you write that item again');
    expect(w.did.at(-1)).not.toContain('no open item of yours');
  });

  test('handed on to another ferret: the time counts anew, and the new lead hears the word', async () => {
    const w = world([QUESTION]);
    await w.rule.look();
    w.held.now = at(12);
    w.held.moved = true;
    await w.rule.look();
    w.held.moved = false;
    w.held.now = at(12.5);
    await w.rule.look();
    expect(w.did.filter(each => each.startsWith('tell') || each.startsWith('notice'))).toHaveLength(1);
    w.held.now = at(13);
    await w.rule.look();
    expect(w.did.at(-1)).toContain('tell f1 not-shown-A12-2:');
  });

  test('a ferret nobody can read: the notice after thirty minutes does not say that it stopped', async () => {
    const w = world([QUESTION]);
    Object.assign(w.ports, { lead: async () => undefined });
    w.held.now = at(29);
    await w.rule.look();
    expect(w.did).toEqual([]);
    w.held.now = at(30);
    await w.rule.look();
    expect(w.did).toEqual(['notice A12 F3 runs=true']);
  });

  test('the word fell out of what is read of the story: it is known all the same, and the notice comes', async () => {
    const w = world([QUESTION]);
    await w.rule.look();
    w.held.task = boardTask({ id: 'F3' as TaskId, owner: 'f1' });
    w.held.now = at(20);
    await w.rule.look();
    expect(w.did).toHaveLength(2);
    w.held.now = at(21);
    await w.rule.look();
    expect(w.did.slice(2)).toEqual(['notice A12 F3 runs=true']);
  });

  test('a yes that is its lead’s to give: one word that says so, and never a notice for the owner', async () => {
    const w = world([QUESTION]);
    w.held.whose = { yes: 'lead' };
    await w.rule.look();
    expect(w.did).toEqual(['note', expect.stringContaining('(version 2) has no yes yet. You decide who says yes: say yes yourself (fy task approve F3)')]);
    for (const minutes of [21, 60, 600]) {
      w.held.now = at(minutes);
      await w.rule.look();
    }
    expect(w.did).toHaveLength(2);
    const over = world([QUESTION], OVER);
    over.held.whose = { yes: 'lead' };
    await over.rule.look();
    expect(over.did).toEqual([]);
  });

  test('one that was the owner’s until now: its lead hears it once, also while the item stands', async () => {
    const w = world([{ ...QUESTION, stands: 'seen' }], WORKING);
    w.held.whose = { yes: 'lead', changed: true };
    w.held.now = at(1);
    await w.rule.look();
    expect(w.did).toEqual(['note', expect.stringMatching(/You decide who says yes: .* It stands on your item as well: the owner can still press there\.$/u)]);
    w.held.whose = { yes: 'lead' };
    w.held.now = at(60);
    await w.rule.look();
    expect(w.did).toHaveLength(2);
  });

  test('two looks at once say one word', async () => {
    const w = world([QUESTION]);
    await Promise.all([w.rule.look(), w.rule.look()]);
    expect(w.did.map(each => each.split(' ')[0])).toEqual(['note', 'tell']);
  });

  test('a task that is dropped, or gone, gets nothing', async () => {
    const dropped = world([QUESTION], OVER, { dropped: { reason: 'no', at: '2026-11-06T09:00:00.000Z' } });
    await dropped.rule.look();
    const gone = world([QUESTION], OVER);
    gone.held.task = undefined;
    await gone.rule.look();
    expect([...dropped.did, ...gone.did]).toEqual([]);
  });

  test('one that fails is said in the log and holds back no other; Asks that is away is said once', async () => {
    const w = world([QUESTION, { ...QUESTION, id: 'A13' }], OVER);
    const { notice } = w.ports.questions;
    Object.assign(w.ports.questions, {
      notice: async (...given: Parameters<typeof notice>) => {
        if (given[0].id === 'A12') throw new Error('asks is away');
        await notice(...given);
      },
    });
    await w.rule.look();
    expect(w.did).toEqual(['notice A13 F3 runs=false']);
    Object.assign(w.ports.questions, { open: async () => await Promise.reject(new Error('asks is away')) });
    await w.rule.look();
    expect(w.warned).toEqual([
      'whether the owner sees the question about &F3 was not looked at: Error: asks is away',
      'whether the owner sees the question about any task was not looked at: Error: asks is away',
    ]);
  });
});
