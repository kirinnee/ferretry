import { describe, expect, test } from 'bun:test';
import { ECHO_TAIL_MS, ECHO_WORDS_KEPT, echoWordsOf, splitEcho } from '../../../contract/index.ts';
import { FRESH_CUT, FRESH_ECHO, FRESH_PERSON, R3_CUT, R3_ECHO, R3_PERSON } from '../../support/echo-pairs.ts';

/** When heard words are the reply coming back, misheard (`contract/echo.ts`). Every line here is invented. */

const REPLY = echoWordsOf(
  'Sea otters are one of the smallest marine mammals. They are the only mammals without a layer of blubber, so they depend on dense fur to keep warm. They live all along the Pacific coast of North America, and they eat sea urchins.',
);
const split = (heard: string, reply: readonly string[] = REPLY) => splitEcho(heard, reply);
const verdict = (heard: string, reply: readonly string[] = REPLY) => split(heard, reply).verdict;

describe('misheard echo of the reply is echo', () => {
  test.each([
    ['one word heard as two', 'They are the only mammals without a layer of blood rubber.'],
    ['a vowel slip', 'So they depend on dense for to keep warm.'],
    ['an extra short word at the end', 'So they depend on dense for the.'],
    ['a short two-word echo', 'Only mammals.'],
    ['a stutter', 'they live all all along the Pacific coast'],
    ['a hesitation inside it', 'the smallest um marine mammals'],
  ])('%s', (_name, heard) => {
    expect(split(heard)).toEqual({ verdict: 'echo', kept: '' });
  });

  test('number words and digits are the same word', () => {
    expect(verdict('Set one hundred and twenty', echoWordsOf('I will set 1 hundred and 20 for you.'))).toBe('echo');
  });
});

describe('echo with the person in it is mixed, and kept is the person alone', () => {
  test('an interruption between two stretches of echo', () => {
    expect(
      split(
        'are one of the smallest marine mammals. They live all all along the Pacific. No, Mario, North America and they eat sea urchins.',
      ),
    ).toEqual({ verdict: 'mixed', kept: 'No, Mario' });
  });

  test('echo and then a request', () => {
    expect(split('They live all along the Pacific coast of North America, use the staging database')).toEqual({
      verdict: 'mixed',
      kept: 'use the staging database',
    });
  });

  test('the person first, then echo: the dangling punctuation goes', () => {
    expect(split('Wait, use the other file. The smallest marine mammals.')).toEqual({
      verdict: 'mixed',
      kept: 'Wait, use the other file',
    });
  });

  test('echo inside one request with no sentence break is part of it: the whole turn is sent (3397 r2: 3)', () => {
    const heard =
      'Please check the logs the smallest marine mammals they depend on dense fur then email me the summary';
    expect(split(heard)).toEqual({ verdict: 'person', kept: heard });
  });

  test('echo between two sentences of the person’s goes', () => {
    expect(
      split('Please check the logs. The smallest marine mammals they depend on dense fur. Then email me the summary'),
    ).toEqual({ verdict: 'mixed', kept: 'Please check the logs Then email me the summary' });
  });

  test('a stop word outside the echo is the person’s and is kept', () => {
    expect(split('are one of the smallest marine mammals. Stop.')).toEqual({ verdict: 'mixed', kept: 'Stop.' });
  });
});

describe('the person’s own words are a person', () => {
  test.each(['Yes', 'Continue', 'No', 'Thursday'])('a lone %p, even when the reply said it', heard => {
    expect(split(heard, echoWordsOf("Say yes or no, or I'll continue on Thursday."))).toEqual({
      verdict: 'person',
      kept: heard,
    });
  });

  test('a one-word near-miss of a name', () => {
    expect(verdict('Mario', echoWordsOf('Send the invite to Maria, then check your calendar.'))).toBe('person');
  });

  test('a changed value in the middle of the reply’s words', () => {
    const reply = echoWordsOf('Please switch to staging, then run all of the tests.');
    expect(split('Please switch to production then run all of the tests', reply)).toEqual({
      verdict: 'person',
      kept: 'Please switch to production then run all of the tests',
    });
  });

  test('a number that differs', () => {
    expect(verdict('open port 8081', echoWordsOf('I will open port 8080 for you.'))).toBe('person');
    expect(verdict('set it to nine', echoWordsOf('I will set it to none.'))).toBe('person');
  });

  test('a negation', () => {
    expect(verdict("Don't switch to staging", echoWordsOf('I will switch to staging now.'))).toBe('person');
  });

  test('two reply words inside a longer sentence of the person’s own', () => {
    expect(
      verdict('I think we should deploy the staging database tonight', echoWordsOf('Check staging database first.')),
    ).toBe('person');
  });

  test.each([
    'Can you read that back?',
    'Just check the calendar again and give me the new date.',
    "There's uh tournament tonight. I want to go play in the tournament. Should I practise first?",
  ])('a question of the person’s own: %p', heard => {
    expect(verdict(heard)).toBe('person');
  });
});

