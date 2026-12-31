import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'bun:test';
import { itemWordFaults } from '@ferretry/core-asks/contract/v2/testing';
import type { Task } from '../../../contract/index.ts';
import type { DesignItem, DesignTold } from '../../../daemon/lib/work/design-ports.ts';
import { designItemWords } from '../../../daemon/lib/work/design-item.ts';
import {
  designEntry,
  designHolds,
  designRefusal,
  designStanding,
  parseDesignEntry,
  shownVersion,
  specOnOlder,
} from '../../../daemon/lib/work/design-rules.ts';
import { designLine } from '../../../daemon/design-wiring.ts';
import { boardTask, NOW } from '../../support/board.ts';
import { triage } from './fixtures.ts';

const task: Task = boardTask({
  id: 'C12' as Task['id'],
  title: 'Water the garden',
  work: { kind: 'make', stage: 'discovery' },
});
const page = (id: string, group?: string) => ({
  id,
  title: `The ${id}`,
  sha: 'a'.repeat(64),
  bytes: 1,
  ...(group === undefined ? {} : { group }),
});
const item = (over: Partial<DesignItem['body']> = {}, more: Partial<DesignItem> = {}): DesignItem => ({
  task,
  topic: undefined,
  version: 3,
  body: {
    content: { pages: [page('start'), page('rain', 'Water')], pictures: [] },
    reasons: [],
    decisions: [],
    ...over,
  },
  ...more,
});

describe('the item about a design', () => {
  test('a name too long for the first line is left out of it, never cut', () => {
    const long = { ...task, title: 'a long name '.repeat(20) } as Task;
    expect(designItemWords(item({}, { task: long })).premise).toBe(
      'The design for a task waits for your yes: 2 pages.',
    );
  });

  test('says the version, how many pages, and lists them with their links', () => {
    const words = designItemWords(item());
    expect(words.premise).toBe('The design for the task “Water the garden” waits for your yes: 2 pages.');
    expect(words.tabs).toHaveLength(1);
    // Not `design`, `plan` or `spec`: the Agenda would take the list for the text the yes is for.
    expect(words.tabs[0]).toMatchObject({ id: 'pages', title: 'Its pages' });
    expect(words.tabs[0]?.body).toContain('Version 3, 2 pages. Your yes is for this version.');
    expect(words.tabs[0]?.body).toContain('**Water**\n\n- &C12/rain The rain');
    expect(words.tabs[0]?.body).toContain(
      'This is only the list. Read its pages in the tab Design before you say yes.',
    );
    expect(words.context).toContain('Read its pages in the tab Design before you say yes.');
  });
  test('names the decisions nobody made yet, each with its page', () => {
    const decisions = Array.from({ length: 7 }, (_, at) => ({ page: 'rain', words: `tank ${String(at)}` }));
    const words = designItemWords(item({ decisions })).whereWeAre;
    expect(words).toContain('makes 7 decisions you have not made yet');
    expect(words).toContain('- tank 0 (on the page “The rain”)');
    expect(words).toContain('and 2 more on its pages');
    expect(designItemWords(item({ decisions: decisions.slice(0, 1) })).whereWeAre).toContain(
      'makes a decision you have not',
    );
  });
  test('what to weigh before the yes is ONE paragraph that begins as a spec’s does, the decisions under it; with nothing to weigh there is none', () => {
    const reason = (code: string) => ({ code, text: 'why' });
    const reasons = ['owner-idea', 'hard-to-undo-risk', 'design-unsettled'].map(
      reason,
    ) as DesignItem['body']['reasons'];
    const weigh =
      '**Before you say yes:** The work changes stored data, or is hard to undo. You were asked about an earlier version and did not say yes to it.';
    expect(designItemWords(item({ reasons })).whereWeAre.split('\n\n').at(-1)).toBe(weigh);
    const decisions = [{ page: 'rain', words: 'a second tank' }];
    expect(designItemWords(item({ reasons, decisions })).whereWeAre.split('\n\n').slice(-2)).toEqual([
      `${weigh} The design makes a decision you have not made yet, in its own words:`,
      '- a second tank (on the page “The rain”)',
    ]);
    const plain = designItemWords(
      item({ reasons: [reason('owner-idea')] as DesignItem['body']['reasons'] }),
    ).whereWeAre;
    expect(plain).not.toContain('Before you say yes');
    expect(plain).toEndWith('Its first page is “The start”.');
  });
  test('a later version says which one counts until then', () => {
    expect(designItemWords(item({}, { inForce: 2 })).whereWeAre).toContain(
      'Version 2 counts until you say yes to this one.',
    );
  });
  test('stays inside what a tab may hold, with a hundred long names, and ends the list between two of them', () => {
    const pages = Array.from({ length: 100 }, (_, at) => ({ ...page(`p${String(at)}`), title: '*'.repeat(120) }));
    const body = designItemWords(item({ content: { pages, pictures: [] } })).tabs[0]?.body ?? '';
    expect(body.length).toBeLessThanOrEqual(20_000);
    expect(body).toMatch(/- &C12\/p\d+ (?:\\\*){120}\n\nThe list goes on on the task’s page\.$/u);
  });
});

