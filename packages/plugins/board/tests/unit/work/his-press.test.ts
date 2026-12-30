import { describe, expect, test } from 'bun:test';
import { namedOnNote, putOnNote, type Task, workSpecOf } from '../../../contract/index.ts';
import {
  agreesToBuild,
  besideWarning,
  decidedOnTheWay,
  type HisPress,
  hisPressFor,
  missingFrom,
  pressNote,
  pressReason,
  type SaidBeside,
  saysBuild,
  takesHisPress,
} from '../../../daemon/lib/work/his-press.ts';
import { withHistory } from '../../support/board.ts';
import { workTask } from '../../support/work.ts';
import { clarity, triage } from './fixtures.ts';

const at = (minute: number): string => `2026-12-25T02:${String(minute).padStart(2, '0')}:00.000Z`;
const plan = (goal = 'An option for underscores.', done = '- G1: a flag picks them', rest = '') =>
  workSpecOf({
    version: 1,
    markdown: `# Spec\n\n## Goal\n\n${goal}\n\n## Done when\n\n${done}\n\n## Where\n\n${rest}\n`,
  });
/** The task of the first of the ten wishes: made at :16, on no topic, held by its lead. */
const task = (over: Partial<Task> = {}, work: Partial<Task['work']> = {}): Task =>
  workTask({ stage: 'spec', triage: triage(), spec: plan(), ...work }, {
    id: 'F1',
    owner: 'f1',
    createdAt: at(16),
    history: [],
    ...over,
  } as never);
const other = (over: Partial<Task> = {}, work: Partial<Task['work']> = {}): Task =>
  task({ id: 'F2' as never, ...over }, work);
const press = (over: Partial<HisPress> = {}): HisPress => ({
  item: 'A2',
  topic: 'A1',
  names: [],
  raisedAt: at(17),
  words: 'Build it',
  at: at(18),
  shown: 'An option for underscores, dash stays the default. Also a flag on the command. Tests and docs updated.',
  option: 'An option for underscores, dash stays the default.',
  unchanged: false,
  ...over,
});
const found = (presses: readonly HisPress[], cards: readonly Task[] = [], its = task()) =>
  hisPressFor(its, presses, [its, ...cards], 'f1')?.item;

describe('which words say "build it"', () => {
  test.each([
    'Build it',
    'build it.',
    'Yes, build it',
    'Please build it',
    'Build this',
    'Yes build it',
    'Build that',
    'Build it!',
  ])('%s', label => {
    expect(saysBuild(label)).toBe(true);
    expect(agreesToBuild(label)).toBe(true);
  });

  test.each([
    'Go ahead',
    'Do it',
    'Yes',
    'No',
    'Got it',
    'Build it later',
    'Do not build it',
    "Don't build it",
    'Build it?? no',
    'Build',
    'Approve',
  ])('not the label %s', label => expect(saysBuild(label)).toBe(false));

  test('typed on an item that offers it, "go ahead" says the same; a bare yes, or a word more, does not', () => {
    for (const words of ['go ahead', 'Yes, do it']) expect(agreesToBuild(words)).toBe(true);
    for (const words of ['yes', 'go ahead, but with dots', 'do not build it', 'no', ''])
      expect(agreesToBuild(words)).toBe(false);
  });
});

