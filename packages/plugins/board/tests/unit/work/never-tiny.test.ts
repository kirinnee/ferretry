import { describe, expect, test } from 'bun:test';
import { requiredSections, type Task, type TaskId, type TriageRecord } from '../../../contract/index.ts';
import { BoardError } from '../../../daemon/lib/board/index.ts';
import { neverTinyBeside, neverTinyIn, speaksOfMoney } from '../../../daemon/lib/work/never-small.ts';
import { planFirst } from '../../../daemon/lib/work/never-tiny.ts';
import { boardTask, DIRECTORY, NOW } from '../../support/board.ts';
import { MemoryLoopDecisions } from '../../support/loop-decisions.ts';
import { workWorld } from '../../support/work.ts';
import { triage } from './fixtures.ts';

const LEAD = { kind: 'ferret', ferret: 'lead' } as const;
const OWNER = { kind: 'owner' } as const;
const F8 = 'F8' as TaskId;
const PLAN_SECTIONS = requiredSections('make', 'full');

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
  'Put the new page online for everybody.',
  'Please deploy the change when it is finished.',
  'Publish version 2 of the package.',
  'Members should stay logged in on their phone for half a year.',
  'Let guests in without a password on Sundays.',
  'Turn off the second step when I log in from home.',
  'Ask for the passkey only when I delete something.',
  'The yearly plan should cost 40 euros.',
  'Send the invoice a second time when it was not paid.',
  'Charge the card on the first of the month.',
  'Remove all entries older than 90 days from the diary.',
  'Wipe the test accounts.',
  'Delete my old photos after a month.',
  'Put the new shop live tonight.',
  'Release version 3 now.',
  'Send the new page to production.',
];

/** The plainest words for them, found by another reader. */
const PLAIN = [
  'Let people pay by card.',
  'Change the price of the small plan.',
  'Cancel my subscription.',
  'Delete my account.',
  'Delete the old backups.',
  'Log everybody out tonight.',
];

/** Near the four and none of them: the owner said "only these four". */
const BESIDE = [
  'Save the notes in a database and not in a file.',
  'Make my garden page visible to everybody and not only to me.',
  'Only my brother and I may see the photos of the children.',
  'Move the notes into a new database.',
  'Make the diary public.',
  'Admins should also see the hidden notes.',
  'Rename the column "day" to "date" in the stored notes.',
];

/** Words of the four that ask for none of them, written by another reader to trip the list. */
const TRIPS = [
  'Show the log in the sidebar and not at the bottom.',
  'The log on the right side is cut off.',
  'The plus sign in the toolbar is too thin.',
  'Put the live preview on the left side.',
  'Make the public page green.',
  'Remove the notes column from the table.',
  'Remove the history from the menu.',
  'The remove files button is too close to the edge.',
  'The login page has a typo in the heading.',
  'The password field is too narrow.',
  'The payment page has two titles.',
  'The deploy page has a typo.',
  'Show the time of the last deploy.',
  'It costs 2 clicks to get there, make it one.',
  'When I delete notes, the list jumps to the top.',
  'When I drag a card and release it, it falls back.',
];

