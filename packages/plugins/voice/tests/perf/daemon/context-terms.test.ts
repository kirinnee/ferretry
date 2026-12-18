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
const context = Array.from({ length: CONTEXT_MAX_MESSAGES }, (_, at) =>
  `Message ${String(at)}: opened packages/plugins/voice/daemon/lib/stream/file${String(at)}-name.ts and ran \`bun test${String(at)}\`, the Quillon${String(at)} class, Kokoro${String(at)}x, speaker_gate${String(at)} and feat/branch-${String(at)}. `.repeat(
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