describe('which plan may take his press', () => {
  const wish = [{ code: 'owner-idea' }];
  test('the first plan of a small, safe task that is asked about only because the wish was his', () => {
    expect(takesHisPress(task(), 1, wish, press())).toBe(true);
    expect(takesHisPress(task(), 1, [{ code: 'topic-asks' }], press())).toBe(true);
    // A tiny, clear task with "loop: yes" that has one "(new)" line: the only rule left is the one that goes straight on, so he is told, not asked.
    expect(takesHisPress(task(), 1, [{ code: 'tiny-with-loop' }], press())).toBe(true);
    expect(takesHisPress(task({}, { triage: triage({ size: 'tiny' }) }), 1, wish, press())).toBe(true);
  });

  test('a new version, a new decision and a step with no way back ask him', () => {
    expect(takesHisPress(task(), 2, wish, press())).toBe(false);
    for (const code of ['new-decision', 'crossed-bound', 'step-without-undo', 'hard-to-undo-risk', 'mix-idea'])
      expect(takesHisPress(task(), 1, [...wish, { code }], press())).toBe(false);
    expect(takesHisPress(task(), 1, [], press())).toBe(false);
  });

  test.each([
    ['medium', triage({ size: 'medium' })],
    ['a risk', triage({ risk: { level: 'medium', tags: [] } })],
    ['a tag on a low risk', triage({ risk: { level: 'low', tags: ['security'] } })],
    ['an emergency', triage({ emergency: true })],
    ['an open question that blocks', triage({ clarity: clarity({ noBlockingUnknowns: false }) })],
    ['no clear goal', triage({ clarity: clarity({}, true) })],
    ['no triage', undefined],
  ])('not with %s', (_what, record) => {
    expect(takesHisPress(task({}, { triage: record }), 1, wish, press())).toBe(false);
  });

  test.each([
    ['sign-in, in its goal', plan('Keep people signed in longer.')],
    ['money, in its goal', plan('Raise the price from 5 to 7.')],
    ['stored data, in what is done', plan(undefined, '- G1: the database keeps the old rows')],
    ['going live, in what is done', plan(undefined, '- G1: it is published to production')],
    ['money, beside a test', plan(undefined, '- G1: the price is 7: `bun test tests/price.test.ts` passes')],
    ['a deploy, beside a test', plan(undefined, '- G2: the deploy waits for a yes, see tests/ship.test.ts')],
    ['money, in dollars', plan('Charge 7 dollars instead of 5.')],
    ['what is stored, deleted', plan('Delete old notes after 30 days.')],
    ['going live, in other words', plan('Put the page online.')],
    ['a file of the sign-in', plan(undefined, undefined, 'The change is in src/auth/limits.ts.')],
    ['a file of the deploy', plan(undefined, undefined, 'I change the Dockerfile, .github/workflows/ship.yaml too.')],
    ['a price, under Where alone', plan(undefined, undefined, 'It is 5 dollars a month.')],
    ['no plan to read', undefined],
  ])('not when it speaks of %s, whatever risk its ferret wrote down', (_what, spec) => {
    expect(takesHisPress(task({}, { spec }), 1, wish, press())).toBe(false);
  });

  test('not when what he pressed speaks of it, and a test or a page of prose is none of it', () => {
    const option = 'The session lasts a week. Nothing else changes.';
    expect(takesHisPress(task(), 1, wish, press({ option }))).toBe(false);
    const harmless = plan(undefined, undefined, 'src/slug.ts, tests/login.test.ts and docs/login.md');
    expect(takesHisPress(task({}, { spec: harmless }), 1, wish, press())).toBe(true);
  });

  test('the cost of a look-up or a token, away from the goal, is no money', () => {
    const spec = plan(undefined, undefined, 'The cost of a lookup is one read, and every token is read once.');
    expect(takesHisPress(task({}, { spec }), 1, wish, press())).toBe(true);
  });

  test('one very long word in a plan is read to its end', () => {
    const spec = plan(undefined, undefined, 'a'.repeat(200_000));
    expect(takesHisPress(task({}, { spec }), 1, wish, press())).toBe(true);
  });

  test('not a part of another task, and not a find-out', () => {
    expect(takesHisPress(task({ parent: { id: 'F9' } as never }), 1, wish, press())).toBe(false);
    expect(takesHisPress(task({}, { kind: 'find-out' }), 1, wish, press())).toBe(false);
  });
});