describe('a stop word', () => {
  test('inside an echo run is still echo: a reply that says "no" does not stop itself', () => {
    expect(
      verdict('there is no reason to wait for it', echoWordsOf('Sure, there is no reason to wait for it now.')),
    ).toBe('echo');
  });

  test('alone is a person, even when the reply said it', () => {
    expect(verdict('stop', echoWordsOf('I will stop the build, then start it again.'))).toBe('person');
    expect(verdict('Hold on', echoWordsOf('Hold on while I check the build.'))).toBe('echo');
  });
});

// Review 3397 round 1 (both verdicts): every phrase pair, as the exact split. Every line is invented.
const LIGHTS = 'The lights are blue across the northern ridge.';
const COLD = 'The lights are blue across the northern ridge and the ocean is very cold.';
const STAGING = 'Please switch to staging, then run all of the tests.';
const MIGRATION = 'The schema is ready. Do you want me to continue with the migration?';
const TIMEOUT = 'I set it so the timeout is thirty seconds.';
const ORIGIN = 'Then I will push the branch to origin.';

describe('one word of the person’s after the reply is kept, never dropped (3397 r1: 1, B3)', () => {
  test.each([
    ['The lights are blue across the northern ridge. Yes', 'Yes'],
    ['The lights are blue across the northern ridge. Continue', 'Continue'],
    ['The lights are blue across the northern ridge. Mario', 'Mario'],
    ['the lights are blue across the northern ridge yes', 'yes'],
  ])('%p keeps %p', (heard, kept) => {
    expect(split(heard, echoWordsOf(LIGHTS))).toEqual({ verdict: 'mixed', kept });
  });

  test.each([
    ['Please switch to production', STAGING],
    ['Please switch to production then run all of the tests', STAGING],
    ['Yes, continue with the migration', MIGRATION],
    ['yeah, continue with the migration', MIGRATION],
    ['okay, continue with the migration', MIGRATION],
    ['sure, deploy to staging', 'Should I deploy to staging?'],
    ['yes push it to the staging branch', 'Should I push it to the staging branch?'],
    ['the timeout is forty seconds', TIMEOUT],
    ['set the timeout to forty seconds', TIMEOUT],
    ['deploy to staging please', 'Next I will deploy to staging.'],
    ['deploy to staging now', 'Next I will deploy to staging.'],
    ['push the branch to origin later', ORIGIN],
    ['run the tests now and then push the branch to main', 'Then I will run the tests and push the branch to main.'],
    ['no, push the branch to upstream', ORIGIN],
  ])('%p is sent whole: its words need the reply’s around them', (heard, line) => {
    expect(split(heard, echoWordsOf(line))).toEqual({ verdict: 'person', kept: heard });
  });
});

