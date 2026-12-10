import { describe, expect, it } from 'bun:test';
import { maskedText } from '../../daemon/masked-text.ts';
import { slicedRedaction } from '../support/sliced-redaction.ts';

/**
 * CORE-4c-4: a check's strings (up to 4 MiB, `adapters/probe.ts` MAX_BODY_BYTES) and a project file's args (up to 1 MiB)
 * never hold the main thread. The stand-in Vault spends 120 ns per character (the real keyed matcher on a flood of key
 * prefixes, M: 1 MiB in 98-152 ms synchronously) in ONE block by `text` and in 16 KiB pieces by `textAsync`.
 */
const COST_MS_PER_1000_CHARS = 0.12;
const SECRET = 'hunter2-server-secret';

const timed = async (work: () => Promise<unknown>): Promise<{ maxGap: number; ticks: number }> => {
  let last = performance.now();
  let maxGap = 0;
  let ticks = 0;
  const timer = setInterval(() => {
    const now = performance.now();
    maxGap = Math.max(maxGap, now - last);
    last = now;
    ticks += 1;
  }, 1);
  last = performance.now();
  await work();
  maxGap = Math.max(maxGap, performance.now() - last);
  clearInterval(timer);
  return { maxGap, ticks };
};

describe('a check string and a project-file argument never hold the main thread for long', () => {
  for (const [what, size] of [
    ['a check string', 4 * 1024 * 1024],
    ['a project-file argument', 1024 * 1024],
  ] as const)
    it(`${what} (${size.toLocaleString('en-US')} characters): max gap under 60 ms`, async () => {
      const text = `${SECRET} and words `.repeat(Math.ceil(size / 20)).slice(0, size);
      const redaction = () => slicedRedaction(SECRET, { sync: [], sliced: [] }, COST_MS_PER_1000_CHARS);
      const before = await timed(async () => await redaction().read(scope => scope.text(text)));
      const after = await timed(async () => await maskedText(redaction())(text));
      console.log(
        `${what}: before max gap ${before.maxGap.toFixed(1)} ms; after ${after.maxGap.toFixed(1)} ms (${after.ticks} ticks)`,
      );
      expect(before.maxGap).toBeGreaterThan(60);
      expect(after.ticks).toBeGreaterThan(20);
      expect(after.maxGap).toBeLessThan(60);
    }, 60_000);
});