/** The plan a ferret wrote for the first of the ten wishes, after one "Build it": he was asked a second time because of its one "(new)". */
const FIRST_WISH = [
  '# Make spec',
  '',
  '## Goal',
  '',
  '"When a title becomes a web address I would sometimes like underscores between the words instead of dashes. Can slugify let me choose that?" The owner chose "Build it" on ^A2.',
  '',
  '## Done when',
  '',
  "- G1: `slugify(title, { separator: '_' })` joins words with underscores; the default stays a dash.",
  '- G2: `bun bin/pebble.js slug --separator=_ "<title>"` prints the underscore form.',
  '- G3: Any other separator throws `RangeError`.',
  '- G4: `docs/functions.md` shows the option and the flag with one example each.',
  '',
  '## Approach',
  '',
  'Already built in the working tree, not committed: an optional `{ separator }` on `src/slugify.js`, a `--separator=_|-` flag in `bin/pebble.js`, three tests, doc lines. Still missing: a review, then a commit.',
  '',
  '## Decisions',
  '',
  '- Underscore is chosen per call; dash stays the default. (owner)',
  '- The option sits on `slugify` and the `slug` command. (owner)',
  '- Only `-` and `_` are allowed. (new)',
  '',
  '## Not doing',
  '',
  '- Other separators, or a global setting.',
  '',
  '## Risk',
  '',
  'Low. The default output is unchanged. Only `slugify` and the `slug` command are touched.',
  '',
  '## Repos',
  '',
  'pebble-garden-01',
  '',
  '## Built check',
  '',
  '- run: bun test (proves G1, G2, G3)',
  '- run: grep -n separator docs/functions.md (proves G4)',
  '',
  '## Proven check',
  '',
  'none',
  '',
  '## Rollback',
  '',
  '`git revert` the commit.',
].join('\n');
const FIRST_OPTION =
  "slugify(title, { separator: '_' }) gives watering_the_tomatoes. Default stays a dash. CLI gets --separator. Tests and docs updated.";

describe('a small detail settled on the way is told, not asked', () => {
  const wish = [{ code: 'owner-idea' }];
  const deciding = (rows: string) =>
    task(
      {},
      {
        spec: workSpecOf({
          version: 1,
          markdown: `# Make spec\n\n## Goal\n\nUnderscores between the words.\n\n## Done when\n\n- G1: a flag picks them\n\n## Decisions\n\n${rows}\n\n## Built check\n\n- run: bun test (proves G1)\n`,
        }),
      },
    );
  const taken = (rows: string) => takesHisPress(deciding(rows), 1, wish, press());

  test('the plan of the first of the ten wishes: he pressed once, and reads what was decided', () => {
    const first = task({}, { spec: workSpecOf({ version: 1, markdown: FIRST_WISH }) });
    expect(takesHisPress(first, 1, wish, press({ option: FIRST_OPTION }))).toBe(true);
    const told = decidedOnTheWay(first);
    expect(told).toEqual(['Only - and _ are allowed']);
    expect(pressNote(press(), told)).toBe(
      'the owner\'s yes to this plan: "Build it" on ^A2, so he is not asked a second time. Decided on the way: Only - and _ are allowed. What he pressed: An option for underscores, dash stays the default.',
    );
    expect(pressReason({ id: 'F1' as never }, press(), told).text).toContain(
      '`where: "Being built. Decided on the way: Only - and _ are allowed."`',
    );
  });

  test('every one is told: one with no mark, one with a second line, a line of prose', () => {
    const rows =
      '- Dots are refused [new].\n- Spaces count once\n- The flag is long\n  - no short form (new)\n\nCapitals stay: new';
    expect(taken(rows)).toBe(true);
    expect(decidedOnTheWay(deciding(rows))).toEqual([
      'Dots are refused',
      'Spaces count once',
      'The flag is long no short form',
      'Capitals stay',
    ]);
    expect(pressNote(press(), ['a', 'b'])).toContain('Decided on the way: a; b. What he pressed');
    expect(decidedOnTheWay(deciding('- as it was (rule)'))).toEqual([]);
    expect(decidedOnTheWay(task({}, { spec: undefined }))).toEqual([]);
  });

  test.each([
    ['a price', '- The small plan has a price of 7 (new)'],
    ['a price, with no mark', '- The small plan has a price of 7'],
    ['a sum', '- It is $5 a month (new)'],
    ['a price, marked as the owner’s', '- The price stays shown (owner)'],
    ['deleting', '- Old notes are deleted after a week (new)'],
    ['the sign-in', '- Only people who sign in see it (new)'],
    ['stored data', '- The last choice is saved in the browser (new)'],
    ['writing over', '- An older file is overwritten (new)'],
    ['no way back', '- The change cannot be undone (new)'],
    ['going live', '- It goes live at once (new)'],
    ['the code of others', '- Use the package dayjs (new)'],
    ['sending out', '- A copy goes to them by e-mail (new)'],
    ['nothing at all', '- (new)'],
  ])('it still asks when it speaks of %s', (_what, rows) => expect(taken(rows)).toBe(false));

  // The words a reader tried (dominik): each of these is a decision for him.
  test.each([
    'The price goes from 9 to 12 a month',
    'Add a subscription',
    'Push it to main and deploy',
    'Make the page public',
    'The domain points to the new site',
    'Old entries are removed after 30 days',
    'Drop the old table',
    'Purge old rows',
    'Truncate the log',
    'Clear the list at midnight',
    'Reset the counters for all users',
    'Give admins access to all rows',
    'Send a message to every customer',
    'Fetch the data from an outside service',
    'Track visitors with Google Analytics',
    'Merge the branch into main',
  ])('it asks: %s', words => expect(taken(`- ${words} (new)`)).toBe(false));

  test.each([
    'Only - and _ are allowed',
    'The button is blue',
    'Names are cut at 40 characters',
    'Numbers are rounded to two places',
    'The list is sorted by name',
    'Use a plain function, no new dependency',
    'Empty input shows a hint',
    'Remove the spaces at the end',
  ])('it tells: %s', words => expect(taken(`- ${words} (new)`)).toBe(true));

  test('"no new dependency" takes nothing in, and the folder of a file is no package', () => {
    expect(taken('- No new dependency, and without any extra packages (new)')).toBe(true);
    expect(taken('- It lives in packages/slug/slugify.ts (new)')).toBe(true);
    expect(taken('- No new dependency, but install jq first (new)')).toBe(false);
  });

  test('everything else about the press stays: medium, a second version, another reason', () => {
    const plain = deciding('- Dots are refused (new)');
    const medium = { ...plain, work: { ...plain.work, triage: triage({ size: 'medium' }) } } as Task;
    expect(takesHisPress(medium, 1, wish, press())).toBe(false);
    expect(takesHisPress(plain, 2, wish, press())).toBe(false);
    expect(takesHisPress(plain, 1, [{ code: 'mix-idea' }], press())).toBe(false);
  });

  test('a very long decision neither holds the daemon nor refuses the write, and the press is still found as used', () => {
    const long = `- ${'.'.repeat(200_000)}x ${'word '.repeat(2_000)}(new)`;
    const note = pressNote(press(), decidedOnTheWay(deciding(long)));
    expect(note.length).toBeLessThanOrEqual(2048);
    expect(note).toStartWith('the owner\'s yes to this plan: "Build it" on ^A2, so he is not asked a second time.');
  });
});