test('its own words hold no id, no command, no path and no file name', () => {
  const decisions = [{ page: 'rain', words: 'a second tank' }];
  const { premise, context, whereWeAre } = designItemWords(item({ decisions }, { inForce: 2 }));
  expect(itemWordFaults({ premise, context, whereWeAre })).toEqual([]);
});

describe('the line its ferret gets', () => {
  const DONE = { ...task, work: { ...task.work, stage: 'done' } } as Task;
  const told = (over: Partial<DesignTold>): string => designLine({ verb: 'approve', task, version: 3, ...over });
  test.each([
    [{}, 'now write the spec from it (fy task spec C12 --file <file>)'],
    [{ later: true }, 'Look at what the spec of &C12 says'],
    [{ late: true, note: 'blue' }, 'as well: go on with your work. They wrote something with the yes'],
    [{ holds: 'one question is open' }, 'could not go on by itself: one question is open. Settle'],
    [{ task: { ...task, work: { ...task.work, kind: 'find-out' } } as Task }, 'it is the result'],
    [{ verb: 'change', words: 'less water' }, 'less water. Find out what that needs'],
    [{ verb: 'change' }, 'wrote no words'],
    [{ verb: 'park' }, 'and put it aside (fy task stage C12 parked)'],
    [{ verb: 'park', later: true }, 'the version before it counts'],
    [{ verb: 'park', task: DONE }, '&C12 stays done, and there is nothing to do.'],
    [
      { verb: 'park', later: true, task: DONE },
      'now: the version before it counts, &C12 stays done, and there is nothing to do.',
    ],
    [
      { verb: 'change', words: 'less water', task: DONE },
      'then hand over a new version (fy task design C12 --from <folder>). &C12 is done: take it out of Done first (fy task stage C12 discovery --reason "<why>").',
    ],
  ] as const)('%p', (over, words) => {
    expect(told(over as Partial<DesignTold>)).toContain(words);
  });
  test('what the owner wrote with the yes stands whole at its end, after the rule that the yes is to what was shown', () => {
    expect(told({ note: 'Embedded.\nNot live.' })).toEndWith(
      'The yes is to version 3 as they saw it, so where their words ask for more than it holds, write a new version and ask again before you do that part.\n> Embedded.\n> Not live.',
    );
  });
});

/** The sentences as they are really sent, and what the chat makes of each: its own rows read this same file, so another wording here is seen there. */
const LINES = JSON.parse(
  readFileSync(new URL('../../../../conversation/tests/support/told-lines.json', import.meta.url), 'utf8'),
) as Record<string, { readonly message: string }>;

test('the line its ferret gets is the sentence the chat’s rows are written over', () => {
  const says = (words: string) => [{ by: 'owner', at: '2026-12-28T10:00:00.000Z', words }];
  const comments = [
    { number: 1, page: 'start', quote: 'the red door', says: says('Paint it green.\nAnd the frame.') },
    { number: 2, page: 'end', says: says('Too long.') },
  ] as never;
  const at = { task: { ...task, id: 'F1' } as Task, version: 2 };
  const done = { ...at, task: { ...at.task, work: { ...task.work, stage: 'done' } } as Task };
  const real: Record<string, DesignTold> = {
    'a yes to a design': { ...at, verb: 'approve' },
    'a yes to a design with words and comments': { ...at, verb: 'approve', note: 'In red', comments },
    'a yes to a design whose task stays': { ...at, verb: 'approve', holds: 'one question is open' },
    'a change of a design with comments': { ...at, verb: 'change', words: 'Bigger', comments },
    'a change of a design with no words': { ...at, verb: 'change' },
    'a design put aside': { ...at, verb: 'park' },
    'a design left open': { ...at, verb: 'park', later: true },
    'a change of the design of a done task': { ...done, verb: 'change', words: 'Bigger', comments },
    'a change of the design of a done task with no words': { ...done, verb: 'change' },
    'the design of a done task left open': { ...done, verb: 'park' },
    'a later design of a done task left open': { ...done, verb: 'park', later: true },
    'comments on a design': { ...at, verb: 'comments', comments },
  };
  for (const [name, told] of Object.entries(real)) expect(designLine(told)).toBe(LINES[name]?.message ?? '');
});

