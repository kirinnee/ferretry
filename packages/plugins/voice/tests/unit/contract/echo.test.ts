import { describe, expect, test } from 'bun:test';
import { ECHO_TAIL_MS, ECHO_WORDS_KEPT, isEchoOf, wordsOf } from '../../../contract/index.ts';

/** When heard words are only the reply coming back (`contract/echo.ts`). The lines are made up; they keep the SHAPE of real ones. */

const LINE = '…from Vega, which climbs in the north around midnight.';
const LONG_REPLY = wordsOf(
  "The comets seem to come from Vega, which climbs in the north around midnight. I'm checking the clock now, and I'll tell you the answer in a moment.",
);

describe('an echo of the reply', () => {
  test('the first words of a line, cut short, are an echo', () => {
    expect(isEchoOf('From Vega.', wordsOf(LINE))).toBe(true);
  });

  test('a run from the middle of the line is an echo', () => {
    expect(isEchoOf('Which climbs in the north', wordsOf(LINE))).toBe(true);
  });

  test('a recognition slip between two words does not break it', () => {
    expect(isEchoOf('plant parade', wordsOf('the planet parade peaks tonight'))).toBe(true);
  });

  test('a hesitation filler heard inside it is left out', () => {
    expect(isEchoOf('from um Vega', wordsOf(LINE))).toBe(true);
  });

  test('one long word of the reply is an echo', () => {
    expect(isEchoOf('midnight', wordsOf(LINE))).toBe(true);
  });
});

describe('a person is not an echo', () => {
  test('the same two words with a real question of their own added', () => {
    expect(isEchoOf('from vega but where do i look', wordsOf(LINE))).toBe(false);
  });

  test.each([
    [
      'Can you say something?',
      "I can't tell what mm means. Say yes and I'll look up cheap food open near the harbor, or tell me what else you need.",
    ],
    ['Just check the time now and tell me the new answer.', LONG_REPLY.join(' ')],
    [
      "There's uh comet tonight. I want to go see the comet. Should I eat before going?",
      "I'd go for local fish: the harbor stew is in season, and the bakery by the pier is open late.",
    ],
  ])('a real turn from a session: %p', (heard, reply) => {
    expect(isEchoOf(heard, wordsOf(reply))).toBe(false);
  });

  test('a stop word the reply did not say always works', () => {
    expect(isEchoOf('Stop.', wordsOf(LINE))).toBe(false);
    expect(isEchoOf('stop from Vega', wordsOf(LINE))).toBe(false);
  });

  test('a short answer is not an echo even when the reply holds the word', () => {
    expect(isEchoOf('no', wordsOf('There is no moon tonight, so the north is dark.'))).toBe(false);
    expect(isEchoOf('yes', wordsOf('Say yes and I will look.'))).toBe(false);
  });

  test('a lone short word of the reply is not an echo', () => {
    expect(isEchoOf('north', wordsOf(LINE))).toBe(true);
    expect(isEchoOf('east', wordsOf('it rises in the east'))).toBe(false);
  });
});

describe('total', () => {
  test('no heard words, no spoken words, nothing but fillers and punctuation', () => {
    expect(isEchoOf('', wordsOf(LINE))).toBe(false);
    expect(isEchoOf('...', wordsOf(LINE))).toBe(false);
    expect(isEchoOf('um uh', wordsOf(LINE))).toBe(false);
    expect(isEchoOf('From Vega.', [])).toBe(false);
  });

  test('more heard words than the reply window could hold is a person', () => {
    const many = Array.from({ length: ECHO_WORDS_KEPT + 1 }, () => 'climbs').join(' ');
    expect(isEchoOf(many, wordsOf(LINE))).toBe(false);
  });

  test('a long reply window and long words are handled', () => {
    const reply = Array.from({ length: ECHO_WORDS_KEPT + 30 }, (_, at) => `word${at}`);
    expect(isEchoOf(`${reply.at(-3)} ${reply.at(-2)} ${reply.at(-1)}`, reply)).toBe(true);
    expect(isEchoOf('a'.repeat(60) + ' ' + 'b'.repeat(60), wordsOf(LINE))).toBe(false);
  });

  test('the tail is two seconds and the memory a hundred and twenty words', () => {
    expect(ECHO_TAIL_MS).toBe(2_000);
    expect(ECHO_WORDS_KEPT).toBe(120);
  });
});