describe('a number, a negation or a name is never matched by sound (3397 r1: 2, B1, B2)', () => {
  test.each([
    ['Please open port 800 before running the test', 'Please open port 80 before running the test.'],
    ['The lights are blue 40 across the northern ridge', LIGHTS],
    ['Send the invite to Mario', 'Send the invite to Maria.'],
    ['Send the invite to Mario', 'Send the invite to Maria, then check your calendar.'],
    ["Don't switch to staging", 'I will switch to staging now.'],
    ['I will not switch to staging', 'I will switch to staging now.'],
  ])('%p is sent whole', (heard, line) => {
    expect(split(heard, echoWordsOf(line))).toEqual({ verdict: 'person', kept: heard });
  });

  test('a negation after an echo word is not run together with it', () => {
    expect(
      split(
        'The lights are blue across the northern ridge. Not thirty, forty. The ocean is very cold',
        echoWordsOf(COLD),
      ),
    ).toEqual({ verdict: 'mixed', kept: 'Not thirty, forty' });
  });

  test.each([
    ['they live all along the pacific. Mario, not Maria. coast of north america', 'Mario, not Maria'],
    ['they live all along the pacific. No, Mario, not Maria. coast of North America', 'No, Mario, not Maria'],
    ['the smallest marine mammals stop they are', 'stop'],
    ['the smallest marine mammals. yes. they are the only mammals', 'yes'],
    ['they live all along the pacific. Wait. coast', 'Wait'],
  ])('the person’s next word is not swallowed into an exact echo word: %p keeps %p', (heard, kept) => {
    expect(split(heard)).toEqual({ verdict: 'mixed', kept });
  });

  test('a changed tens value is a number, and digits and number words are the same number', () => {
    expect(verdict('the timeout is forty seconds', echoWordsOf(TIMEOUT))).toBe('person');
    expect(verdict('the time out is 30 seconds', echoWordsOf(TIMEOUT))).toBe('echo');
  });
});

describe('the person’s words between echo are sent as said, and a quote of the reply stays (3397 r1: 3, B4)', () => {
  test('a correction between two stretches of echo keeps its negation and nothing of the echo', () => {
    expect(
      split(
        'They live all along the Pacific. No, Mario, not Maria. North America and they eat sea urchins.',
        echoWordsOf('They live all along the Pacific coast of North America and they eat sea urchins.'),
      ),
    ).toEqual({ verdict: 'mixed', kept: 'No, Mario, not Maria' });
  });

  test('a person’s sentence that quotes a few of the reply’s words is sent whole', () => {
    const heard = 'I would rather open the staging database tomorrow';
    expect(split(heard, echoWordsOf('You can say open the staging database when ready.'))).toEqual({
      verdict: 'person',
      kept: heard,
    });
  });
});

describe('pure echo is still echo (3397 r1: 4)', () => {
  test.each([
    ['an adjacent repeat of a long word', 'The water is very very cold today', 'The water is very cold today.'],
    ['two words, one heard by sound', 'dense for', 'They depend on dense fur to keep warm.'],
    ['two words with one reply word lost', 'fur thick', 'Their fur grows thick and warm.'],
    [
      'the reply heard back twice',
      'We traveled north before breakfast. We traveled north before breakfast.',
      'We traveled north before breakfast.',
    ],
    ['a vowel slip in a short word', 'and they eat see urchins', REPLY.join(' ')],
  ])('%s', (_name, heard, line) => {
    expect(split(heard, echoWordsOf(line))).toEqual({ verdict: 'echo', kept: '' });
  });

  test('the person repeating two words of the reply exactly is the declared limit: text alone reads it as echo', () => {
    expect(verdict('Green light', echoWordsOf('Please say green light to confirm.'))).toBe('echo');
  });
});

// Review 3397 round 2 (both verdicts): every phrase pair, as the exact split. Every line is invented.
const CACHE = 'I will enable the cache and restart the server, then upload the logs.';
const MEMORY = 'I will increase the memory limit and make the repo public.';
const TESTS = 'Should I include the test files and export the report to staging?';
const MIGRATE = 'Next we should migrate the users table to the new schema.';
const MONDAY = 'I will schedule it for Monday morning before the standup.';
const RETRY = 'The upload failed. I can retry the upload now if you want.';
const BACKUP = 'Done. I will run the backup today and email you the report.';

