import { describe, expect, test } from 'bun:test';
import { sourceAdvice, sourceProblem } from '../../daemon/lib/source-checks.ts';

/**
 * The speed half of the source checks (the correctness half is `tests/unit/service.test.ts`, `build-check.test.ts`): they run
 * on the daemon's main loop on every save, so a hostile folder must cost milliseconds, never minutes. The pattern they replaced
 * took 2.4 s on 40 000 characters (quadratic backtracking, about 25 minutes at 1 MiB).
 */
const encode = (text: string): Uint8Array => new TextEncoder().encode(text);
const folder = (entries: Readonly<Record<string, string>>): ReadonlyMap<string, Uint8Array> =>
  new Map(Object.entries(entries).map(([path, text]) => [path, encode(text)]));
let slices = 0;
const pause = async (): Promise<void> => {
  slices += 1;
};

describe('the source checks are linear and capped', () => {
  test('a 1 MiB line of the shape that took the old pattern minutes is refused in well under 200 ms', async () => {
    const hostile = folder({ 'manifest.ts': 'x', 'app/index.ts': `type:'${'\\'.repeat(1_048_576)}` });
    const started = performance.now();
    const refusal = await sourceProblem(hostile, pause);
    const elapsed = performance.now() - started;
    expect(refusal).toContain('longer than 2000 characters');
    expect(elapsed).toBeLessThan(200);
  });

  test('the largest folder the review lets through, made of the worst short lines, is checked in slices of a few milliseconds', async () => {
    // 8 MiB (the folder limit) in files of 1 MiB, each line just under the cap: the slowest pass over text is the advice's.
    const lines: Readonly<Record<string, string>> = {
      imports: "import x from './a.ts'; ".repeat(80),
      type: "type:'abc' ".repeat(180),
      spaces: `import${' '.repeat(1990)}`,
      escapes: "a = { type: 'x\\\\y', with: { type: 'ts' } }; import('./a');".repeat(35),
    };
    for (const [name, line] of Object.entries(lines)) {
      const text = `${line.slice(0, 1990)}\n`.repeat(Math.floor((1024 * 1024) / 1991));
      const entries = Object.fromEntries(Array.from({ length: 8 }, (_, index) => [`f${String(index)}.ts`, text]));
      const files = folder({ 'manifest.ts': 'x', ...entries });
      slices = 0;
      const started = performance.now();
      const problem = await sourceProblem(files, pause);
      const advice = await sourceAdvice(files, pause);
      const elapsed = performance.now() - started;
      expect(problem, name).toBeUndefined();
      expect(advice.length, name).toBeLessThanOrEqual(20);
      // Whole folder: well under a second even on a loaded machine; and the loop was given back many times on the way.
      expect(elapsed, name).toBeLessThan(1500);
      expect(slices, name).toBeGreaterThan(20);
    }
  });
});
