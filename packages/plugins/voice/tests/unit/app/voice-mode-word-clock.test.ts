import { describe, expect, test } from 'bun:test';
import { createWordClock } from '../../../app/lib/voice-mode/word-clock.ts';

const SAMPLES_PER_MS = 16;

describe('the reply word clock', () => {
  test('says nothing without a place, for an unknown line, or when nothing was timed', () => {
    const clock = createWordClock();
    expect(clock.at(undefined)).toBeUndefined();
    expect(clock.at({ id: 0, samples: 0 })).toBeUndefined();
  });

  test('names the sounding word by its place in the reply, across lines', () => {
    const clock = createWordClock();
    clock.add({ id: 0, offset: 0, text: 'Fix the', wordsMs: [0, 200] });
    clock.add({ id: 1, offset: 0, text: 'build now', wordsMs: [0, 300] });
    expect(clock.at({ id: 0, samples: 250 * SAMPLES_PER_MS })).toEqual({ key: '0:1', words: ['the'], first: 1 });
    expect(clock.at({ id: 1, samples: 350 * SAMPLES_PER_MS })).toEqual({ key: '1:1', words: ['now'], first: 3 });
  });

  test('a piece sent again counts once', () => {
    const clock = createWordClock();
    const piece = { id: 0, offset: 0, text: 'Fix the', wordsMs: [0, 200] };
    clock.add(piece);
    clock.add(piece);
    clock.add({ id: 1, offset: 0, text: 'build', wordsMs: [0] });
    expect(clock.at({ id: 1, samples: 0 })).toEqual({ key: '1:0', words: ['build'], first: 2 });
  });
});
