import { describe, expect, it } from 'bun:test';
import { asksMergedGreen } from '../../../daemon/lib/work/github-moves.ts';

/**
 * THE BUILT CHECK READER'S BOUND (3492 round 12). `asksMergedGreen` runs inside the watcher's write on every tick, in the one daemon
 * process, so a stored spec (at most 32 KiB) may not hold the event loop for long. micromark resolves emphasis marks in quadratic time
 * (30 KiB of `*a` took 3-4 s) and parses a line of nested containers in tens of seconds, so the reader answers those from the raw
 * text without a parse; what it still parses it parses once (it remembers the verdict). The bound is the owner's 200 ms for the
 * hostile shapes it refuses unparsed, and a second for the worst spec it still parses (the cap's own limit).
 */
const REFUSED_BUDGET_MS = 200;
const PARSED_BUDGET_MS = 1000;
const head = '## Built check\nmerged green\n\n## Notes\n';

const timed = (spec: string): { readonly took: number; readonly again: number; readonly answer: boolean } => {
  const started = performance.now();
  const answer = asksMergedGreen(spec);
  const took = performance.now() - started;
  const next = performance.now();
  asksMergedGreen(spec);
  return { took, again: performance.now() - next, answer };
};

describe('the Built check reader stays inside the event-loop budget', () => {
  it.each([
    ['30 KiB of emphasis marks', `${head}${'*a'.repeat(15_000)}`],
    ['30 KiB of underscores', `${head}${'_a'.repeat(15_000)}`],
    ['30 KiB of nested quotes', `${head}${'> '.repeat(15_000)}x`],
    ['30 KiB of nested bullets on one line', `${head}${'- '.repeat(15_000)}x`],
    ['30 KiB of nested numbered items on one line', `${head}${'1. '.repeat(10_000)}x`],
    ['30 KiB of quotes holding bullets', `${head}${'> - '.repeat(7_500)}x`],
  ])('should refuse %s in under 200 ms, and answer again from memory', (name, spec) => {
    const { took, again, answer } = timed(spec);
    console.log(
      `GATE ${name}: ${took.toFixed(1)} ms, again ${again.toFixed(2)} ms (limit ${String(REFUSED_BUDGET_MS)})`,
    );
    expect(answer).toBe(false);
    expect(took).toBeLessThan(REFUSED_BUDGET_MS);
    expect(again).toBeLessThan(REFUSED_BUDGET_MS);
  });

  it.each([
    ['bullets 16 deep on every line', `${head}${`${'- '.repeat(16)}x\n`.repeat(450)}`],
    ['numbered items 16 deep on every line', `${head}${`${'1. '.repeat(16)}x\n`.repeat(450)}`],
    ['1,000 emphasis marks in one paragraph', `${head}${'*a '.repeat(1_000)}`],
  ])('should read %s in under a second', (name, spec) => {
    const { took } = timed(spec);
    console.log(`GATE ${name}: ${took.toFixed(1)} ms (limit ${String(PARSED_BUDGET_MS)})`);
    expect(took).toBeLessThan(PARSED_BUDGET_MS);
  });
});
