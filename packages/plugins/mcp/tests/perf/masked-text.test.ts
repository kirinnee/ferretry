import { describe, expect, it } from 'bun:test';
import { describeGaps, gapsOf, gapsOfRepeated, holdProblems } from '@ferretry/std/testing/gaps';
import { maskedText } from '../../daemon/masked-text.ts';
import { slicedRedaction } from '../support/sliced-redaction.ts';

/**
 * CORE-4c-4: a check's strings (up to 4 MiB, `adapters/probe.ts` MAX_BODY_BYTES) and a project file's args (up to 1 MiB)
 * never hold the main thread. The stand-in Vault spends 120 ns per character (the real keyed matcher on a flood of key
 * prefixes, M: 1 MiB in 98-152 ms synchronously) in ONE block by `text` and in 16 KiB pieces by `textAsync`.
 */
const COST_MS_PER_1000_CHARS = 0.12;
const SECRET = 'hunter2-server-secret';

describe('a check string and a project-file argument never hold the main thread for long', () => {
  for (const [what, size] of [
    ['a check string', 4 * 1024 * 1024],
    ['a project-file argument', 1024 * 1024],
  ] as const)
    it(`${what} (${size.toLocaleString('en-US')} characters): p99 gap under 60 ms`, async () => {
      const text = `${SECRET} and words `.repeat(Math.ceil(size / 20)).slice(0, size);
      const redaction = () => slicedRedaction(SECRET, { sync: [], sliced: [] }, COST_MS_PER_1000_CHARS);
      const before = await gapsOf(async () => await redaction().read(scope => scope.text(text)));
      const after = await gapsOfRepeated(async () => await maskedText(redaction())(text));
      const beforeWorst = Math.max(...before.gaps);
      console.log(
        `${what}: before worst gap ${beforeWorst.toFixed(1)} ms; after ${describeGaps(after.gaps, 60)} (${after.ticks} ticks, ${after.runs} runs)`,
      );
      expect(beforeWorst).toBeGreaterThan(60);
      expect(after.ticks).toBeGreaterThan(20);
      expect(holdProblems(after.gaps, 60)).toEqual([]);
    }, 60_000);
});
