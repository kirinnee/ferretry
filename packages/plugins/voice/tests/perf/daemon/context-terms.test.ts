import { expect, test } from 'bun:test';
import {
  CONTEXT_MAX_CHARS,
  CONTEXT_MAX_MESSAGES,
  extractTerms,
  repairWithTerms,
} from '../../../daemon/lib/stream/context-terms.ts';

/**
 * CONTEXT TERMS PERF: what repairing a turn from the conversation adds to the end of a turn. The gate caps it at 50 ms; the
 * design target is under 5 ms for a 2000-character context and a 60-word turn, the snapshot's own build included. Correctness is
 * `tests/unit/daemon/context-terms.test.ts`.
 */
/** Names with a letter, not a digit: a term with digits is only repaired when a digit was said. */
const LETTERS = 'abcdefgh';
const context = Array.from({ length: CONTEXT_MAX_MESSAGES }, (_, at) =>
  `Message ${String(at)}: opened packages/plugins/voice/daemon/lib/stream/file${String(at)}-name.ts and ran \`bun test${String(at)}\`, the Quillon${LETTERS.charAt(at)} class, Kokoro${LETTERS.charAt(at)}x, speaker_gate${String(at)} and feat/branch-${String(at)}. `.repeat(
    2,
  ),
).join(' ');
const turn = Array.from(
  { length: 60 },
  (_, at) =>
    ['can', 'you', 'open', 'file one name dot ts', 'and', 'ask', 'quill on', 'about', 'the', 'cocoa row', 'voice'][
      at % 11
    ],
).join(' ');

const median = (run: () => void): number => {
  const times: number[] = [];
  for (let at = 0; at < 60; at += 1) {
    const start = performance.now();
    run();
    times.push(performance.now() - start);
  }
  return [...times].sort((a, b) => a - b)[30] ?? Number.POSITIVE_INFINITY;
};

test('a 2000-character context and a 60-word turn repair in under 5 ms, the snapshot built each time (median of 60)', () => {
  const clipped = context.slice(-CONTEXT_MAX_CHARS * 2);
  expect(median(() => repairWithTerms(turn, extractTerms([clipped])))).toBeLessThan(5);
});

test('repairing alone, from a ready snapshot, is under 2 ms (median of 60)', () => {
  const terms = extractTerms([context]);
  expect(terms.terms.length).toBeGreaterThan(10);
  expect(median(() => repairWithTerms(turn, terms))).toBeLessThan(2);
});

test('a huge turn is read only to the cap and never takes a quarter of a second', () => {
  const terms = extractTerms(['We asked Kokoro about it.']);
  const huge = 'the cocoa row voice and some more everyday words '.repeat(2_000);
  const start = performance.now();
  repairWithTerms(huge, terms);
  expect(performance.now() - start).toBeLessThan(250);
});

test('the 1,150-character path near-match stays under 5 ms (median of 60)', () => {
  const part = 'transcript/context-correction/'.repeat(38);
  const said = `please open ${part}snapshat.ts`;
  const terms = extractTerms([`I opened ${part}snapshot.ts recently.`]);
  // Oversize paths are left alone; their bounded basename remains usable on its own.
  expect(repairWithTerms(said, terms).text).toBe(said);
  expect(repairWithTerms('please open snapshat.ts', terms).text).toBe('please open snapshot.ts');
  expect(median(() => repairWithTerms(said, terms))).toBeLessThan(5);
});

/**
 * Hardest shapes for the repair (round-2 review of PR 3627): 64 look-alike terms and a 700-word turn of near misses, so every
 * word starts runs of up to 8 words and every run is weighed against all 64 terms. Before the work budget these took tens of ms.
 */
const SYLLABLES = Array.from(
  { length: 64 },
  (_, at) => 'bdfghjlmnprtvwxz'.charAt(at % 16) + 'bdfghjlmnprtvwxz'.charAt(Math.floor(at / 16)),
);
const adversarial = (head: string, piece: string, glue: string) => {
  const names = SYLLABLES.map(syllable => `${head.charAt(0).toUpperCase()}${head.slice(1)}${syllable}`);
  const terms = extractTerms([`We asked ${names.join(' and ')} about it.`]);
  const turn = Array.from({ length: 700 }, (_, at) => (glue !== '' && at % 2 === 1 ? glue : piece)).join(' ');
  return { terms, turn };
};
const samples = (run: () => void, count = 30): { median: number; max: number } => {
  run();
  const times: number[] = [];
  for (let at = 0; at < count; at += 1) {
    const start = performance.now();
    run();
    times.push(performance.now() - start);
  }
  times.sort((a, b) => a - b);
  return {
    median: times[Math.floor(count / 2)] ?? Number.POSITIVE_INFINITY,
    max: times.at(-1) ?? Number.POSITIVE_INFINITY,
  };
};

test.each([
  ['kaka', 'kaka', 'k', ''],
  ['sasa', 'sasa', 's', ''],
  ['marks', 'kaka', 'k', 'dot'],
  ['pairs', 'kakaka', 'ka', ''],
  ['sounds', 'sasasa', 'sa', 'ka'],
])('64 look-alike terms and a 700-word turn of near misses repair in under 5 ms (%s)', (name, head, piece, glue) => {
  const { terms, turn } = adversarial(head, piece, glue);
  expect(terms.terms.length).toBe(64);
  const { median, max } = samples(() => repairWithTerms(turn, terms));
  console.info(`context-terms adversarial ${name}: median ${median.toFixed(3)} ms, max ${max.toFixed(3)} ms`);
  expect(median).toBeLessThan(5);
});

test('past its work budget a repair copies the rest of the turn unchanged', () => {
  const { terms } = adversarial('kaka', 'k', '');
  const near = `${'k '.repeat(600)}Kakabd`;
  const out = repairWithTerms(near, terms);
  expect(out.text.endsWith('Kakabd')).toBe(true);
  expect(out.text.length).toBeLessThanOrEqual(near.length);
  // The same near miss at the head of a short turn IS repaired: the budget, not the shape, stopped the long one.
  expect(repairWithTerms('please open kakabd now', terms).text).toBe('please open Kakabd now');
});

/**
 * Round-6 review of PR 3627 (B2): 42 long look-alike terms and a 420-word turn of near matches of their shared stem. Each
 * candidate used to try every stem of `inflected` before the cheap length reject, uncharged: 48 ms for a budget of 5.
 */
const prefix = 'laturme'.repeat(5);
const lookAlikes = Array.from(
  { length: 42 },
  (_, at) => `L${prefix.slice(1)}mouivbjx${'abcdefgh'.charAt(at % 8)}${'hijklmno'.charAt(at >> 3)}`,
);

test('42 long look-alike terms and 420 repeated near matches repair in under 5 ms (median and p95 of warmed runs)', () => {
  const terms = extractTerms([`We use ${lookAlikes.join(' ')} here.`]);
  expect(terms.terms.length).toBe(42);
  const heard = Array.from({ length: 420 }, () => `${prefix}fgz`).join(' ');
  expect(heard.length).toBe(16_379);
  const { median, max } = samples(() => repairWithTerms(heard, terms), 60);
  console.info(`context-terms long look-alikes: median ${median.toFixed(3)} ms, max ${max.toFixed(3)} ms`);
  expect(median).toBeLessThan(5);
  const times: number[] = [];
  for (let at = 0; at < 100; at += 1) {
    const start = performance.now();
    repairWithTerms(heard, terms);
    times.push(performance.now() - start);
  }
  times.sort((a, b) => a - b);
  expect(times[94] ?? Number.POSITIVE_INFINITY).toBeLessThan(5);
});