describe('the rules', () => {
  const row = (version: number, state: string, approver: 'owner' | 'none' | null = 'owner') =>
    ({ version, state, approver, at: '2026-12-28T10:00:00.000Z' }) as never;
  test('which version is shown', () => {
    const shown = (...rows: never[]) => {
      const standing = designStanding(rows);
      return standing === undefined ? undefined : shownVersion(standing);
    };
    expect(shown()).toBeUndefined();
    expect(shown(row(3, 'draft', null), row(2, 'waits'), row(1, 'approved'))).toBe(2);
    expect(shown(row(3, 'draft', null), row(2, 'approved'), row(1, 'older'))).toBe(2);
    expect(shown(row(2, 'draft', null), row(1, 'older'))).toBe(2);
  });
  test('without a design nothing is held, and the owner’s own words lift only what was taken back', () => {
    expect(designHolds(task, 'work', undefined, false)).toBeUndefined();
    const back = designStanding([row(1, 'withdrawn')]);
    expect(designHolds(task, 'work', back, false)).toContain('taken back');
    expect(designHolds(task, 'work', back, true)).toBeUndefined();
    expect(designHolds(task, 'spec', back, false)).toBeUndefined();
    expect(designHolds(task, 'spec', designStanding([row(1, 'waits')]), true)).toContain('waits for the owner');
    expect(designHolds(task, 'triage', designStanding([row(1, 'waits')]), false)).toBeUndefined();
    expect(designHolds(task, 'parked', designStanding([row(1, 'waits')]), false)).toBeUndefined();
    expect(designHolds(task, 'discovery', designStanding([row(1, 'waits')]), false)).toBeUndefined();
    // Nobody is asked about a dropped task, so its ferret is not told to wait for a yes.
    const dropped = { ...task, dropped: { at: NOW, by: 'ferret', reason: 'x' } as never };
    expect(designHolds(dropped, 'spec', designStanding([row(1, 'waits')]), false)).toContain('to its Discovery first');
  });
  test('a yes that is its lead’s to give holds the task with the way to give it, and not past the owner’s own words', () => {
    const waits = designStanding([row(1, 'waits', null)]);
    expect(designHolds(task, 'spec', waits, false)).toContain(
      'you decide who says it: say it yourself (fy task approve C12 --design)',
    );
    expect(designHolds(task, 'spec', waits, true)).toBeUndefined();
  });
  test('a task that is done takes no new version of its design', () => {
    const done = boardTask({ work: { kind: 'make', stage: 'done', triage: triage() } });
    const inForce = { version: 1, state: 'approved', approver: 'owner', at: NOW } as const;
    expect(designRefusal(done, designStanding([inForce]))).toContain('make a new task for a new design');
  });
  test('an entry names its task and version', () => {
    expect(parseDesignEntry(designEntry(task.id, 3))).toEqual({ id: task.id, version: 3 });
    expect(parseDesignEntry(`${designEntry(task.id, 3)}:after-A7`)).toEqual({ id: task.id, version: 3 });
    expect(parseDesignEntry('spec:C12:v3')).toBeUndefined();
  });
});

describe('a spec that stands on an older design', () => {
  const counted = (version: number, hour: string, pages: Readonly<Record<string, string>>) => ({
    version,
    since: `2026-12-28T${hour}:00:00.000Z`,
    pages: Object.entries(pages).map(([id, sha]) => ({ id, sha })),
  });
  const FIRST = counted(1, '08', { rain: 'a', tank: 'b', path: 'c' });
  const LAST = counted(3, '12', { rain: 'x', tank: 'b' });
  const says = (markdown: string, hour: string) =>
    specOnOlder('C12' as never, { markdown, writtenAt: `2026-12-28T${hour}:00:00.000Z` }, [LAST, FIRST]);
  test.each([
    ['See &C12/rain and &C12/tank.', '09', { version: 1, pages: ['rain'] }],
    ['&C12/path, &C12/rain#how-often, &C12/rain', '09', { version: 1, pages: ['path', 'rain'] }],
    // Written after the change, on pages that are the same, on another task's, before any design counted, or naming none.
    ['See &C12/rain.', '13', undefined],
    ['See &C12/tank.', '09', undefined],
    ['See &C1/rain, &C123/rain, &C12/rainy.', '09', undefined],
    ['See &C12/rain.', '07', undefined],
    ['Nothing named.', '09', undefined],
  ])('%s written at %s', (markdown, hour, answer) => {
    expect(says(markdown, hour)).toEqual(answer as never);
  });
  test('one version only: nothing is older', () => {
    expect(specOnOlder('C12' as never, { markdown: '&C12/rain', writtenAt: LAST.since }, [FIRST])).toBeUndefined();
  });
});
