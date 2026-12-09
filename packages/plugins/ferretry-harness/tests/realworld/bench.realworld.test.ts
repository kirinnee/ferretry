// The benchmark's own proof, on the FAKE-provider path (no network, no key): the matrix, the cost maths, the report,
// the ACP driver against a stand-in agent, and the hidden test's power to say both yes and no.
// The REAL matrix runs through `task bench:fyh` with FY_REALWORLD=1 once PRs A–J are merged.
import { describe, expect, test } from 'bun:test';
import { rm } from 'node:fs/promises';
import { solve } from './bench/fake-agent.ts';
import { fullMatrix, parseRuntimes, select } from './bench/matrix.ts';
import { costOf, readUsage } from './bench/metrics.ts';
import { runBench } from './bench/main.ts';
import { toJson, toMarkdown } from './bench/report.ts';
import { createThrowawayRepo, judge } from './bench/task-repo.ts';

describe('matrix', () => {
  test('is 2 modes × 5 kinds', () => expect(fullMatrix()).toHaveLength(10));
  test('real runs need FY_REALWORLD=1 and a named runtime', () => {
    expect(select({}, false).cells).toHaveLength(0);
    const picked = select({ FY_REALWORLD: '1', FY_BENCH_RUNTIMES: 'deepseek-api=ds, bogus=x' }, false);
    expect(picked.cells.map(c => `${c.mode}/${c.kind}`)).toEqual(['free/deepseek-api', 'strict/deepseek-api']);
    expect(picked.skipped).toHaveLength(8);
    expect(parseRuntimes('a=b').size).toBe(0);
  });
});

describe('metrics', () => {
  test('cost is per million tokens; unknown price is null, not zero', () => {
    const usage = readUsage({ inputTokens: 1_000_000, outputTokens: 100_000, cachedReadTokens: 500_000 });
    expect(costOf(usage, { input: 3, output: 15, cached: 0.3 })).toBeCloseTo(3 + 1.5 + 0.15);
    expect(costOf(usage, undefined)).toBeNull();
    expect(readUsage('junk')).toEqual({ input: 0, output: 0, cached: 0 });
  });
});

describe('judge', () => {
  test('the untouched repo fails the hidden test', async () => {
    const repo = await createThrowawayRepo();
    try {
      expect((await judge(repo)).pass).toBe(false);
    } finally {
      await rm(repo, { recursive: true, force: true });
    }
  });
});

describe('fake-provider path', () => {
  test('all ten cells pass and the table renders', async () => {
    const report = await runBench({
      fake: true,
      baseline: false,
      env: { PATH: process.env.PATH },
      now: () => new Date(0),
    });
    expect(report.runs).toHaveLength(10);
    expect(report.runs.every(run => run.pass)).toBe(true);
    const first = report.runs[0];
    expect(first?.usage).toEqual({ input: 1200, output: 340, cached: 800 });
    expect(first?.toolCalls).toBe(2);
    expect(first?.costUsd).toBeCloseTo((1200 * 3 + 340 * 15 + 800 * 0.3) / 1e6);
    const markdown = toMarkdown(report);
    expect(markdown).toContain('| free/anthropic-api |');
    expect(markdown).toContain('not a measurement');
    expect(JSON.parse(toJson(report)).runs).toHaveLength(10);
  }, 120_000);

  test('a wrong answer is a FAIL, and compactions are counted', async () => {
    const wrong = await runBench({
      fake: true,
      baseline: false,
      env: { PATH: process.env.PATH, FY_BENCH_FAKE: 'wrong' },
    });
    expect(wrong.runs.every(run => !run.pass)).toBe(true);
    const compact = await runBench({
      fake: true,
      baseline: false,
      env: { PATH: process.env.PATH, FY_BENCH_FAKE: 'compact' },
    });
    expect(compact.runs[0]?.compactions).toBe(1);
  }, 120_000);
});

describe('fake agent', () => {
  test('solve passes the hidden test and wrong does not', async () => {
    for (const wrong of [false, true]) {
      const repo = await createThrowawayRepo();
      try {
        solve(repo, wrong);
        expect((await judge(repo)).pass).toBe(!wrong);
      } finally {
        await rm(repo, { recursive: true, force: true });
      }
    }
  });
});
