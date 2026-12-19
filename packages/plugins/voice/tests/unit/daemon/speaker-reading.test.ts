import { describe, expect, test } from 'bun:test';
import type { HeardWord } from '../../../contract/index.ts';
import {
  callerEndMs,
  labelOf,
  readTurn,
  resolved,
  type ScoredWindow,
  type WindowLabel,
} from '../../../daemon/lib/speaker/reading.ts';

/** Windows of 1.5 s every 0.75 s, with these labels (an `unsure` one scores 0.35). */
const row = (labels: readonly WindowLabel[], scores: Partial<Record<number, number>> = {}): ScoredWindow[] =>
  labels.map((label, index) => ({
    startMs: index * 750,
    endMs: index * 750 + 1_500,
    label,
    score: scores[index] ?? (label === 'me' ? 0.7 : label === 'other' ? 0.1 : 0.35),
  }));

const word = (text: string, startMs: number, endMs = startMs + 300): HeardWord => ({
  text,
  startMs,
  lastMs: startMs,
  endMs,
});

describe('window labels', () => {
  test('me at 0.40, other under 0.36, unsure between', () => {
    expect(labelOf(0.4)).toBe('me');
    expect(labelOf(0.39)).toBe('unsure');
    expect(labelOf(0.36)).toBe('unsure');
    expect(labelOf(0.35)).toBe('other');
  });

  test('an unsure run takes its neighbours: me wins when it touches one', () => {
    expect(resolved(row(['me', 'unsure', 'other']))).toEqual(['me', 'me', 'other']);
    expect(resolved(row(['other', 'unsure', 'unsure', 'me']))).toEqual(['other', 'me', 'me', 'me']);
    expect(resolved(row(['other', 'unsure', 'other']))).toEqual(['other', 'other', 'other']);
    expect(resolved(row(['unsure', 'other']))).toEqual(['other', 'other']);
  });

  test('windows with no neighbour but unsure ones are decided at the lone bar', () => {
    expect(resolved(row(['unsure', 'unsure'], { 0: 0.36, 1: 0.31 }))).toEqual(['me', 'other']);
  });
});

describe("where the caller's voice ends", () => {
  test("nothing to cut while the newest window is the caller's or unsure", () => {
    expect(callerEndMs(row(['me', 'me']))).toBeUndefined();
    expect(callerEndMs(row(['me', 'unsure']))).toBeUndefined();
    expect(callerEndMs([])).toBeUndefined();
  });

  test('an other window at the end ends the voice at the last window that was not other', () => {
    expect(callerEndMs(row(['me', 'me', 'other']))).toBe(2_250);
    expect(callerEndMs(row(['me', 'unsure', 'other', 'other']))).toBe(2_250);
  });

  test('a turn whose windows are all another voice ends at once, at 0', () => {
    expect(callerEndMs(row(['other']))).toBe(0);
    expect(callerEndMs(row(['other', 'other']))).toBe(0);
  });
});

describe('the words of a turn', () => {
  const total = 6_000;

  test('a turn that is all the caller keeps everything; one with none has nothing of the caller', () => {
    expect(readTurn(row(['me', 'me', 'me']), total, [word('a', 0)])).toMatchObject({ hasMe: true, allMe: true });
    expect(readTurn(row(['other', 'other']), total, [word('a', 0)])).toEqual({ hasMe: false, allMe: false });
    expect(readTurn([], total, undefined)).toEqual({ hasMe: false, allMe: false });
  });

  test("only the words that fall in the caller's stretches are kept", () => {
    // 5 windows: the caller's first three, then another voice. Centres 750, 1500, 2250, 3000, 3750: the stretch of the third
    // window ends at 2625, so a word at 3.2 s is the other voice's.
    const words = [
      word('please', 200),
      word('check', 1_000),
      word('the', 2_000),
      word('build', 3_200),
      word('now', 4_500),
    ];
    const read = readTurn(row(['me', 'me', 'me', 'other', 'other']), total, words);
    expect(read.hasMe).toBe(true);
    expect(read.allMe).toBe(false);
    expect(read.kept?.map(each => each.text)).toEqual(['please', 'check', 'the']);
  });

  test("the other voice first, the caller after: the caller's words are the ones kept", () => {
    const words = [word('buy', 200), word('now', 900), word('please', 4_000), word('check', 4_800)];
    const read = readTurn(row(['other', 'other', 'unsure', 'me', 'me', 'me']), total, words);
    expect(read.kept?.map(each => each.text)).toEqual(['please', 'check']);
  });

  test('a turn left with no words of the caller has no caller', () => {
    const read = readTurn(row(['me', 'other', 'other', 'other']), 4_000, [word('buy', 3_000), word('now', 3_500)]);
    expect(read).toMatchObject({ hasMe: false, kept: [] });
  });

  test('without word times the turn goes to the voice that holds most of it', () => {
    expect(readTurn(row(['me', 'me', 'me', 'other']), 3_750, undefined)).toMatchObject({ hasMe: true, allMe: true });
    expect(readTurn(row(['me', 'other', 'other', 'other']), 3_750, undefined)).toMatchObject({ hasMe: false });
    expect(readTurn(row(['me', 'other']), 2_250, [])).toMatchObject({ hasMe: true });
  });
});