describe('which press it is', () => {
  test('the first wish: an item that names no task, on a topic nobody else uses, for the only task of the ferret', () => {
    expect(found([press()])).toBe('A2');
  });

  test('another task it could be about rules it out: one still going, one that ended after the item was raised, one made since', () => {
    expect(found([press()], [other()])).toBeUndefined();
    const ended = (minute: number) =>
      other({ dropped: { at: at(minute) } as never, history: [{ seq: 1, at: at(minute), type: 'dropped' }] as never });
    expect(found([press()], [ended(18)])).toBeUndefined();
    expect(found([press()], [other({ createdAt: at(19) })])).toBeUndefined();
    // Over before the item was raised, another ferret's, or no work to build: it cannot be meant.
    expect(found([press()], [ended(16)])).toBe('A2');
    expect(found([press()], [other({ owner: 'f7', assignee: 'f7' })])).toBe('A2');
    expect(found([press()], [other({}, { kind: 'find-out' })])).toBe('A2');
    // A helper holds it, and the ferret still leads it.
    expect(found([press()], [other({ assignee: 'h1' })])).toBeUndefined();
  });

  test('the topic: the task’s own, or one no other task lies on; the standing approvals topic is nobody’s own', () => {
    const on = (id: string, ferret = 'lead') => task({}, { topic: { ferret, id } });
    expect(found([press()], [], on('A1'))).toBe('A2');
    expect(found([press()], [], on('A8'))).toBeUndefined();
    expect(found([press()], [], on('A8', 'board'))).toBe('A2');
    const theirs = other({ owner: 'f7', assignee: 'f7' }, { topic: { ferret: 'lead', id: 'A1' } });
    expect(found([press()], [theirs])).toBeUndefined();
  });

  test('a press on a topic the task was put on later was about something else; from then on it counts', () => {
    const put = (minute: number, kind = 'daemon') =>
      withHistory(task({}, { topic: { ferret: 'lead', id: 'A1' } }), [
        { seq: 1, at: at(minute), type: 'note', text: putOnNote('#T1'), actor: { kind } },
      ] as never);
    expect(found([press()], [], put(19))).toBeUndefined();
    expect(found([press({ names: ['F1'], unchanged: true })], [], put(19))).toBe('A2');
    expect(found([press()], [], put(18))).toBe('A2');
    // Only the Board's own line says it.
    expect(found([press()], [], put(19, 'ferret'))).toBe('A2');
  });

  test('on a topic he named, which another ferret raised, only an item that names the task is a yes', () => {
    const put = withHistory(task({}, { topic: { ferret: 'f7', id: 'A1' } }), [
      { seq: 1, at: at(18), type: 'note', text: namedOnNote('#T1'), actor: { kind: 'daemon' } },
    ] as never);
    expect(found([press()], [], put)).toBeUndefined();
    expect(found([press({ names: ['F1'], unchanged: true })], [], put)).toBe('A2');
  });

  test('an item that names this task counts beside another task, but only while it stands as he answered it', () => {
    const named = press({ names: ['F1'], unchanged: true });
    expect(found([named], [other()])).toBe('A2');
    expect(found([{ ...named, unchanged: false }], [other()])).toBeUndefined();
    expect(found([press({ names: ['F2'], unchanged: true })])).toBeUndefined();
    expect(found([press({ names: ['F1', 'F2'], unchanged: true })])).toBeUndefined();
  });

  test('two presses that could be meant, an item from before the task, and none at all: he is asked', () => {
    expect(found([press(), press({ item: 'A3' })])).toBeUndefined();
    expect(found([press({ raisedAt: at(15) })])).toBeUndefined();
    expect(found([])).toBeUndefined();
  });

  test('an item that showed him nothing is no yes to anything', () => {
    for (const shown of ['', 'Shall I?', 'I add the option for underscores.', 'Yes. No. Done.'])
      expect(found([press({ shown, option: shown })])).toBeUndefined();
    // The words around it say much, and what he pressed says nothing.
    expect(found([press({ option: '' })])).toBeUndefined();
  });

  test('one item serves one plan: the line it left on another task rules it out, whoever holds that task now', () => {
    const line = [{ seq: 1, at: at(16), type: 'note', text: pressNote(press()), actor: { kind: 'owner' } }] as never;
    const used = other({ owner: 'f7', assignee: 'f7', history: line });
    expect(found([press({ names: ['F1'], unchanged: true })], [used])).toBeUndefined();
    expect(found([press({ item: 'A22' })], [used])).toBe('A22');
  });
});

