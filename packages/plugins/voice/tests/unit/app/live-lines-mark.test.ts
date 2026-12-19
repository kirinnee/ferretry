import { describe, expect, test } from 'bun:test';
import { createLiveLines } from '../../../app/lib/voice-mode/live-lines.ts';
import { fitSpeakText, STREAM_SAMPLE_RATE } from '../../../contract/index.ts';

/**
 * The reading mark of a line the stream cut into several pieces: each piece's word positions are its own, so the mark must add
 * the piece's start in the whole line, or it jumps back to the top when the next piece plays.
 */

const WORD_MS = 100;

/** A line of `count` words, single-spaced, so it is cut by the stream exactly where `fitSpeakText` says. */
const lineOf = (count: number): string => Array.from({ length: count }, (_, index) => `word${index % 10}`).join(' ');

const setup = (text: string) => {
  let nextId = 0;
  let tick: (() => void) | undefined;
  const marks: ({ text: string; charEnd: number } | null)[] = [];
  const at = { id: 0, samples: 0 };
  const lines = createLiveLines({
    stream: () => ({
      speak: whole =>
        fitSpeakText(whole).map(piece => {
          const id = nextId;
          nextId += 1;
          return { id, text: piece };
        }),
      drop: () => undefined,
      interrupt: () => undefined,
      hush: () => undefined,
    }),
    replyState: () => 'ready',
    player: { remainingMs: () => 1000, position: () => ({ id: at.id, samples: at.samples }) },
    onMark: mark => void marks.push(mark),
    every: fn => {
      tick = fn;
      return () => undefined;
    },
  });
  expect(lines.say({ id: 'a', text, kind: 'first' }, () => undefined)).toBe(true);
  const pieces = fitSpeakText(text);
  for (const [id, piece] of pieces.entries()) {
    lines.onWords({
      id,
      offset: 0,
      text: piece,
      wordsMs: [...piece.matchAll(/\S+/gu)].map((_, index) => index * WORD_MS),
    });
  }
  /** Plays piece `id` up to word `word` (0-based) and lets the drain check publish the mark. */
  const play = (id: number, word: number): void => {
    at.id = id;
    at.samples = Math.round(((word * WORD_MS + 1) / 1000) * STREAM_SAMPLE_RATE);
    tick?.();
  };
  return { pieces, marks, play };
};

/** Where the word `index` of the whole line ends in it. */
const wordEnd = (text: string, index: number): number => {
  const word = [...text.matchAll(/\S+/gu)][index];
  return (word?.index ?? 0) + (word?.[0].length ?? 0);
};

describe('the reading mark across the pieces of a long line', () => {
  test('a line long enough for three pieces: the mark only moves forward, onto the right characters', () => {
    const text = lineOf(480);
    const { pieces, marks, play } = setup(text);
    expect(pieces.length).toBe(3);
    const counts = pieces.map(piece => piece.split(' ').length);
    let before = 0;
    for (const [id, count] of counts.entries()) {
      for (const word of [0, Math.floor(count / 2), count - 1]) {
        play(id, word);
        const last = marks.at(-1);
        expect(last?.text).toBe(text);
        expect(last?.charEnd).toBe(wordEnd(text, before + word));
      }
      before += count;
    }
    const ends = marks.flatMap(mark => (mark === null ? [] : [mark.charEnd]));
    expect(ends.length).toBeGreaterThan(6);
    expect(ends).toEqual([...ends].sort((a, b) => a - b));
    expect(ends.at(-1)).toBe(text.length);
  });

  test('a short line is one piece and its marks are unchanged', () => {
    const text = 'Fix the build now';
    const { pieces, marks, play } = setup(text);
    expect(pieces).toEqual([text]);
    play(0, 0);
    play(0, 2);
    expect(marks).toEqual([
      { text, charEnd: 3 },
      { text, charEnd: 13 },
    ]);
  });
});
