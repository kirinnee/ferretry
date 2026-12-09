// The benchmark's FAKE-provider path in PR CI: the real ACP driver, the real throwaway repo and the hidden test, against a
// stand-in agent. No network, no key. The real matrix is `task bench:fyh` with FY_REALWORLD=1 (nightly tier, once A–J merge).
import { expect, test } from 'bun:test';
import { runBench } from '../realworld/bench/main.ts';
import { toMarkdown } from '../realworld/bench/report.ts';

test('all ten fake cells pass the hidden test and the table has a row each', async () => {
  const report = await runBench({ fake: true, baseline: false, env: { PATH: process.env.PATH } });
  expect(report.runs).toHaveLength(10);
  expect(report.runs.every(run => run.pass)).toBe(true);
  expect(report.runs[0]?.usage).toEqual({ input: 1200, output: 340, cached: 800 });
  expect(
    toMarkdown(report)
      .split('\n')
      .filter(line => line.startsWith('| ') && line.includes('/')),
  ).toHaveLength(10);
}, 120_000);

test('a wrong answer is reported as FAIL', async () => {
  const report = await runBench({
    fake: true,
    baseline: false,
    env: { PATH: process.env.PATH, FY_BENCH_FAKE: 'wrong' },
  });
  expect(report.runs.every(run => !run.pass)).toBe(true);
}, 120_000);