describe('what he wrote beside the press', () => {
  const wish = [{ code: 'owner-idea' }];

  test.each(['with dots too', 'Please also a test', '👍'])('is part of a small plan: %s', beside => {
    expect(takesHisPress(task(), 1, wish, press({ beside }))).toBe(true);
  });

  test.each([
    'and delete the old accounts',
    'drop the old table',
    'and clear the list',
    'put it online',
    'and put it live',
    'put the shop live tonight',
    'for 5 dollars a month',
    'the login too',
    'with dots\nand wipe the notes',
  ])('makes it a plan he is asked about: %s', beside => {
    expect(takesHisPress(task(), 1, wish, press({ beside }))).toBe(false);
  });

  test('has to stand in the plan, whole; marks, case and lines around it do not matter', () => {
    const his = press({ beside: 'With dots too,\nand a test!' });
    expect(missingFrom('## Decisions\n- **with dots** too, and a test (owner)\n', his)).toBeUndefined();
    expect(missingFrom('- with dots too and a tester (owner)', his)).toContain(
      'on ^A2 and wrote beside it: "With dots too, and a test!"',
    );
    expect(missingFrom('- with dots', his)).toContain('ask him on ^A2 and do not guess');
    const long = missingFrom('', press({ beside: 'dots '.repeat(600) }));
    expect(long).toContain('…" (all of it: `fy agenda show A2`). That is part of the order');
    for (const none of [press(), press({ beside: '👍' })]) expect(missingFrom('', none)).toBeUndefined();
  });

  test('is said in the history and to the ferret, after whose yes it is; very long words are cut with a mark there', () => {
    expect(pressNote(press({ beside: 'with dots,\n  and a test' }), ['a'])).toBe(
      'the owner\'s yes to this plan: "Build it" on ^A2, so he is not asked a second time. He wrote beside it: "with dots, and a test". Decided on the way: a. What he pressed: An option for underscores, dash stays the default.',
    );
    expect(pressReason({ id: 'F1' as never }, press({ beside: 'with dots' })).text).toContain(
      'the owner said "Build it" on ^A2 and wrote beside it: "with dots" (part of the order). Show him the plan there',
    );
    const long = pressNote(press({ beside: 'dots '.repeat(600) }), ['the date is short']);
    expect(long).toContain('…". Decided on the way: the date is short');
  });
});

