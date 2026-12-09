// The benchmark's FAKE-provider path in PR CI: the REAL `fy acp` agent — `FY_AGENT_MODE=free` and `=strict` — its provider
// adapter, its mode, its bash tool and its journal, against a loopback fake provider. The real throwaway repo and the hidden
// test decide pass/fail. No network, no key. The real matrix is `task bench:fyh` with FY_REALWORLD=1 (opt-in, never CI).
import { describe, expect, test } from 'bun:test';
import { FAKE_CALLS } from '../realworld/bench/fake-provider.ts';
import { runBench } from '../realworld/bench/main.ts';

const sum = (field: 'input' | 'output'): number => FAKE_CALLS.reduce((total, call) => total + call[field], 0);

describe('fake provider, real agent', () => {
  test("every cell, in both modes, solves the task through the agent's own bash tool", async () => {
    const report = await runBench({ fake: true, baseline: false, env: { PATH: process.env.PATH } });
    expect(report.runs).toHaveLength(10);
    expect(report.runs.filter(run => !run.pass).map(run => `${run.id}: ${run.note ?? ''}`)).toEqual([]);
    expect(new Set(report.runs.map(run => run.mode))).toEqual(new Set(['free', 'strict']));
    for (const run of report.runs) {
      // The turn's usage is what the provider counted, summed over the two model calls; one bash call was made.
      expect(run.usage).toEqual({ input: sum('input'), output: sum('output'), cached: 0 });
      expect(run.toolCalls).toBe(1);
      expect(run.costUsd).not.toBeNull();
    }
  }, 240_000);

  test('a wrong answer is reported as FAIL', async () => {
    const report = await runBench({
      fake: true,
      baseline: false,
      env: { PATH: process.env.PATH, FY_BENCH_FAKE: 'wrong' },
    });
    expect(report.runs).toHaveLength(10);
    expect(report.runs.every(run => !run.pass)).toBe(true);
  }, 240_000);
});
