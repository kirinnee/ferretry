import { describe, expect, test } from 'bun:test';
import { contextTooPoor, neverHeld, SentBack } from '../../../../daemon/lib/topics/context-cold.ts';

/**
 * Point 112, tried with real words: five made-up contexts that only their writer understands and five a stranger can read. The judge is a
 * program, not a model, so the count is the same every run. A bad one is judged right when it is sent back, a good one when it goes.
 */
const ASKED = {
  type: 'choice' as const,
  title: 'Door colour',
  about: 'A door in a calm colour.',
  need: 'Pick a colour for the shed door.',
  where: 'The door is bare wood.',
};
const item = (context: string, over: object = {}) => ({ ...ASKED, context, ...over });

const BAD: readonly (readonly [string, string])[] = [
  ['one line of shorthand', 'P95 on r3 still over the gate, B did not help.'],
  [
    'points at the chat',
    'As discussed earlier, the second plan is better. See above for the numbers, you know the rest.',
  ],
  ['only numbers and codes', 'F12 waits for PR 4821 and A33 now. C69 has the sha 5de981d2d5 of it.'],
  [
    'short forms nobody told',
    'The WPM gate and the HRQ ledger both pass now. So the BQL lane is open again, and the team can go on from there.',
  ],
  ['repeats the question', 'Pick a colour for the shed door. A door in a calm colour is wanted.'],
];
const GOOD: readonly (readonly [string, string])[] = [
  [
    'the shed',
    'The shed keeps the bikes dry. It got a new roof last week, and the door is bare wood. The door is the last thing that is not finished.',
  ],
  [
    'the shop page',
    'Your shop page shows the opening hours and a map. On phones it takes six seconds to open, and you wanted two. Smaller pictures brought it to three, so only the map is left.',
  ],
  [
    'the backup',
    'Every night the laptop copies its photos to the big disk in the cupboard. Last Tuesday the copy stopped because the disk was full. It comes up now because tonight the copy would stop again.',
  ],
  [
    'the newsletter',
    'The club sends a newsletter on the first of every month. Two members wrote that the pictures do not show on their phones. A fix is ready, and it only needs your word before the next one goes out.',
  ],
  [
    'a number with its meaning',
    'The garden app keeps a list of the plants you water (ticket 4821 holds the old list). Last week it forgot two of them after an update. That is why the plant list needs a decision before the next update.',
  ],
  // Texts a stranger CAN read, that an earlier rule sent back for nothing:
  [
    'a list of points',
    '- The old gate fell in the storm\n- The new one is bare wood\n- The painter comes on Monday and needs a colour',
  ],
  [
    'big numbers',
    'The shop sold 1200000 small stickers last year and 3400000 this year. The printer wants to know if the next order should be bigger. It comes up now because the paper price rises on Monday.',
  ],
  [
    'so that you know',
    'So that you know what it costs: green is 400 more than grey. The painter comes on Monday and needs the colour tonight. The gate stands bare until then.',
  ],
  [
    'capitals before a colon and known short forms',
    'WHAT: the school garden needs a new fence. WHEN: the work starts on Monday. NASA and ESA both sent seeds for the beds, so the fence must be ready before they come.',
  ],
  [
    'this plus a noun',
    'This garden belongs to the school and the children water it. A storm broke the fence last week. The fence needs a colour before the painter comes on Monday.',
  ],
  [
    'as agreed WITH somebody says who',
    'The school pond gets a net, as agreed with the head of the school last week. The net keeps the leaves out and the frogs in. It needs a colour before the painter comes on Monday.',
  ],
  [
    'numbers that are explained',
    'The gate has two open jobs: the frame (task F1234) and the door (task F1235). Both wait for a colour. The painter comes on Monday and needs it before then.',
  ],
];

describe('a long context with runs of spaces and many numbers', () => {
  test('references are read in one pass: the text is judged at once', () => {
    const numbers = Array.from({ length: 25 }, (_, at) => `F${1000 + at}`).join(`${' '.repeat(500)} (task) `);
    const text = `The garden gate is being painted. ${' '.repeat(500)}${numbers}${' '.repeat(500)} The painter comes on Monday and needs a colour.`;
    const started = performance.now();
    const sentence = contextTooPoor(item(text));
    expect(performance.now() - started).toBeLessThan(250);
    expect(sentence).toContain('only by number');
  });
});

describe('a context that somebody with no clue can read', () => {
  test('five poor ones are sent back with a sentence, five good ones go', () => {
    const sentBack = BAD.filter(([, text]) => contextTooPoor(item(text)) !== undefined).length;
    const let_ = GOOD.filter(([, text]) => contextTooPoor(item(text)) === undefined).length;
    expect({ sentBack, let_ }).toEqual({ sentBack: 5, let_: GOOD.length });
    for (const [name, text] of BAD) {
      const sentence = contextTooPoor(item(text));
      expect(sentence, name).toStartWith('context is too thin for somebody who knows nothing of it:');
      expect(sentence, name).toContain('send the same item once more and it goes through');
      expect(sentence?.includes('\n'), name).toBe(false);
    }
  });

  test('each poor one is told what is missing, in its own words', () => {
    const missing = (text: string) => contextTooPoor(item(text)) ?? '';
    expect(missing(BAD[0]![1])).toContain('one short line');
    expect(missing(BAD[1]![1])).toContain('points at something the reader never saw');
    expect(missing(BAD[2]![1])).toContain('only by number or short code');
    expect(missing(BAD[3]![1])).toContain('short forms nobody told them (WPM, HRQ');
    expect(missing(BAD[4]![1])).toContain('says again what the question says');
    expect(
      missing('It stopped working after the last change and nobody knows why yet. The old build still runs well.'),
    ).toContain('begins with "it"');
  });

  test('never held: urgent, a sign-in, a password, a Got it, "Commit it", and what has no context to judge', () => {
    const thin = 'P95 on r3 still over the gate, B did not help.';
    expect(contextTooPoor(item(thin, { urgency: 2 }))).toBeUndefined();
    expect(contextTooPoor(item(thin, { urgency: 1 }))).toBeDefined();
    expect(contextTooPoor(item(thin, { title: 'Password for the shop' }))).toBeUndefined();
    expect(contextTooPoor(item(thin, { need: 'Sign in to the bank page.' }))).toBeUndefined();
    expect(contextTooPoor(item(thin, { type: 'got-it' }))).toBeUndefined();
    expect(contextTooPoor(item(thin, { options: [{ label: 'Commit it' }, { label: 'Leave it' }] }))).toBeUndefined();
    expect(contextTooPoor({ ...ASKED })).toBeUndefined();
    expect(contextTooPoor(item('not-needed'))).toBeUndefined();
    expect(neverHeld({ title: 'x', about: 'y', need: 'z', urgency: 3 })).toBe(true);
    expect(neverHeld({ title: 'x', about: 'y', need: 'z' })).toBe(false);
  });

  test('one time back, then through: a key is new once, and the list stays bounded', () => {
    const back = new SentBack(2);
    expect(back.first('a|one')).toBe(true);
    expect(back.first('a|one')).toBe(false);
    expect(back.first('a|two')).toBe(true);
    expect(back.first('a|three')).toBe(true);
    expect(back.first('a|one')).toBe(true);
  });
});
