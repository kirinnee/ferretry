import { describe, expect, test } from 'bun:test';
import { CALL_WORDS, type CallMeterRow, type CallWord } from '@ferretry/plugin-terminals/contract';
import type { CommandGroup } from '../../../contract/index.ts';
import { emptyRuns } from '../../../daemon/lib/time/calls.ts';
import { finishTree, foldTree, mergeTrees } from '../../../daemon/lib/time/calls-tree.ts';

/** What the pack's command tree sum costs: time is a budget, so it is measured here, not in the unit tier (which only proves the numbers). */
const WORDS: readonly CallWord[] = CALL_WORDS.slice(0, 20);
const GROUPS: readonly CommandGroup[] = ['test', 'typecheck', 'build', 'git'];
interface Ferret {
  readonly runs: ReturnType<typeof emptyRuns>;
  readonly readings: Map<number, CallMeterRow>;
}
const sumOf = (each: Ferret) => foldTree(each.runs, each.readings);

describe('what it costs: 40 ferrets of 1,000 runs each', () => {
  test('the sum, and the longest the loop is held in one step', () => {
    const ferrets = Array.from({ length: 40 }, (_, at): Ferret => {
      const runs = emptyRuns();
      const readings = new Map<number, CallMeterRow>();
      for (let i = 0; i < 1_000; i += 1) {
        const offset = at * 100_000 + i;
        runs.long.push({
          tool: 'Bash',
          group: GROUPS[i % GROUPS.length] as CommandGroup,
          from: offset,
          ms: 5_000 + i,
          failed: false,
          offset,
        });
        readings.set(offset, {
          offset,
          start: 0,
          end: 1,
          cpuMs: 900,
          peakBytes: 1,
          seenMs: 1,
          how: 'seen',
          why: null,
          tree: [
            {
              words: ['direnv', 'bash', 'nix', WORDS[i % 10] as CallWord],
              cpuMs: 100,
              seenMs: 4_000,
              selfMs: 2_000,
              peakBytes: 1_000,
            },
            {
              words: ['direnv', 'bash', WORDS[(i + 3) % 10] as CallWord],
              cpuMs: 50,
              seenMs: 3_000,
              selfMs: 1_000,
              peakBytes: 500,
            },
          ],
          away: false,
        });
      }
      runs.tools.set('Bash', {
        calls: 1_000,
        failed: 0,
        endUnknown: 0,
        known: 1_000,
        sumMs: 0,
        slowestMs: 0,
        buckets: {},
      });
      return { runs, readings };
    });
    const times: number[] = [];
    const timed = <T>(work: () => T): T => {
      const from = performance.now();
      const value = work();
      times.push(performance.now() - from);
      return value;
    };
    const sums = ferrets.map(each => timed(() => sumOf(each)));
    const folding = times.slice();
    const merged = timed(() => mergeTrees(sums));
    const merging = times.at(-1) as number;
    const tree = timed(() => finishTree(merged));
    const finishing = times.at(-1) as number;
    expect(tree.groups.length).toBeGreaterThan(0);
    const total = times.reduce((sum, each) => sum + each, 0);
    const longest = Math.max(...times);
    // the report: one line for the log of the run
    console.log(
      `COST 40 ferrets x 1000 runs: fold ${folding.reduce((a, b) => a + b, 0).toFixed(1)} ms in all (longest one ${Math.max(...folding).toFixed(1)} ms), merge ${merging.toFixed(1)} ms, finish ${finishing.toFixed(1)} ms, all ${total.toFixed(1)} ms, longest hold ${longest.toFixed(1)} ms`,
    );
    expect(longest).toBeLessThan(1_000);
  });
});
