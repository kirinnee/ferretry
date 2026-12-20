import { describe, expect, test } from 'bun:test';
import { callProblems, P90_CALLS, P99_CALLS, timeCallsSync } from '@ferretry/std/testing/gaps';
import { CONFIG_FILE_MAX_BYTES, CONFIG_TOO_LARGE } from '@ferretry/std/yaml';
import { parseProgressFile } from '../../../cli/lib/board-progress.ts';
import { parseTaskPatch } from '../../../cli/lib/task-patch.ts';
import { readPatchText } from '../../../cli/lib/patch-document.ts';

// `fy task patch` and `fy task progress --file` read a file or stdin the person (or the ferret running the command)
// names, with no size cap of the CLI's own. They read through the shared bounded reader (`@ferretry/std/yaml`), so a
// hostile document is refused in one fixed sentence and the command finishes at once. A real patch is a few fields,
// each at most 64 KiB, so the 256 KiB cap does not touch one. One hostile text of each shape, through THIS plugin's own
// entry points (`readPatchText`, `parseTaskPatch`, `parseProgressFile`).

const FAST_MS = 2000;

// Each entry point is timed many times and judged as a percentile: a p99 of 101 calls, a p90 of 11 where one refusal
// costs about 100 ms (the 128 KiB string aliased 18 000 times).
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

const HOSTILE: Readonly<Record<string, { readonly text: () => string; readonly sentence: string }>> = {
  'a patch over the size cap': { text: () => '#'.repeat(CONFIG_FILE_MAX_BYTES + 1), sentence: CONFIG_TOO_LARGE },
  'an alias bomb (nested anchors)': {
    text: laughs,
    sentence: 'the aliases (*name) in this file expand too far to read',
  },
  'a 128 KiB string aliased 18 000 times': {
    text: () => `s: &s ${'x'.repeat(128 * 1024)}\nl: [${'*s, '.repeat(18_000)}*s]\n`,
    sentence: 'the aliases (*name) in this file expand too far to read',
  },
  'a flood of % directive lines': {
    text: () => '%\n'.repeat(131_072),
    sentence: 'a % directive line is not one YAML knows',
  },
};

const refusal = (work: () => unknown): string => {
  try {
    work();
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  return '';
};

describe('board cli: a hostile patch document is refused in a fixed sentence, promptly', () => {
  for (const [shape, { text, sentence }] of Object.entries(HOSTILE)) {
    test(`board readPatchText, ${shape}`, () => {
      const hostile = text();
      const { durations, last: read } = timeCallsSync(() => readPatchText(hostile, 'p.yaml'), callsFor(shape));
      expect(callProblems(durations, FAST_MS)).toEqual([]);
      expect(read.ok).toBe(false);
      expect(!read.ok && read.problem).toContain(`p.yaml cannot be read:\n  `);
      expect(!read.ok && read.problem).toContain(sentence);
    });

    test(`board parseCardPatch (fy task patch), ${shape}`, () => {
      const hostile = text();
      const { durations, last: result } = timeCallsSync(() => parseTaskPatch(hostile, 'p.yaml'), callsFor(shape));
      expect(callProblems(durations, FAST_MS)).toEqual([]);
      expect(result.ok).toBe(false);
      expect(!result.ok && result.problems.join('\n')).toContain(sentence);
    });

    test(`board parseProgressFile (fy task progress --file), ${shape}`, () => {
      const hostile = text();
      const { durations, last: said } = timeCallsSync(
        () => refusal(() => parseProgressFile(hostile, 'p.yaml')),
        callsFor(shape),
      );
      expect(callProblems(durations, FAST_MS)).toEqual([]);
      expect(said).toContain(sentence);
    });
  }
});
