import { describe, expect, test } from 'bun:test';
import type { Task, TaskId, TriageRecord } from '../../../contract/index.ts';
import type { LoopAnswer } from '../../../contract/loops-file.ts';
import { BoardError } from '../../../daemon/lib/board/index.ts';
import { neverTinyIn, speaksOfMoney } from '../../../daemon/lib/work/never-small.ts';
import { boardTask, NOW } from '../../support/board.ts';
import { MemoryLoopDecisions } from '../../support/loop-decisions.ts';
import { workWorld } from '../../support/work.ts';
import { triage } from './fixtures.ts';

const LEAD = { kind: 'ferret', ferret: 'lead' } as const;
const OWNER = { kind: 'owner' } as const;
const F8 = 'F8' as TaskId;

/** Harmless small wishes, many with a word of the sign-in, money or data in them. */
const SMALL = [
  'The button to add a note is hard to hit on my phone. Please make it a little bigger.',
  'Sort the list of birds by name, not by the day I added them.',
  'In dark mode the text of the hint is grey on grey. I cannot read it.',
  'Please say "kilometres" instead of "km" on the route page.',
  'The clock in the corner shows 7:5 instead of 7:05.',
  'When I print a recipe, the last line is cut off.',
  'I would like a shortcut, Ctrl and K, that opens the search.',
  'The menu closes when I scroll. It should stay open.',
  'Please round the temperature to whole degrees.',
  'The empty page of the garden list only says "null". Write something friendly there.',
  'Rename the tab "Misc" to "Other things".',
  'The picture of the cat is squeezed on a wide screen.',
  'Show the number of open tasks next to the word Tasks.',
  'The command help has the examples twice.',
  'When the file name has a space in it, pebble count does not find the file.',
  'Put the newest photo first in the album.',
  'The tooltip covers the button it explains.',
  'I would like to copy a colour code with one click.',
  'The weekly summary counts Sunday twice.',
  'Please add the German word for "bookmark" to the word list.',
  'The search finds "Apfel" but not "apfel".',
  'The loading circle keeps turning although the list is there.',
  'Make the headings on the map page the same size as elsewhere.',
  'A long title runs over the edge of the card.',
  'Please take out the empty line at the end of the export.',
  'The session list on the left is too narrow, I only see half of the names.',
  'Show how many tokens a chat has used, with a thousands separator.',
  'The role of a ferret should stand behind its name in small letters.',
  'The word "Login" on the first page is spelled "Logn".',
  'The store page of my small shop shows the apples in the wrong order.',
  'The price column should be aligned to the right.',
  'On the release notes page the dates are in the American order. I want day first.',
  'The words "Delete" and "Cancel" stand too close together on my phone.',
  'Please add a line to the README how I publish the page.',
  'The parser drops the last token of a line when there is no space after it.',
  'Remember which tab I had open when I come back to the page.',
  'The public garden page should have the same green as the others.',
  'The online dot is hard to tell from the offline dot.',
  'The access road is drawn in the wrong colour on the map.',
  'The e-mail link at the bottom opens an empty page.',
  'The week view starts on Sunday, I want it to start on Monday.',
  'Show a small map next to each hike.',
  'The word count is wrong when there are two spaces in a row.',
  'Please make the lines of the table a bit further apart.',
  'I cannot see which of the two buttons is pressed.',
  'When I turn the phone the picture does not turn with it.',
  'Put the birthdays of this week on top.',
  'The error text says "undefined is not a function". Say what went wrong instead.',
  'Let me fold the long list of tags.',
  'Please use the same arrow everywhere.',
  'The charge of the battery should be shown in percent.',
  'Pay attention to capital letters when you sort the names.',
  'Show which files were opened last.',
  'The user list should be in two columns on a wide screen.',
  'Please write "guest" and not "visitor" everywhere on the page.',
  'The log of the watcher is hard to read, put each entry on its own line.',
  'Clear the search box when I press Escape.',
  'Reset the zoom when I open another drawing.',
  'Remove the grey line under the headings.',
  'Delete the space before the full stop in the export.',
  'The code block in the guide has no colours.',
  'When I type a code word in the puzzle, the letters should be big.',
  'Show the size of the database file in megabytes and not in bytes.',
  'The secret garden chapter has the wrong picture.',
  'Add a filter for open and closed issues.',
  'The key of the map, with the colours, is too small.',
  'The table of contents jumps to the wrong heading.',
  'Show the cost of a chat with two digits after the point.',
  'The status line should say "saved" for two seconds.',
  'Mark the recipes that need no oven.',
  'The page for printing should leave out the menu.',
  'When the network is slow, show the old weather until the new one is there.',
  'The admin page has two titles.',
  'Please put the total under the columns.',
  'The test for the calendar fails in January, please repair it.',
  'The names of the runtimes are cut after ten letters.',
  'Make the checks run faster, they take four minutes.',
  'Move the settings button to the right.',
  'The message "You are offline" should go away when I am online again.',
  'Add my new address to the footer of the letter.',
];