describe('which words beside a press warn: in doubt they count', () => {
  const said = (over: Partial<SaidBeside> = {}): SaidBeside => ({
    ...{ item: 'A2', ferret: 'f1', names: [], at: at(18), beside: 'and delete the old accounts' },
    ...over,
  });
  const warned = (each: readonly SaidBeside[], cards: readonly Task[] = [], since?: string) =>
    besideWarning(task(), each, [task(), ...cards], since);
  const took = (id: string) =>
    other({
      id: id as never,
      history: [{ seq: 1, at: at(19), type: 'note', text: pressNote(press()), actor: { kind: 'owner' } }] as never,
    });

  test('the case that was seen: the item names no task, and another task of the ferret is open. It is no yes, and the words still warn', () => {
    expect(found([press({ beside: 'and delete the old accounts' })], [other()])).toBeUndefined();
    expect(warned([said()], [other()])).toBe('and delete the old accounts');
  });

  test('two presses: the words of both, each a sentence of its own', () => {
    expect(warned([said({ beside: 'in blue, please' }), said({ item: 'A3' })])).toBe(
      'in blue, please\n- and delete the old accounts',
    );
  });

  test('pressed before the task was made: they count, until that ferret made another task in between', () => {
    const early = said({ at: at(10) });
    expect(warned([early])).toBeDefined();
    expect(warned([early], [other({ createdAt: at(12) })])).toBeUndefined();
    expect(warned([early], [other({ createdAt: at(12), owner: 'x', assignee: 'f1' })])).toBeUndefined();
    for (const makes of [{ createdAt: at(9) }, { createdAt: at(20) }, { createdAt: at(12), owner: 'x', assignee: 'x' }])
      expect(warned([early], [other(makes)])).toBeDefined();
  });

  test('clearly about another task: its item names that one, or it was the yes to its plan', () => {
    expect(warned([said({ names: ['F2'] })])).toBeUndefined();
    expect(warned([said({ names: ['F2', 'F1'] })])).toBeDefined();
    expect(warned([said()], [took('F2')])).toBeUndefined();
    expect(warned([said({ item: 'A20' })], [took('F2')])).toBeDefined();
  });

  test('from an instant on: what he pressed before it was judged already', () => {
    expect(warned([said()], [], at(19))).toBeUndefined();
    expect(warned([said()], [], at(18))).toBeDefined();
    expect(warned([])).toBeUndefined();
  });
});

test('the history says whose yes it was and where, and the ferret reads how to show him the plan', () => {
  expect(pressNote(press())).toBe(
    'the owner\'s yes to this plan: "Build it" on ^A2, so he is not asked a second time. What he pressed: An option for underscores, dash stays the default.',
  );
  const reason = pressReason({ id: 'F1' as never }, press());
  expect(reason.code).toBe('his-press');
  expect(reason.text).toContain('`fy agenda show A2 --yaml > /tmp/item-A2.yaml`');
  expect(reason.text).toContain('from-work: spec, task: F1');
  expect(reason.text).toContain('`fy agenda put A2 --file /tmp/item-A2.yaml`');
});

describe('a join moves an item onto another topic: a yes about the other topic’s work is no yes to this plan', () => {
  const lying = task({}, { topic: { ferret: 'f1', id: 'A1' } as never });
  const at1 = (over: Partial<HisPress> = {}) => press({ names: [], ...over });

  test('an item that names no task counts by its topic only while nothing is joined into that topic', () => {
    expect(found([at1()], [], lying)).toBeDefined();
    expect(found([at1({ joinedInto: true })], [], lying)).toBeUndefined();
    // After the Undo the topic stands alone again and the press counts as before.
    expect(found([at1({ joinedInto: undefined })], [], lying)).toBeDefined();
  });

  test('an item that names the task goes on counting, whatever is joined', () => {
    expect(found([at1({ names: ['F1'], unchanged: true, joinedInto: true })], [], lying)).toBe('A2');
  });
});
