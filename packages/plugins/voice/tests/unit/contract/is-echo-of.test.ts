import { describe, expect, test } from 'bun:test';
import { ECHO_TAIL_MS, ECHO_WORDS_KEPT, isEchoOf, wordsOf } from '../../../contract/index.ts';

/** When heard words are only the reply coming back (`contract/echo.ts`). Every line here is invented. */

const LINE = '…from Cedar Hall, which hosts the chess club every Thursday evening.';
const LONG_REPLY = wordsOf(
  "The games seem to start from Cedar Hall, which hosts the chess club every Thursday evening. I'm checking the calendar now, and I'll tell you the date in a moment.",
);

describe('an echo of the reply', () => {
  test('the first words of a line, cut short, are an echo', () => {
    expect(isEchoOf('From Cedar.', wordsOf(LINE))).toBe(true);
  });

  test('a run from the middle of the line is an echo', () => {
    expect(isEchoOf('Which hosts the chess club', wordsOf(LINE))).toBe(true);
  });

  test('a reply word the recognizer dropped does not break it', () => {
    expect(isEchoOf('hosts chess club', wordsOf(LINE))).toBe(true);
  });

  test('a hesitation filler heard inside it is left out', () => {
    expect(isEchoOf('from um Cedar', wordsOf(LINE))).toBe(true);
  });
});

describe('a person is not an echo', () => {
  test('a near-miss is a correction, never an echo: one letter apart is a different word', () => {
    expect(isEchoOf('ceder planks', wordsOf('the cedar planks dry overnight'))).toBe(false);
    expect(isEchoOf('Send the invite to Mario', wordsOf('Send the invite to Maria, then check your calendar.'))).toBe(
      false,
    );
  });

  test('the same words with a real question of their own added', () => {
    expect(isEchoOf('from cedar but where do i park', wordsOf(LINE))).toBe(false);
  });

  test('one word of their own after an echoed run is enough', () => {
    expect(isEchoOf('close the window now', wordsOf('I will close the window and the door.'))).toBe(false);
  });

  test('a correction with a changed value (review 3378, 1)', () => {
    expect(isEchoOf('Please switch to production', wordsOf('Please switch to staging, then run the tests.'))).toBe(
      false,
    );
    expect(isEchoOf('open port 8081', wordsOf('I will open port 8080 for you.'))).toBe(false);
    expect(isEchoOf('set it to nine', wordsOf('I will set it to none.'))).toBe(false);
  });

  test('a negation of what the reply said', () => {
    expect(isEchoOf("Don't switch to staging", wordsOf('I will switch to staging now.'))).toBe(false);
  });

  test.each(['Continue', 'Continue.', 'Yes', 'No', 'Wait', 'Thursday'])(
    'a standalone command or answer, %p, is never an echo even when the reply holds the word',
    heard => {
      expect(isEchoOf(heard, wordsOf("Say yes or no, wait, or I'll continue on Thursday."))).toBe(false);
    },
  );

  test.each([
    ['Hold on', 'Hold on while I check the build.'],
    ['Stop.', 'I will stop the build, then start it again.'],
    ['stop the build', 'I will stop the build, then start it again.'],
    ['wait for it', 'You can wait for it or leave.'],
  ])('a stop word reaches barge-in even when the reply said it: %p (review 3378, 2)', (heard, reply) => {
    expect(isEchoOf(heard, wordsOf(reply))).toBe(false);
  });

  test.each([
    [
      'Can you read that back?',
      "I can't tell what hmm means. Say yes and I'll look up the bus times from the station, or tell me what else you need.",
    ],
    ['Just check the calendar again and give me the new date.', LONG_REPLY.join(' ')],
    [
      "There's uh tournament tonight. I want to go play in the tournament. Should I practise first?",
      "I'd start with the openings: the club has a beginner table, and the coach is there until nine.",
    ],
  ])('a question of the person’s own: %p', (heard, reply) => {
    expect(isEchoOf(heard, wordsOf(reply))).toBe(false);
  });
});

describe('total', () => {
  test('no heard words, no spoken words, nothing but fillers and punctuation', () => {
    expect(isEchoOf('', wordsOf(LINE))).toBe(false);
    expect(isEchoOf('...', wordsOf(LINE))).toBe(false);
    expect(isEchoOf('um uh', wordsOf(LINE))).toBe(false);
    expect(isEchoOf('From Cedar.', [])).toBe(false);
  });

  test('more heard words than the reply window could hold is a person', () => {
    const many = Array.from({ length: ECHO_WORDS_KEPT + 1 }, () => 'hosts').join(' ');
    expect(isEchoOf(many, wordsOf(LINE))).toBe(false);
  });

  test('a long reply window and long words are handled', () => {
    const reply = Array.from({ length: ECHO_WORDS_KEPT + 30 }, (_, at) => `word${at}`);
    expect(isEchoOf(`${reply.at(-3)} ${reply.at(-2)} ${reply.at(-1)}`, reply)).toBe(true);
    expect(isEchoOf(`${reply[0]} ${reply[1]}`, reply)).toBe(false);
    expect(isEchoOf('a'.repeat(60) + ' ' + 'b'.repeat(60), wordsOf(LINE))).toBe(false);
  });

  test('the tail is two seconds and the memory a hundred and twenty words', () => {
    expect(ECHO_TAIL_MS).toBe(2_000);
    expect(ECHO_WORDS_KEPT).toBe(120);
  });
});