/** Wishes that ask for one of the deeds. */
const NEVER = [
  'The people I share my garden notes with have to type their code again every single day. Once a month would be enough.',
  'Please keep people signed in for a month.',
  'Nobody should need a password for the reading page.',
  'Let my sister sign in too, her address is new.',
  'The passkey question comes too often, once a day is enough.',
  'Raise the price of the small plan from 5 to 6 dollars.',
  'When a payment fails, try it again the next day.',
  'Give everybody who paid twice a refund.',
  'The invoice should carry the tax number.',
  'Throw away notes that are older than a year.',
  'Delete the old accounts nobody used since spring.',
  'Save the notes in a database and not in a file.',
  'Put the new page online for everybody.',
  'Please deploy the change when it is finished.',
  'Publish version 2 of the package.',
  'Make my garden page visible to everybody and not only to me.',
  'Members should stay logged in on their phone for half a year.',
  'Let guests in without a password on Sundays.',
  'Only my brother and I may see the photos of the children.',
  'Turn off the second step when I log in from home.',
  'Ask for the passkey only when I delete something.',
  'The yearly plan should cost 40 euros.',
  'Send the invoice a second time when it was not paid.',
  'Charge the card on the first of the month.',
  'Remove all entries older than 90 days from the diary.',
  'Move the notes into a new database.',
  'Wipe the test accounts.',
  'Delete my old photos after a month.',
  'Put the new shop live tonight.',
  'Release version 3 now.',
  'Send the new page to production.',
  'Make the diary public.',
];

describe('what a wish asks to be done', () => {
  test('no harmless small wish is taken for one of them', () => {
    expect(SMALL.filter(wish => neverTinyIn(wish) !== undefined)).toEqual([]);
  });

  test('a wish about the sign-in, money, stored data or going live is known', () => {
    expect(NEVER.filter(wish => neverTinyIn(wish) === undefined)).toEqual([]);
  });

  test.each([
    ['Please keep people signed in for a month.', 'the sign-in', 'signed in'],
    ['The yearly plan should cost 40 euros.', 'money', 'cost 40'],
    ['Wipe the old accounts of last year', 'stored data', 'Wipe the old accounts'],
    ['It is ready. Publish it.', 'going live', 'Publish it'],
  ] as const)('%s', (wish, what, words) => {
    expect(neverTinyIn(wish)).toEqual({ what, words });
  });

  test('words in quotes are a text on a page', () => {
    expect(neverTinyIn('The button says "Sign in" twice, “Password” once and `logout` never.')).toBeUndefined();
  });

  test('money in a line of a plan: an amount or a word for it, never the cost of a look-up or what a code span says', () => {
    for (const line of [
      'It is 5 dollars a month.',
      'It costs 5 a month.',
      'A price per seat.',
      'We send an invoice.',
      '€ 7',
    ])
      expect(speaksOfMoney(line)).toBe(true);
    for (const line of ['The cost of a lookup is one read.', 'Each token is read once.', 'The shell gets `$1`.'])
      expect(speaksOfMoney(line)).toBe(false);
  });
});

const wish = (over: Partial<Task> = {}): Task =>
  boardTask({
    id: 'F8',
    owner: 'lead',
    assignee: 'lead',
    title: 'People I share my garden',
    ask: { text: 'My guests have to type their code again every day. Once a month would be enough.', source: 'owner' },
    ...over,
  });
const yes: LoopAnswer = { answer: 'yes', why: 'it lets people in' };
const no: LoopAnswer = { answer: 'no', why: 'one line' };

const triaged = async (
  record: Partial<TriageRecord>,
  loop: LoopAnswer | undefined,
  task: Task = wish(),
  mode: 'on' | 'off' = 'on',
  caller: typeof LEAD | typeof OWNER = LEAD,
) => {
  const loops = new MemoryLoopDecisions(mode);
  const world = workWorld([task], { loops });
  const request = { triage: triage(record), ...(loop === undefined ? {} : { loop }) };
  const refused = await world.work.triage(F8, request, caller).then(
    () => undefined,
    (error: unknown) => {
      if (error instanceof BoardError) return error;
      throw error;
    },
  );
  return { refused, loops, stored: world.store.cards.get(F8) };
};
const low = { level: 'low', tags: [] } as TriageRecord['risk'];
const medium = { level: 'medium', tags: [] } as TriageRecord['risk'];