describe('a changed name or an opposite word is never the reply’s by sound (3397 r2: gpt 1, Opus B1)', () => {
  test.each([
    ['Send the invoice to Karla before lunch.', 'Send the invoice to Carla before lunch.'],
    ['Julian will bring the files over.', 'Julia will bring the files over.'],
    ['send the invite to mario', 'Send the invite to Maria, then check your calendar.'],
    ['Paula will bring the files over.', 'Paul will bring the files over.'],
    ['disable the cache', CACHE],
    ['Disable the cache.', CACHE],
    ['download the logs', CACHE],
    ['decrease the memory limit', MEMORY],
    ['exclude the test files', TESTS],
    ['import the report', TESTS],
    ['export the report to testing', TESTS],
    ['migrate the orders table', MIGRATE],
    ['schedule it for Monday evening', MONDAY],
    ['retry the download now', RETRY],
    ['The lights are blue across the southern ridge', LIGHTS],
    ['The lights are blue across the eastern ridge', LIGHTS],
    ['route the outbound traffic', 'I will route the inbound traffic first.'],
    ['decrypt the backup', 'I will encrypt the backup tonight.'],
    ['uninstall the plugin', 'I will install the plugin now.'],
    ['unlock the door', 'I will lock the door on the way out.'],
    ['check the output files', 'I will check the input files first.'],
  ])('%p is sent whole', (heard, line) => {
    expect(split(heard, echoWordsOf(line))).toEqual({ verdict: 'person', kept: heard });
  });
});

describe('a changed first or last word is never garbled echo (3397 r2: gpt 2, Opus B2)', () => {
  test.each([
    ['The tool needs the old archive last.', 'The tool needs the old archive first.'],
    ['run the backup tomorrow', BACKUP],
    ['Run the backup tonight', BACKUP],
    ['retry the upload tomorrow', RETRY],
    ['rename the users table', MIGRATE],
    ['ship it to the upper floor after', 'We should ship it to the upper floor before lunch.'],
    ['make the font bigger', 'I will make the font smaller now.'],
    ['move the meeting to the afternoon', 'I will move the meeting to the morning tomorrow.'],
  ])('%p is sent whole', (heard, line) => {
    expect(split(heard, echoWordsOf(line))).toEqual({ verdict: 'person', kept: heard });
  });

  test.each([
    ['We can use the side entrance. Thanks.', 'We can use the side entrance, and then head upstairs.', 'Thanks.'],
    ['We found the. Pause. Of the issue before lunch.', 'We found the cause of the issue before lunch.', 'Pause'],
    ['At the end of the survey the answer was no. No.', 'At the end of the survey the answer was no.', 'No.'],
  ])('%p keeps %p: a separately said answer or stop word is the person’s', (heard, line, kept) => {
    expect(split(heard, echoWordsOf(line))).toEqual({ verdict: 'mixed', kept });
  });
});

describe('a long quote inside one request is part of it (3397 r2: gpt 3)', () => {
  test('the negation keeps its verbs and objects', () => {
    const heard = 'Please do not open the staging database and run the maintenance script after Noah signs off.';
    const line = 'I will open the staging database and run the maintenance script in the morning.';
    expect(split(heard, echoWordsOf(line))).toEqual({ verdict: 'person', kept: heard });
  });
});

describe('short exact echo and a number written either way are echo; a changed value is not (3397 r2: gpt 4)', () => {
  test.each([
    ['lower floors', 'We will meet on the lower and upper floors in the afternoon.'],
    ['The price is 25 dollars plus tax.', 'The price is twenty five dollars plus tax.'],
    ['The price is twenty-five dollars plus tax.', 'The price is 25 dollars plus tax.'],
  ])('%p', (heard, line) => {
    expect(split(heard, echoWordsOf(line))).toEqual({ verdict: 'echo', kept: '' });
  });

  test.each([
    ['The price is 26 dollars plus tax.', 'The price is twenty five dollars plus tax.'],
    ['The price is twenty six dollars plus tax.', 'The price is 25 dollars plus tax.'],
    ['The price is twenty dollars plus tax.', 'The price is twenty five dollars plus tax.'],
  ])('%p is sent whole', (heard, line) => {
    expect(split(heard, echoWordsOf(line))).toEqual({ verdict: 'person', kept: heard });
  });
});

// Review 3397 round 3 (both verdicts) and fresh pairs of this round, from `tests/support/echo-pairs.ts`. The rule is one
// alignment (`contract/echo.ts`, A-D), so each pair follows from it rather than from a case of its own.
describe('the alignment rule decides every round-three pair (3397 r3)', () => {
  test.each(R3_PERSON)('over %p, %p is sent whole', (line, heard) => {
    expect(split(heard, echoWordsOf(line))).toEqual({ verdict: 'person', kept: heard });
  });
  test.each(R3_CUT)('over %p, %p keeps %p', (line, heard, kept) => {
    expect(split(heard, echoWordsOf(line))).toEqual({ verdict: 'mixed', kept });
  });
  test.each(R3_ECHO)('over %p, %p is echo', (line, heard) => {
    expect(split(heard, echoWordsOf(line))).toEqual({ verdict: 'echo', kept: '' });
  });
});