describe('what a wish asks to be done', () => {
  test('only the four: what stands beside them stays as small as its ferret says', () => {
    expect([...BESIDE, ...TRIPS].filter(wish => neverTinyIn(wish) !== undefined)).toEqual([]);
  });

  test('a deed at the end of a very long wish is still read', () => {
    const long = 'The list is too narrow. '.repeat(2_500);
    expect(neverTinyIn(long)).toBeUndefined();
    expect(neverTinyIn(`${long}Delete my account.`)?.what).toBe('deleting something');
  });

  test('no harmless small wish is taken for one of them', () => {
    expect(SMALL.filter(wish => neverTinyIn(wish) !== undefined)).toEqual([]);
  });

  test('a wish about the sign-in, money, deleting or going live is known', () => {
    expect([...NEVER, ...PLAIN].filter(wish => neverTinyIn(wish) === undefined)).toEqual([]);
  });

  test.each([
    ['Please keep people signed in for a month.', 'the sign-in', 'signed in'],
    ['The yearly plan should cost 40 euros.', 'money', '40 euros'],
    ['Wipe the old accounts of last year', 'deleting something', 'Wipe the old accounts'],
    ['It is ready. Publish it.', 'going live', 'Publish it'],
  ] as const)('%s', (wish, what, words) => {
    expect(neverTinyIn(wish)).toEqual({ what, words });
  });

  test('a label, a line end or a quote of the whole wish hides no deed', () => {
    for (const wish of [
      'Delete my "old" accounts',
      'Delete the old\naccounts',
      'Kirin: "Delete the old accounts"',
      'The page is ready\n- publish it',
    ])
      expect(neverTinyIn(wish)).toBeDefined();
    // Two lines are two sentences.
    expect(neverTinyIn('The key I delete\nNotes come first')).toBeUndefined();
  });

  test('a few words in quotes are a text on a page', () => {
    expect(neverTinyIn('The button says "Sign in" twice, “Password” once and `logout` never.')).toBeUndefined();
  });

  test.each([
    'I want a line of text for an order: "2 x Apple, 0.90 dollars". Plan it as a task first, then build it with a test and commit it.',
    'The receipt spells "Received" wrong, and it should say 0.90, not 0.9. Plan it as a task first, then build it with a test and commit it.',
    'Please add a line at the end of the list that says "in all 3 x Apple, 1.35 dollars".',
    'Show a label "2 x Pear, 1.20 dollars" under each order.',
    'The receipt should say “2 x Apple, 0.90 dollars” and not “2 x Apple, 0.9 dollars”.',
    'The label shows "5 $" twice.',
    'The price column shows "5 $ 0", it is one space too many.',
    'Change `$1` to `$2` in the script.',
    // How a label looks is no price.
    'The list on the order page shows "2 x Apple, 0.90 dollars" twice.',
    'The label "from 5 dollars" is cut off on the phone.',
    'Change the text "Sign in" to "Log in" and the colour to blue.',
    'Set the font of "Total: 5 dollars" to bold.',
    'Change "5 dollars" to "5 euros" in the test file.',
    'Move the label "5 euros" to the left.',
    'In the demo text "12 dollars" is spelled wrong.',
  ])('an amount in a text that is only shown is no money: %s', wish => {
    expect(neverTinyIn(wish)).toBeUndefined();
  });

  test.each([
    // Something is bought, taken or sold, and the amount stands in a text somewhere. Most were found by another reader.
    'Rent the flat whose ad says "300 euros a month, all in".',
    'Reserve the room that shows "from 90 euros a night".',
    'Get me the ticket whose page says "now only 40 euros each".',
    'Grab the domain, the site shows "12 dollars a year only".',
    'Hire the one whose text says "50 dollars an hour, any day".',
    'Sell my bike, the text is "good bike, 200 euros, come by".',
    'Put the text "good bike, 200 euros, come by" online.',
    'Renew the domain, the line says "12 dollars for one year".',
    'Upgrade the server, the label says "now 40 dollars a month".',
    'Top up the card, the screen shows "less than 5 euros left".',
    'Bet on the horse, the line says "win 100 dollars in all".',
    'Take the deal, the text says "300 dollars, take it now".',
    'Sign the contract, its text says "4000 euros for the job".',
    'Order the shoes where the label says "only 40 euros today".',
    'Order two of the ones that say "only 40 euros today".',
    'Order shoes, the label says "only 40 euros today".',
    'Give Anna what the note says: "40 euros for the week".',
    'Fill in the form, the amount line reads "I give 40 euros".',
    'Add a donation line: "I give 40 euros a month".',
    'Write a line for Anna: "you get 40 euros from me".',
    'Tweet the line "we sell it for 40 euros".',
    'Sponsor the project, the page says "5 dollars a month helps".',
    'Make the text on the wage slip say "you get 4000 euros now".',
    'Write in the chat with the landlord the line "we take it, 300 dollars".',
    'The table shows "5 dollars and 3 cents" on two lines, make it one.',
    'Add the text "2 x Apple, 0.90 dollars" to the example in the docs.',
    // The text is given to somebody, so to write it is the deed.
    'Write "I accept, 4000 euros" to the seller.',
    'Say "we take it for 300 dollars" in the mail to the landlord.',
    'Write "4000 euros is fine" in the chat with the seller.',
    'The line should say "we agree on 300 dollars", then hand it over.',
    'Put a line in the order at the end: "and two more for 40 euros"',
    'I want a line for the order: "ship 40 apples to Anna for 40 euros"',
    'Write "done for 40 euros" and forward it.',
    'Write a text: "4000 euros is fine for me".',
    'Add a line to the bottom of the page: "we agree on 300 dollars".',
    // A label of a few words is what people pay.
    'Show "0.90 dollars" for the apple in the shop.',
    'Change the label to "12 euros" on the first page.',
    'The checkout page should show "12 euros".',
    // The shape fits, and the sentence beside it is not about the work; or an amount stands outside of the quote too.
    'The label should say "2 x Apple, 0.90 dollars". Order the apples.',
    'The line should say "2 x Apple, 0.90 dollars", and take 40 euros from the box.',
    'Tal: "It is 40 euros in all"',
    // Only English sentences are known.
    'Auf dem Beleg soll "2 x Apfel, 0.90 euro" stehen.',
  ])('in doubt an amount asks: %s', wish => {
    expect(neverTinyIn(wish)?.what).toBe('money');
  });

  test('in a text that is only shown every other deed is still read, also when little stands beside the amount', () => {
    for (const [wish, what] of [
      ['The text should say "delete all accounts, 5 dollars".', 'deleting something'],
      ['A line should say "go live, 5 dollars".', 'going live'],
    ] as const)
      expect(neverTinyIn(wish)?.what).toBe(what);
  });

  test('a very long wish with amounts in quotes asks, and is read at once', () => {
    expect(neverTinyIn('The line should say "2 x Apple, 0.90 dollars". '.repeat(1_200))?.what).toBe('money');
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

describe('the few words beside "Build it"', () => {
  test.each([
    'and drop the old table',
    'get rid of the old accounts',
    'empty the trash',
    'buy the domain',
    'clear out the old entries',
    'in blue. And buy the domain',
    'drop all the old guest records',
    'and clean out the archive',
    'and delete the old accounts',
    'put it online',
  ])('are one of the four: %s', words => expect(neverTinyBeside(words)).toBeDefined());

  test.each([
    'in blue, please',
    'drop the shadow',
    'drop the files here should be larger',
    'drop the table header',
    'an empty list should say so',
    'show the empty table as a hint',
    'get rid of the grey line',
    'get rid of the extra space',
    'get rid of the table lines',
    'get rid of the photo border',
    'get rid of the old header',
    'the buy button in green',
    'clear the search box',
    'empty the search field after sending',
    'the empty bin icon in grey',
    'remove the empty line',
    'reset the filter',
    'drop the word old',
    'drop the second sentence',
    'do not delete anything',
  ])('are harmless: %s', words => expect(neverTinyBeside(words)).toBeUndefined());

  test('say what they are about, in his words', () => {
    expect(neverTinyBeside('and drop the old table')).toEqual({
      what: 'deleting something',
      words: 'drop the old table',
    });
    expect(neverTinyBeside('please buy the domain')).toEqual({ what: 'money', words: 'please buy' });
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

const triaged = async (
  record: Partial<TriageRecord>,
  task: Task = wish(),
  caller: typeof LEAD | typeof OWNER = LEAD,
) => {
  const world = workWorld([task]);
  const refused = await world.work.triage(F8, { triage: triage(record) }, caller).then(
    () => undefined,
    (error: unknown) => {
      if (error instanceof BoardError) return error;
      throw error;
    },
  );
  return { refused, stored: world.store.cards.get(F8) };
};
const low = { level: 'low', tags: [] } as TriageRecord['risk'];
const medium = { level: 'medium', tags: [] } as TriageRecord['risk'];

describe('a ferret does not call such a task tiny or low risk', () => {
  test('a line of text that names an amount is triaged as small as its ferret says; a price is not', async () => {
    const asks = (text: string) =>
      triaged({ size: 'tiny', risk: low }, wish({ title: 'Order line text', ask: { text, source: 'owner' } }));

    const shown = await asks('I want a line of text for an order: "2 x Apple, 0.90 dollars". Plan it as a task first.');
    const price = await asks('I want the shop to say "0.90 dollars" for an apple.');

    expect(shown.refused).toBeUndefined();
    expect(shown.stored?.work?.triage?.size).toBe('tiny');
    expect(price.refused?.message).toStartWith('&F8 is about money ("0.90 dollars"), which always gets a plan first');
  });

  test('tiny and low is refused in one sentence with the command to run, and nothing is written', async () => {
    const { refused, stored } = await triaged({ size: 'tiny', risk: low });

    expect(refused?.message).toBe(
      `&F8 is about the sign-in ("type their code"), which always gets a plan first: run \`fy task triage F8 --kind make --size small --risk medium\` and write the plan (ask nothing beside it: when the plan needs the owner's yes, the answer says how to show it on your item). Only the owner's own words change that: "just do it" is, after this triage, \`fy task stage F8 work --reason 'the owner said: "<those words>"'\`.`,
    );
    expect(stored?.work.stage).toBe('triage');
    expect(stored?.work.triage).toBeUndefined();
  });

  test('the command it names is taken, and the task waits for its plan', async () => {
    const { refused, stored } = await triaged({ size: 'small', risk: medium });

    expect(refused).toBeUndefined();
    expect(stored?.work.triage?.quick).toBeUndefined();
  });

  test('only what is too low is raised: the size and the risk the ferret gave stay in the command', async () => {
    expect((await triaged({ size: 'large', risk: low })).refused?.message).toContain('--size large --risk medium');
    const high = { level: 'high', tags: [] } as TriageRecord['risk'];
    expect((await triaged({ size: 'tiny', risk: high })).refused?.message).toContain('--size small --risk high');
  });

  test('a new title in the same triage hides nothing, is read too, and stays in the command', async () => {
    const rename = async (task: Task, title: string) => {
      const world = workWorld([task]);
      const request = { triage: triage({ size: 'tiny', risk: low }), title };
      return await world.work.triage(F8, request, LEAD).then(
        () => undefined,
        (error: unknown) => (error instanceof BoardError ? error.message : String(error)),
      );
    };
    const its = { text: 'Tidy up.', source: 'session:lead' };
    const gone = wish({ title: 'Delete the old accounts', ask: its, askedBy: 'agent' });
    expect(await rename(gone, 'Tidy the garden')).toContain('--risk medium --title "<your title>"`');
    const vague = wish({ title: 'Tidy the garden', ask: its, askedBy: 'agent' });
    expect(await rename(vague, 'Delete the old accounts')).toContain('is about deleting something');
    expect(await rename(vague, 'Sort the old accounts')).toBeUndefined();
  });

  test('each of the four gets a plan and the owner’s yes, and no word promises a second look', async () => {
    const asks = {
      'the sign-in': 'Please keep people signed in for a month.',
      money: 'Raise the price of the small plan from 5 to 6 dollars.',
      'deleting something': 'Delete all notes older than a year.',
      'going live': 'Publish the new garden page tonight.',
    };
    for (const [what, text] of Object.entries(asks)) {
      const task = boardTask({
        ...{ id: 'F8', title: 'Garden', owner: 'lead', assignee: 'lead', askedBy: 'person' },
        ask: { text, source: 'the owner' },
        work: { kind: 'make', stage: 'triage', topic: { ferret: 'lead', id: 'A7' } },
      } as Partial<Task>);
      const world = workWorld([task], { loops: new MemoryLoopDecisions('off'), loopsOff: true, roundsInUse: false });
      const refused = await world.work
        .triage(F8, { triage: triage({ size: 'tiny', risk: { level: 'low', tags: [] } }) }, LEAD)
        .then(
          () => '',
          (error: unknown) => (error as Error).message,
        );
      expect(refused).toContain(`is about ${what} `);
      expect(refused).not.toMatch(/loop|round|second look|another ferret/iu);

      await world.work.triage(F8, { triage: triage({ size: 'small', risk: { level: 'medium', tags: [] } }) }, LEAD);
      await world.work.move(F8, { stage: 'spec', reason: 'triaged' }, LEAD);
      const markdown = `# Garden\n\n${PLAN_SECTIONS.map(name => `## ${name}\n\n${name === 'Done when' ? '- G1: it is so' : name === 'Built check' ? '- run: bun test (proves G1)' : 'said'}\n`).join('\n')}`;
      const answer = await world.spec.write(F8, { markdown }, LEAD);
      expect(answer.approval.state).toBe('waiting-owner');
      expect(world.store.cards.get(F8)?.work.stage).toBe('spec');
      expect(world.raised.approvals).toHaveLength(1);
      expect(world.raised.approvals[0]?.loop).toBe(`This is about ${what}, so I show you the plan first.`);
      expect(world.raised.approvals[0]?.loopsOff).toBe(true);
    }
  });

  test('the owner sizes their own task as they like', async () => {
    const { refused, stored } = await triaged({ size: 'tiny', risk: low }, wish(), OWNER);
    expect(refused).toBeUndefined();
    expect(stored?.work.stage).toBe('work');
  });

  test('an emergency is not held up: the harm is stopped first', async () => {
    expect((await triaged({ emergency: true, risk: low })).refused).toBeUndefined();
    const stop = {
      kind: 'act',
      stage: 'triage',
      emergency: true,
      origin: { kind: 'mitigation', of: 'F7' as TaskId },
    } as const;
    const first = wish({ title: 'Mitigate: Login is down', work: stop });
    expect((await triaged({ kind: 'act', risk: low }, first)).refused).toBeUndefined();
  });

  test('an act is held to it too, with its command', async () => {
    const shop = wish({ title: 'Put the shop live tonight', ask: { text: 'Tonight, please.', source: 'owner' } });
    const { refused, stored } = await triaged({ kind: 'act', size: 'tiny', risk: low }, shop);
    expect(refused?.message).toStartWith(
      '&F8 is about going live ("Put the shop live"), which always gets a plan first: run `fy task triage F8 --kind act --size small --risk medium` and write the plan',
    );
    expect(stored?.work.stage).toBe('triage');
    expect((await triaged({ kind: 'act', risk: medium }, shop)).refused).toBeUndefined();
    const rename = wish({ title: 'Rename my folder', ask: { text: 'Call it garden.', source: 'owner' } });
    expect((await triaged({ kind: 'act', size: 'tiny', risk: low }, rename)).stored?.work.stage).toBe('work');
  });

  test('what he wrote beside "Build it" is read too: at the triage, and on a topic that goes on by itself', async () => {
    const typo = wish({ title: 'Say tomatoes', ask: { text: 'It says tomatos. Please fix it.', source: 'owner' } });
    const says = (text: string | Error) => async () => {
      if (text instanceof Error) throw text;
      return text;
    };
    const tiny = { triage: triage({ size: 'tiny', risk: low }) };
    const on = (beside: () => Promise<string>, task = typo, loops = new MemoryLoopDecisions('on')) =>
      workWorld([task], { beside, loops, topics: { A7: { autonomy: 'own', pinned: [] } } });

    const world = on(says('and delete the old accounts'));
    await expect(world.work.triage(F8, tiny, LEAD)).rejects.toThrow(
      '&F8 is about deleting something ("delete the old accounts"), which always gets a plan first: run',
    );
    expect(world.store.cards.get(F8)?.work.triage).toBeUndefined();
    const careful = { triage: triage({ size: 'small', risk: medium }) };

    // Harmless words: as small as its ferret says.
    const small = on(says('in blue, please'));
    await small.work.triage(F8, tiny, LEAD);
    expect(small.store.cards.get(F8)?.work.stage).toBe('work');

    // Words that cannot be read are not "no words": tiny waits, a task that gets its plan does not.
    const dark = on(says(new Error('Asks is down')));
    await expect(dark.work.triage(F8, tiny, LEAD)).rejects.toThrow(
      'what the owner wrote beside "Build it" cannot be read right now (Asks is down), so &F8 is not started as a tiny task: run the same command again',
    );
    expect(dark.store.cards.get(F8)?.work.triage).toBeUndefined();
    await dark.work.triage(F8, careful, LEAD);
    expect(dark.store.cards.get(F8)?.work.triage?.size).toBe('small');

    // A ferret's idea goes on without him on such a topic, but not with this beside his press.
    const topic = { ferret: 'lead', id: 'A7' };
    const work = { kind: 'make', stage: 'spec', topic, triage: triage({ risk: medium }) } as const;
    const markdown = PLAN_SECTIONS.map(
      name => `## ${name}\n${name === 'Decisions' ? '- It says tomatoes (owner)' : 'It says tomatoes.'}\n`,
    ).join('\n');
    const asked = on(says('and delete the old accounts'), wish({ ...typo, askedBy: 'agent', work }));
    expect((await asked.spec.write(F8, { markdown }, LEAD)).approval).toMatchObject({ approver: 'owner' });
    const alone = on(says('and bold, please'), wish({ ...typo, askedBy: 'agent', work }));
    expect((await alone.spec.write(F8, { markdown }, LEAD)).approval.approver).toBe('none');
  });

  test('called tiny before he pressed: his words are looked at once more when it moves to work', async () => {
    const TRIAGED = '2026-12-26T10:00:00.000Z';
    const record = triage({ size: 'tiny', risk: low });
    const asked: (string | undefined)[] = [];
    const waits = (beside: string | Error | undefined, over: Partial<Task> = {}) =>
      workWorld(
        [
          wish({
            ...{ title: 'Say tomatoes', ask: { text: 'It says tomatos.', source: 'session:lead' }, askedBy: 'agent' },
            work: { kind: 'make', stage: 'triage', triage: record },
            history: [
              ...wish().history,
              {
                ...{ seq: 2, at: TRIAGED, actor: { kind: 'daemon' }, type: 'triaged' },
                ...{ kind: 'make', size: 'tiny', risk: 'low', route: 'spec', made: [], lane: 'new' },
              },
            ] as Task['history'],
            // `child` only holds the card.
            assignee: 'child',
            ...over,
          }),
        ],
        {
          helpers: DIRECTORY,
          loops: new MemoryLoopDecisions('on'),
          beside: async (_task, since) => {
            asked.push(since);
            if (beside instanceof Error) throw beside;
            return beside;
          },
        },
      );
    const go = { stage: 'work', reason: 'it is small' } as const;

    // Its lead goes on, and the answer says what is missing: a plan.
    const lead = waits('and delete the old accounts');
    expect((await lead.work.move(F8, go, LEAD)).next).toContain('plan');
    expect(lead.store.cards.get(F8)?.work.stage).toBe('work');
    // Only what came after the triage: the rest was judged with it.
    expect(asked).toEqual([TRIAGED]);
    // What was written beside cannot be read: it is no "still tiny".
    expect((await waits(new Error('Asks is down')).work.move(F8, go, LEAD)).next).toContain('plan');

    for (const harmless of ['in blue, please', undefined]) {
      const led = waits(harmless);
      expect((await led.work.move(F8, go, LEAD)).next).toContain('Moved without');
      expect(led.store.cards.get(F8)?.work.stage).toBe('work');
    }
    // One that was at work, was parked and goes on: a triage is not taken there, so it gets its plan; with harmless words it goes on.
    const goesOn = async (words: string) =>
      await waits(words, { work: { kind: 'make', stage: 'parked', resumeTo: 'work', triage: record } as never })
        .work.move(F8, { stage: 'work', reason: 'it goes on' }, LEAD)
        .then(answer => answer.next);
    expect(await goesOn('and delete the old accounts')).toContain('it is not tiny any more');
    expect(await goesOn('in blue, please')).toBeUndefined();

    // The owner moves their own task as they like.
    const his = await waits('and delete the old accounts')
      .work.move(F8, go, OWNER)
      .then(
        () => '',
        (error: unknown) => String(error),
      );
    expect(his).not.toContain('always gets a plan first');
  });

  test('a harmless wish stays tiny, and so does a question', async () => {
    const typo = wish({ title: 'Say tomatoes', ask: { text: 'It says tomatos. Please fix it.', source: 'owner' } });
    expect((await triaged({ size: 'tiny', risk: low }, typo)).stored?.work.stage).toBe('work');
    const look = wish({ work: { kind: 'find-out', stage: 'triage' } });
    expect((await triaged({ kind: 'find-out', size: 'tiny', risk: low }, look)).refused).toBeUndefined();
  });

  test('a tiny one reads the brief one ferret wrote for another too: it goes to work with no yes', async () => {
    const ask = { text: 'Build the list. Never print a password.', source: 'session:lead' };
    const list = wish({ title: 'The list of birds', ask, askedBy: 'agent' });
    expect((await triaged({ size: 'tiny', risk: low }, list)).refused?.message).toContain('("password")');
    const titled = wish({ title: 'Passkey once a day', ask, askedBy: 'agent' });
    expect((await triaged({ size: 'tiny', risk: low }, titled)).refused?.message).toContain('("Passkey")');
  });
});

describe('what the owner reads on the plan', () => {
  const paid = wish({ title: 'Raise the price', ask: { text: 'It should cost 6 dollars.', source: 'owner' } });
  const said = { why: 'it hurts', at: NOW } as const;
  const its = { loop: 'yes', by: 'ferret', ...said } as const;

  test('one plain sentence, and never the promise of a check nobody makes', () => {
    expect(planFirst(paid, its, ['Loop: yes. it hurts.'], true)).toEqual([
      'This is about money, so I show you the plan first, and another ferret checks it.',
    ]);
    expect(planFirst(paid, undefined, [], false)).toEqual(['This is about money, so I show you the plan first.']);
  });

  test('what the owner said stays beside it', () => {
    const no = { loop: 'no', by: 'owner', words: 'no loop', ...said } as const;
    expect(planFirst(paid, no, ['Loop: no. You said: "no loop".'], false)).toEqual([
      'This is about money, so I show you the plan first.',
      'Loop: no. You said: "no loop".',
    ]);
    const yes = { loop: 'yes', by: 'owner', words: 'loop it', ...said } as const;
    expect(planFirst(paid, yes, ['Loop: yes. You said: "loop it".'], true)).toEqual([
      'This is about money, so I show you the plan first, and another ferret checks it.',
      'Loop: yes. You said: "loop it".',
    ]);
  });

  test('any other plan, and a question about money, say what they said before', () => {
    const typo = wish({ title: 'Say tomatoes', ask: { text: 'It says tomatos.', source: 'owner' } });
    expect(planFirst(typo, its, ['Loop: yes. it hurts.'], true)).toEqual(['Loop: yes. it hurts.']);
    const look = { ...paid, work: { kind: 'find-out', stage: 'spec' } } as Task;
    expect(planFirst(look, undefined, [], false)).toEqual([]);
  });
});