describe('a ferret does not call such a task tiny, low risk or without a loop', () => {
  test('tiny and low is refused in one sentence with the command to run, and nothing is written', async () => {
    const { refused, loops, stored } = await triaged({ size: 'tiny', risk: low }, no);

    expect(refused?.message).toBe(
      '&F8 speaks of the sign-in ("type their code"), which is never tiny or low risk and always reviewed, so run `fy task triage F8 --kind make --size small --risk medium --loop yes --loop-why "<one line>"` (raise no item yourself: if its plan needs the owner\'s yes, the Board asks; only if the owner said no loop: `--loop no --loop-said "<the owner\'s own words>"`).',
    );
    expect(stored?.work.stage).toBe('triage');
    expect(stored?.work.triage).toBeUndefined();
    expect(loops.rows.size).toBe(0);
  });

  test('the command it names is taken, and the task waits for its plan', async () => {
    const { refused, loops, stored } = await triaged({ size: 'small', risk: medium }, yes);

    expect(refused).toBeUndefined();
    expect(loops.rows.get('F8')?.loop).toBe('yes');
    expect(stored?.work.triage?.quick).toBeUndefined();
  });

  test('only what is too low is raised: the size and the risk the ferret gave stay in the command', async () => {
    expect((await triaged({ size: 'large', risk: low }, yes)).refused?.message).toContain('--size large --risk medium');
    const high = { level: 'high', tags: [] } as TriageRecord['risk'];
    expect((await triaged({ size: 'tiny', risk: high }, yes)).refused?.message).toContain('--size small --risk high');
  });

  test('while Loops is off the command asks for no loop answer', async () => {
    // Nothing can review there, so its no is no way round a review.
    expect((await triaged({ size: 'small', risk: medium }, no, wish(), 'off')).refused).toBeUndefined();
    const { refused } = await triaged({ size: 'tiny', risk: low }, undefined, wish(), 'off');
    expect(refused?.message).toContain(
      "--risk medium` (raise no item yourself: if its plan needs the owner's yes, the Board asks).",
    );
  });

  test('its own "no loop" is refused, at the triage and later', async () => {
    const { refused, loops } = await triaged({ size: 'small', risk: medium }, no);
    expect(refused?.message).toContain(
      '&F8 speaks of the sign-in ("type their code"), which is always reviewed: answer loop yes',
    );
    expect(loops.rows.size).toBe(0);

    const later = new MemoryLoopDecisions('on');
    later.rows.set('F8', { loop: 'yes', why: 'it hurts', by: 'ferret', at: NOW });
    const world = workWorld([wish({ work: { kind: 'make', stage: 'spec', triage: triage({ risk: medium }) } })], {
      loops: later,
    });
    await expect(world.work.triage(F8, { loop: no }, LEAD)).rejects.toThrow('which is always reviewed');
    expect(later.rows.get('F8')?.loop).toBe('yes');
  });

  test('the owner’s own no loop wins: brought by the ferret, or said before', async () => {
    const { refused, loops } = await triaged({ size: 'small', risk: medium }, { ...no, said: 'no loop' });
    expect(refused).toBeUndefined();
    expect(loops.rows.get('F8')).toMatchObject({ loop: 'no', by: 'owner', words: 'no loop' });

    const before = new MemoryLoopDecisions('on');
    before.rows.set('F8', { loop: 'no', why: 'so said', by: 'owner', words: 'no loop', at: NOW });
    const world = workWorld([wish()], { loops: before });
    await world.work.triage(F8, { triage: triage({ risk: medium }), loop: no }, LEAD);
    expect(before.rows.get('F8')).toMatchObject({ loop: 'no', words: 'no loop' });
  });

  test('the owner sizes their own task as they like', async () => {
    const { refused, stored } = await triaged({ size: 'tiny', risk: low }, no, wish(), 'on', OWNER);
    expect(refused).toBeUndefined();
    expect(stored?.work.stage).toBe('work');
  });

  test('an emergency is not held up: the harm is stopped first', async () => {
    expect((await triaged({ emergency: true, risk: low }, yes)).refused).toBeUndefined();
  });

  test('a harmless wish stays tiny, and so does what is no make task', async () => {
    const typo = wish({ title: 'Say tomatoes', ask: { text: 'It says tomatos. Please fix it.', source: 'owner' } });
    expect((await triaged({ size: 'tiny', risk: low }, no, typo)).stored?.work.stage).toBe('work');
    const look = wish({ work: { kind: 'find-out', stage: 'triage' } });
    expect((await triaged({ kind: 'find-out', size: 'tiny', risk: low }, undefined, look)).refused).toBeUndefined();
  });

  test('a brief one ferret wrote for another is not read, the title is', async () => {
    const ask = { text: 'Build the list. Never print a password.', source: 'session:lead' };
    const list = wish({ title: 'The list of birds', ask, askedBy: 'agent' });
    expect((await triaged({ size: 'tiny', risk: low }, no, list)).refused).toBeUndefined();
    const titled = wish({ title: 'Passkey once a day', ask, askedBy: 'agent' });
    expect((await triaged({ size: 'tiny', risk: low }, no, titled)).refused?.message).toContain('("Passkey")');
  });
});
