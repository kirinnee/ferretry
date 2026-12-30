import { describe, expect, test } from 'bun:test';
import { type Task, type TaskId, UNREAD_KIND } from '../../../contract/index.ts';
import {
  beginsFor,
  type LeadStands,
  NotShown,
  type NotShownPorts,
  type YesQuestion,
} from '../../../daemon/lib/work/not-shown.ts';
import type { RoadEnd, RoadWord } from '../../../daemon/lib/work/one-road.ts';
import { boardTask } from '../../support/board.ts';

const MINUTE = 60_000;
const ASKED = Date.parse('2026-11-06T09:00:00.000Z');
const at = (minutes: number): number => ASKED + minutes * MINUTE;
const resting = (minutes: number): LeadStands => ({ is: 'resting', since: at(minutes) });
const stopped = (minutes: number): LeadStands => ({ is: 'stopped', since: at(minutes) });
const WORKING: LeadStands = { is: 'working' };
const OVER: LeadStands = { is: 'over' };

describe('when the road begins for a yes nobody sees', () => {
  test.each<[string, LeadStands | undefined, number, boolean]>([
    ['its ferret works on for nine minutes', WORKING, 9, false],
    ['its ferret works on for ten', WORKING, 10, true],
    ['its turn ended half a minute ago', resting(1), 1.5, false],
    ['its turn ended a minute ago', resting(1), 2, true],
    ['one short turn after another, for ten minutes', resting(9.5), 10, true],
    ['it rested long before the plan was there', resting(-60), 0.5, false],
    ['it ended for good: the road passes it over at once', OVER, 0, true],
    ['it stopped just now: nobody starts it for this, its lead hears it', stopped(0), 0, true],
    ['nobody can read it', undefined, 9, false],
    ['nobody can read it for ten minutes', undefined, 10, true],
  ])('%s', (_name, lead, now, begins) => {
    expect(beginsFor(ASKED, lead, at(now))).toBe(begins);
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
    end: 'waiting' as RoadEnd,
    itemsOn: true,
    /** `undefined`: nobody can read it now. */
    lead: lead as LeadStands | undefined,
    whose: { yes: 'owner' } as { readonly yes: 'owner' | 'lead'; readonly changed?: true },
  };
  const looks: RoadWord[][] = [];
  const left: string[] = [];
  const over: { readonly still: string[]; readonly marks: string[] }[] = [];
  const ended: string[] = [];
  const line: { now?: string; fails?: true } = {};
  const warned: string[] = [];
  const ports: NotShownPorts = {
    questions: {
      open: async () => held.questions,
      ledBy: async () => held.moved,
    },
    whose: async () => held.whose,
    get: async () => held.task,
    lead: async () => held.lead,
    road: async words => {
      looks.push([...words]);
      return new Map(words.map(word => [word.key, held.end]));
    },
    leave: async (task, line, toRead, key) => void left.push(`${task} ${key}: ${line} | ${toRead}`),
    over: async (mine, still) =>
      void over.push({
        still: [...still],
        marks: [
          'A spec waits for your yes. Approve is on this page.',
          'A design waits for your yes. Approve is on this page.',
          'A design waits for a yes, and no ferret runs that could say it. Approve is on this page.',
          'something else',
        ].filter(mine),
      }),
    line: async () => line.now,
    end: async (task, why) => {
      if (line.fails) throw new Error('the board is busy');
      ended.push(`${task}: ${why}`);
    },
    itemsOn: () => held.itemsOn,
    nowMs: () => held.now,
    warn: message => void warned.push(message),
  };
  return { rule: new NotShown(ports), held, looks, left, over, ended, line, warned, ports };
};

describe('the road for a plan nobody shows', () => {
  test('nothing is raised: the ferret, then its lead, then the task, in one word for the road', async () => {
    const w = world([QUESTION]);
    await w.rule.look();
    expect(w.looks).toHaveLength(1);
    const [word] = w.looks[0] ?? [];
    expect(word).toMatchObject({
      task: 'F3',
      ferret: 'f1',
      key: `not-shown:A12:${String(ASKED)}`,
      since: '2026-11-06T09:00:00.000Z',
    });
    expect(word?.line).toContain('The spec of &F3 (version 2) waits for the owner');
    expect(word?.line).toContain('Put `links: {tasks: [F3]}`');
    expect(await word?.leadLine('Nova')).toContain('which Nova leads');
    await word?.leave();
    expect(w.left).toEqual([expect.stringContaining('F3 not-shown:A12:')]);
    expect(w.left[0]).toContain('A spec waits for your yes. Approve is on this page.');
    expect(w.left[0]).toContain(
      'No ferret showed you the spec (version 2) when it was written. The whole spec is on this page, with Approve while it is open.',
    );
    expect(w.left[0]).not.toContain('&F3');
  });

  test('it is not due yet: the ferret has its moment, and the road is not asked', async () => {
    const w = world([QUESTION], WORKING);
    w.held.now = at(9);
    await w.rule.look();
    expect(w.looks).toEqual([]);
  });

  test('a question that stands on an item says nothing, and only the hidden ones go the road', async () => {
    const w = world([{ ...QUESTION, id: 'A10', stands: 'seen' }, QUESTION], stopped(0));
    await w.rule.look();
    expect(w.looks[0]?.map(word => word.key)).toEqual([`not-shown:A12:${String(ASKED)}`]);
  });

  test('ten hidden plans, one look: Asks is read once, and nothing again for a word', async () => {
    const asked = Array.from({ length: 10 }, (_, index) => ({ ...QUESTION, id: `A${String(200 + index)}` }));
    const w = world(asked);
    let reads = 0;
    const { open } = w.ports.questions;
    Object.assign(w.ports.questions, {
      open: async () => {
        reads += 1;
        return await open();
      },
    });
    await w.rule.look();
    for (const word of w.looks[0] ?? []) expect(await word.settled()).toBe(false);
    expect(reads).toBe(1);
  });

  test('seen on an item and out of sight again is another occasion, counted from then', async () => {
    const w = world([QUESTION]);
    await w.rule.look();
    w.held.now = at(15);
    w.held.questions = [{ ...QUESTION, stands: 'seen' }];
    await w.rule.look();
    w.held.questions = [QUESTION];
    w.held.now = at(15.5);
    await w.rule.look();
    expect(w.looks).toHaveLength(1);
    w.held.now = at(26);
    await w.rule.look();
    expect(w.looks.at(-1)?.[0]?.key).toBe(`not-shown:A12:${String(at(15))}`);
  });

  test('its item was answered with words: the word is to write that item again', async () => {
    const w = world([{ ...QUESTION, stands: 'rests' }]);
    await w.rule.look();
    const [word] = w.looks[0] ?? [];
    expect(word?.line).toContain('it sleeps until you write it again');
    expect(word?.line).not.toContain('no open item of yours');
    expect(await word?.leadLine('Nova')).toContain('Ask Nova to write it again');
  });

  test('handed on to another ferret: the time counts anew, and the road waits for it', async () => {
    const w = world([QUESTION]);
    w.held.now = at(12);
    w.held.moved = true;
    await w.rule.look();
    expect(w.looks).toEqual([]);
    w.held.moved = false;
    w.held.now = at(12.5);
    await w.rule.look();
    expect(w.looks).toEqual([]);
    w.held.now = at(13);
    await w.rule.look();
    expect(w.looks).toHaveLength(1);
  });

  test('a ferret nobody can read: the road begins after ten minutes and says nothing of a stop', async () => {
    const w = world([QUESTION]);
    w.held.lead = undefined;
    w.held.now = at(9);
    await w.rule.look();
    expect(w.looks).toEqual([]);
    w.held.now = at(10);
    await w.rule.look();
    expect(w.looks).toHaveLength(1);
  });

  test('many questions at one look are ONE look of the road', async () => {
    const w = world([QUESTION, { ...QUESTION, id: 'A13', of: 'design' }]);
    await w.rule.look();
    expect(w.looks).toHaveLength(1);
    expect(w.looks[0]?.map(word => word.key)).toEqual([
      `not-shown:A12:${String(ASKED)}`,
      `not-shown:A13:${String(ASKED)}`,
    ]);
  });

  test('a yes that is its lead’s to give: one word that is only to be read, the same whatever its item does; the task says it only when no ferret can hear it', async () => {
    const w = world([QUESTION]);
    w.held.whose = { yes: 'lead' };
    await w.rule.look();
    const [word] = w.looks[0] ?? [];
    expect(word).toMatchObject({
      key: 'not-shown:whose-yes:A12',
      since: '2026-11-06T09:00:00.000Z',
      ferret: 'f1',
      onlyToRead: true,
    });
    expect(word?.startsNobody).toBeUndefined();
    expect(word?.line).toContain(
      '(version 2) has no yes yet. You decide who says yes: say yes yourself (fy task approve F3)',
    );
    expect(await word?.leadLine('Nova')).toStartWith(
      'Nova wrote it, and you lead Nova. The spec of &F3 (version 2) has no yes yet. You decide who says yes:',
    );
    expect(await word?.settled()).toBe(false);
    // The road ends on the task only when neither its lead nor one above it can hear.
    await word?.leave();
    expect(w.left).toEqual([
      expect.stringContaining(
        'F3 not-shown:whose-yes:A12: A spec waits for a yes, and no ferret runs that could say it. Approve is on this page. | ',
      ),
    ]);
    w.held.questions = [{ ...QUESTION, stands: 'seen' }];
    await w.rule.look();
    expect(w.looks).toHaveLength(1);
    w.held.questions = [QUESTION];
    w.held.now = at(60);
    await w.rule.look();
    expect(w.looks.at(-1)?.[0]).toMatchObject({ key: 'not-shown:whose-yes:A12' });
    // One of long ago starts nobody.
    w.held.now = at(61 + 15);
    await w.rule.look();
    expect(w.looks.at(-1)?.[0]?.startsNobody).toBe(true);
    w.held.questions = [];
    expect(await word?.settled()).toBe(true);
  });

  test('the task said that no ferret runs, and its lead runs again: it hears once more that it decides, and then the line goes', async () => {
    const LINE = 'A spec waits for a yes, and no ferret runs that could say it. Approve is on this page.';
    const mark = { kind: UNREAD_KIND, on: null, since: '2026-11-06T09:20:00.000Z', note: LINE };
    const w = world([QUESTION], WORKING, { worldBlocks: [mark] } as never);
    w.held.whose = { yes: 'lead' };
    w.line.now = LINE;
    await w.rule.look();
    const [word] = w.looks[0] ?? [];
    expect(word).toMatchObject({
      key: 'not-shown:whose-yes:A12:again:2026-11-06T09:20:00.000Z',
      since: '2026-11-06T09:20:00.000Z',
      ferret: 'f1',
      onlyToRead: true,
      startsNobody: true,
    });
    expect(word?.what).toEndWith('; it runs again');
    expect(word?.line).toContain('You decide who says yes');
    // Not heard yet: the line stays.
    expect(w.ended).toEqual([]);
    w.held.end = 'settled';
    // Heard, and another line stands there by now: that one stays.
    w.line.now = 'something else';
    await w.rule.look();
    expect(w.ended).toEqual([]);
    w.line.now = LINE;
    await w.rule.look();
    expect(w.ended).toEqual(['F3: its lead runs again and decides who says yes']);
    // Its lead does not run, or nobody can tell: the line is still true, and the first word is what counts.
    for (const lead of [stopped(0), OVER, undefined]) {
      w.held.lead = lead;
      await w.rule.look();
      expect(w.looks.at(-1)?.[0]?.key).toBe('not-shown:whose-yes:A12');
    }
    expect(w.ended).toHaveLength(1);
    // The owner's own yes to give: another line, and the road of before.
    w.held.lead = WORKING;
    w.held.whose = { yes: 'owner' };
    await w.rule.look();
    expect(w.looks.at(-1)?.[0]?.key).toBe(`not-shown:A12:${String(ASKED)}`);
  });

  test('one that was the owner’s until now: its lead hears it, also while the item stands', async () => {
    const w = world([{ ...QUESTION, stands: 'seen' }], WORKING);
    w.held.whose = { yes: 'lead', changed: true };
    w.held.now = at(1);
    await w.rule.look();
    expect(w.looks[0]?.[0]?.line).toMatch(
      /You decide who says yes: .* It stands on your item as well: the owner can still press there\.$/u,
    );
    // It stands on an item, so the owner sees it there: nothing is left on the task.
    await w.looks[0]?.[0]?.leave();
    expect(w.left).toEqual([]);
    // Asked again until the road has said it: one that fails is not lost, and the road says it once.
    w.held.whose = { yes: 'lead' };
    await w.rule.look();
    expect(w.looks.map(each => each[0]?.key)).toEqual(['not-shown:whose-yes:A12', 'not-shown:whose-yes:A12']);
    w.held.questions = [];
    await w.rule.look();
    w.held.questions = [{ ...QUESTION, stands: 'seen' }];
    await w.rule.look();
    expect(w.looks).toHaveLength(2);
  });

  test('with the Agenda off its lead hears that it decides, at its time, and of no item', async () => {
    const w = world([QUESTION], WORKING);
    w.held.itemsOn = false;
    w.held.whose = { yes: 'lead' };
    w.held.now = at(1);
    await w.rule.look();
    expect(w.looks).toEqual([]);
    w.held.now = at(30);
    await w.rule.look();
    const [word] = w.looks[0] ?? [];
    expect(word?.forNobody).toBeUndefined();
    for (const line of [word?.line, await word?.leadLine('Nova')]) {
      expect(line).toContain('You decide who says yes');
      expect(line).not.toContain('fy agenda');
    }
  });

  test('two looks at once say one word', async () => {
    const w = world([QUESTION]);
    await Promise.all([w.rule.look(), w.rule.look()]);
    expect(w.looks).toHaveLength(2);
    expect(w.looks.every(each => each.length === 1)).toBe(true);
  });

  test('a task that is dropped, or gone, gets nothing', async () => {
    const dropped = world([QUESTION], OVER, { dropped: { reason: 'no', at: '2026-11-06T09:00:00.000Z' } });
    await dropped.rule.look();
    const gone = world([QUESTION], OVER);
    gone.held.task = undefined;
    await gone.rule.look();
    expect([...dropped.looks, ...gone.looks]).toEqual([]);
  });

  test('one that fails is said in the log and holds back no other; Asks that is away is said once', async () => {
    const w = world([QUESTION, { ...QUESTION, id: 'A13' }], OVER);
    const { ledBy } = w.ports.questions;
    Object.assign(w.ports.questions, {
      ledBy: async (...given: Parameters<typeof ledBy>) => {
        if (given[0].id === 'A12') throw new Error('asks is away');
        return await ledBy(...given);
      },
    });
    await w.rule.look();
    expect(w.looks[0]?.map(word => word.key)).toEqual([`not-shown:A13:${String(ASKED)}`]);
    Object.assign(w.ports.questions, { open: async () => await Promise.reject(new Error('asks is away')) });
    await w.rule.look();
    expect(w.warned).toEqual([
      'whether the owner sees the question about &F3 was not looked at: Error: asks is away',
      'whether the owner sees the question about any task was not looked at: Error: asks is away',
    ]);
  });

  test('the road is the only way out: no word is raised for the owner beside it', async () => {
    const w = world([QUESTION]);
    expect(Object.keys(w.ports.questions).sort()).toEqual(['ledBy', 'open']);
  });

  test('a mark of the task stays only while nobody shows the question: shown, answered or gone takes it off', async () => {
    const w = world([QUESTION]);
    await w.rule.look();
    expect(w.over.at(-1)).toEqual({
      still: ['F3'],
      marks: expect.arrayContaining([
        expect.stringContaining('A spec waits'),
        expect.stringContaining('no ferret runs that could say it'),
      ]),
    });
    w.held.questions = [{ ...QUESTION, stands: 'seen' }];
    await w.rule.look();
    expect(w.over.at(-1)?.still).toEqual([]);
    w.held.questions = [QUESTION];
    await w.rule.look();
    expect(w.over.at(-1)?.still).toEqual(['F3']);
    // His yes: the question is no longer open at all.
    w.held.questions = [];
    await w.rule.look();
    expect(w.over.at(-1)?.still).toEqual([]);
  });

  test('a mark that says something else is none of its business', async () => {
    const w = world([QUESTION]);
    await w.rule.look();
    expect(w.over.at(-1)?.marks).not.toContain('something else');
  });

  test('a plan out of sight for more than an hour starts nobody: whoever runs hears it; a new one starts as before', async () => {
    const w = world([QUESTION, { ...QUESTION, id: 'A13', askedAt: at(70) }]);
    w.held.now = at(75);
    await w.rule.look();
    const [old, fresh] = w.looks[0] ?? [];
    expect(old).toMatchObject({ key: `not-shown:A12:${String(ASKED)}`, startsNobody: true });
    expect(fresh?.startsNobody).toBeUndefined();
    expect(fresh?.forNobody).toBeUndefined();
  });

  test('many ended ferrets, each with an old plan: not one is started for it', async () => {
    const asked = Array.from({ length: 20 }, (_, index) => ({ ...QUESTION, id: `A${String(100 + index)}` }));
    const w = world(asked, OVER);
    w.held.now = at(60 * 24 * 14);
    await w.rule.look();
    expect(w.looks[0]).toHaveLength(20);
    expect(w.looks[0]?.every(word => word.startsNobody === true)).toBe(true);
  });

  test('the Agenda is off: nobody can show it on an item, so it goes to the task at once and no ferret is told', async () => {
    const w = world([QUESTION]);
    w.held.itemsOn = false;
    w.held.now = at(0.5);
    await w.rule.look();
    expect(w.looks[0]?.[0]).toMatchObject({ forNobody: true });
  });
});

describe('the line on the task when the question is answered', () => {
  const HIS = 'A spec waits for your yes. Approve is on this page.';
  const LEADS = 'A spec waits for a yes, and no ferret runs that could say it. Approve is on this page.';
  test.each([HIS, LEADS])('ends with the answer: %s', async now => {
    const w = world([]);
    w.line.now = now;
    await w.rule.answered('F3' as TaskId, 'spec');
    expect(w.ended).toEqual(['F3: it was answered']);
  });

  test('any other line stays, one about the design while the plan is answered too, and none is no fault', async () => {
    const w = world([]);
    for (const now of [undefined, 'Nova finished it.', HIS.replace('spec', 'design')]) {
      Object.assign(w.line, { now });
      await w.rule.answered('F3' as TaskId, 'spec');
    }
    expect([w.ended, w.warned]).toEqual([[], []]);
  });

  test('an end that fails is said, and does not fail the yes: the next look takes the line off', async () => {
    const w = world([]);
    Object.assign(w.line, { now: HIS, fails: true });
    await w.rule.answered('F3' as TaskId, 'spec');
    expect(w.warned).toEqual([expect.stringContaining('the board is busy')]);
    await w.rule.look();
    expect(w.over.at(-1)).toMatchObject({ still: [], marks: expect.arrayContaining([HIS]) });
  });
});
