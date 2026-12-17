import { describe, expect, test } from 'bun:test';
import { CONFIG_FILE_MAX_BYTES } from '@ferretry/std/yaml';
import { callProblems, P90_CALLS, P99_CALLS, timeCallsSync } from '@ferretry/std/testing/gaps';
import { readVoiceCleanup, withVoiceCleanup } from '../../../../app/lib/stt/voice-cleanup.ts';

// Dictation cleanup reads the `voice.yaml` text the daemon serves in the person's own browser, on every machine view.
// It reads through the shared bounded reader (`@ferretry/std/yaml`), so a planted file answers "no cleanup settings"
// at once instead of stalling the tab. One hostile text of each shape, through THIS app's own entry points
// (`readVoiceCleanup`, `withVoiceCleanup`). The voice schema is strict, so no alias-bearing text can ALSO be a valid
// voice file: those answers are `null` for that reason too, and what these two shapes pin here is that the answer is
// prompt. The size cap is the shape only the shared reader decides, and the reader's own tests prove the rest.

const FAST_MS = 2000;
// A flood of bare `%` lines parses in about a second when its guard is gone, so the flood shape is held to a tighter
// bound: with the guard it answers in a few milliseconds.
const FLOOD_FAST_MS = 250;
const boundFor = (shape: string): number => (shape.includes('% directive') ? FLOOD_FAST_MS : FAST_MS);
// Each call is timed many times and judged as a percentile (a p99 of 101 calls; a p90 of 11 where one refusal costs about
// 100 ms: the 128 KiB string aliased 18 000 times).
const callsFor = (shape: string): number => (shape.includes('aliased 18 000') ? P90_CALLS : P99_CALLS);

/** A nest of anchors, each aliasing the previous ten times: a million nodes from six short lines. */
const laughs = (): string => {
  const names = ['a', 'b', 'c', 'd', 'e', 'f'];
  return names
    .map((name, index) => {
      const previous = names[index - 1];
      const items = previous === undefined ? 'x' : `*${previous}`;
      return `${name}: &${name} [${Array.from({ length: 10 }, () => items).join(', ')}]`;
    })
    .join('\n');
};

const HOSTILE: Readonly<Record<string, () => string>> = {
  'a text over the size cap': () => '#'.repeat(CONFIG_FILE_MAX_BYTES + 1),
  'an alias bomb (nested anchors)': laughs,
  'a 128 KiB string aliased 18 000 times': () => `s: &s ${'x'.repeat(128 * 1024)}\nl: [${'*s, '.repeat(18_000)}*s]\n`,
  'a flood of % directive lines': () => '%\n'.repeat(131_072),
};

describe('voice app: dictation cleanup refuses a hostile voice.yaml, and answers promptly', () => {
  for (const [shape, text] of Object.entries(HOSTILE)) {
    test(`voice readVoiceCleanup, ${shape}`, () => {
      const hostile = text();
      const { durations, last } = timeCallsSync(() => readVoiceCleanup(hostile), callsFor(shape));
      expect(last).toBeNull();
      expect(callProblems(durations, boundFor(shape))).toEqual([]);
    });

    test(`voice withVoiceCleanup, ${shape}`, () => {
      const hostile = text();
      const { durations, last } = timeCallsSync(() => withVoiceCleanup(hostile, { style: 'fix' }), callsFor(shape));
      expect(last).toBeNull();
      expect(callProblems(durations, boundFor(shape))).toEqual([]);
    });
  }
});