describe('fresh pairs follow the same rule (3397 r3)', () => {
  test.each(FRESH_PERSON)('over %p, %p is sent whole', (line, heard) => {
    expect(split(heard, echoWordsOf(line))).toEqual({ verdict: 'person', kept: heard });
  });
  test.each(FRESH_CUT)('over %p, %p keeps %p', (line, heard, kept) => {
    expect(split(heard, echoWordsOf(line))).toEqual({ verdict: 'mixed', kept });
  });
  test.each(FRESH_ECHO)('over %p, %p is echo', (line, heard) => {
    expect(split(heard, echoWordsOf(line))).toEqual({ verdict: 'echo', kept: '' });
  });
});

describe('the declared costs of the rule: echo that is sent (3397 r3)', () => {
  test.each([
    ['a garbled first word of the echo', 'these otters are one of the smallest marine mammals', REPLY.join(' ')],
    [
      'a capitalised first word heard split',
      'Thunder storms will roll through the valley tonight.',
      'Thunderstorms will roll through the valley tonight.',
    ],
    [
      'a homophone too far apart in spelling',
      'we hiked passed the waterfall before noon',
      'We hiked past the waterfall before noon.',
    ],
  ])('%s', (_name, heard, line) => {
    expect(split(heard, echoWordsOf(line))).toEqual({ verdict: 'person', kept: heard });
  });
});

describe('reading the reply (3397 r3)', () => {
  test('a number is one value, never across a sentence break; a name keeps its capital', () => {
    expect(echoWordsOf('The value is forty. Two teams met Marco.')).toEqual([
      'the',
      'value',
      'is',
      '40',
      '2',
      'teams',
      'met',
      'Marco',
    ]);
    expect(echoWordsOf('One hundred and twenty five, 2.5 and 1,000 at 10:30.')).toEqual([
      '125',
      '2.5',
      'and',
      '1000',
      'at',
      '10:30',
    ]);
    expect(echoWordsOf('It was two point five, not 2.5 degrees.')).toEqual([
      'it',
      'was',
      '2.5',
      'not',
      '2.5',
      'degrees',
    ]);
    expect(echoWordsOf('Sea otters. They live near Café Rosa.')).toEqual([
      'Sea',
      'otters',
      'they',
      'live',
      'near',
      'Cafe',
      'Rosa',
    ]);
  });
});

describe('the largest window', () => {
  // Its cost is the perf tier's: tests/perf/contract/echo-cost.test.ts.
  test('a whole window heard back is echo, and the same length of the person’s own words is a person', () => {
    const line = Array.from({ length: ECHO_WORDS_KEPT }, (_, at) => REPLY[(at * 7) % REPLY.length] ?? '');
    expect(verdict(line.join(' '), line)).toBe('echo');
    expect(verdict(line.map((_, at) => `person${at}q`).join(' '), line)).toBe('person');
  });
});

describe('total', () => {
  test('no heard words, no spoken words, nothing but fillers and punctuation', () => {
    expect(verdict('')).toBe('person');
    expect(verdict('...')).toBe('person');
    expect(verdict('um uh')).toBe('person');
    expect(verdict('smallest marine mammals', [])).toBe('person');
  });

  test('more heard words than the reply window could hold is a person', () => {
    const many = Array.from({ length: ECHO_WORDS_KEPT + 1 }, () => 'mammals').join(' ');
    expect(verdict(many)).toBe('person');
  });

  test('a long reply window and long words are handled', () => {
    const reply = Array.from({ length: ECHO_WORDS_KEPT + 30 }, (_, at) => `word${at}`);
    expect(verdict(`${reply.at(-3)} ${reply.at(-2)} ${reply.at(-1)}`, reply)).toBe('echo');
    expect(verdict('a'.repeat(60) + ' ' + 'b'.repeat(60), REPLY)).toBe('person');
  });

  test('the tail is two seconds and the memory a hundred and twenty words', () => {
    expect(ECHO_TAIL_MS).toBe(2_000);
    expect(ECHO_WORDS_KEPT).toBe(120);
  });
});
