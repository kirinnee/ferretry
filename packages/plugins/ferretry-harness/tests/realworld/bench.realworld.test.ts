// The benchmark's realworld-tier file runs on the FAKE-provider path ONLY: the real `fy acp` agent in both modes against a
// loopback fake provider (no network, no key, no spend). The REAL matrix is never a test: it runs through `task bench:fyh`
// with FY_REALWORLD=1 and named runtimes (PLAN §2, PR Z). The harness's own proof is tests/unit/bench-harness.test.ts.
import { describe, expect, test } from 'bun:test';
import { runBench } from './bench/main.ts';
import { toMarkdown } from './bench/report.ts';

const NO_REAL_RUN = { PATH: process.env.PATH } as const;

describe('fake-provider path (real agent, both modes)', () => {
  test('the real matrix never starts without FY_REALWORLD=1', async () => {
    const report = await runBench({ fake: false, baseline: true, env: { ...NO_REAL_RUN } });
    expect(report.runs).toHaveLength(0);
    expect(report.skipped).toHaveLength(10);
  });

  test('every cell passes the hidden test and the table has a row each', async () => {
    const report = await runBench({ fake: true, baseline: false, env: { ...NO_REAL_RUN }, now: () => new Date(0) });
    expect(report.runs.map(run => run.id)).toHaveLength(10);
    expect(report.runs.filter(run => !run.pass).map(run => `${run.id}: ${run.note ?? ''}`)).toEqual([]);
    expect(
      toMarkdown(report)
        .split('\n')
        .filter(line => line.startsWith('| ') && line.includes('/')),
    ).toHaveLength(10);
  }, 240_000);
});
