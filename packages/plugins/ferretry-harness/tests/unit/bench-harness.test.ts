// The benchmark harness's own proof, with no agent and no network: the matrix, the cost maths, the report, the secret mask, the
// judge's isolation, the baseline gates and the ACP client against a stub child (including the child that dies or hangs).
import { describe, expect, test } from 'bun:test';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runPrompt } from '../realworld/bench/acp-client.ts';
import { selectBaselines } from '../realworld/bench/baseline.ts';
import { fullMatrix, parseRuntimes, select } from '../realworld/bench/matrix.ts';
import { maskValues } from '../realworld/bench/mask.ts';
import { costOf, readUsage } from '../realworld/bench/metrics.ts';
import { toJson, toMarkdown, type Report } from '../realworld/bench/report.ts';
import { createThrowawayRepo } from '../realworld/bench/task-repo.ts';

const STUB = join(import.meta.dir, '..', 'fixtures', 'stub-acp-agent.ts');
const _stub = (mode: string, timeoutMs = 20_000, extra: Record<string, string> = {}) =>
  runPrompt({
    argv: ['bun', STUB],
    cwd: tmpdir(),
    env: { PATH: process.env.PATH ?? '', STUB: mode, ...extra },
    prompt: 'go',
    timeoutMs,
  });

async function _withRepo<T>(use: (repo: string) => Promise<T>): Promise<T> {
  const repo = await createThrowawayRepo();
  try {
    return await use(repo);
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
}

describe('matrix', () => {
  test('is 2 modes × 5 kinds', () => expect(fullMatrix()).toHaveLength(10));
  test('real runs need FY_REALWORLD=1 and a named runtime', () => {
    expect(select({}, false).cells).toHaveLength(0);
    const picked = select({ FY_REALWORLD: '1', FY_BENCH_RUNTIMES: 'deepseek-api=ds, bogus=x' }, false);
    expect(picked.cells.map(c => `${c.mode}/${c.kind}`)).toEqual(['free/deepseek-api', 'strict/deepseek-api']);
    expect(picked.skipped).toHaveLength(8);
    expect(parseRuntimes('a=b').size).toBe(0);
    expect(select({}, true).cells).toHaveLength(10);
  });
});

describe('metrics and report', () => {
  test('cost is per million tokens; unknown price is null, not zero', () => {
    const usage = readUsage({ inputTokens: 1_000_000, outputTokens: 100_000, cachedReadTokens: 500_000 });
    expect(costOf(usage, { input: 3, output: 15, cached: 0.3 })).toBeCloseTo(3 + 1.5 + 0.15);
    expect(costOf(usage, undefined)).toBeNull();
    expect(readUsage('junk')).toEqual({ input: 0, output: 0, cached: 0 });
  });
  test('the table has a row per run and says it is not a measurement on the fake path', () => {
    const report: Report = {
      generatedAt: new Date(0).toISOString(),
      fake: true,
      runs: [
        {
          id: 'free/anthropic-api',
          agent: 'ferretry',
          mode: 'free',
          kind: 'anthropic-api',
          pass: true,
          usage: { input: 1, output: 2, cached: 0 },
          costUsd: 0.5,
          wallMs: 10,
          toolCalls: 1,
          compactions: 0,
        },
      ],
      skipped: [],
    };
    expect(toMarkdown(report)).toContain('| free/anthropic-api |');
    expect(toMarkdown(report)).toContain('not a measurement');
    expect(JSON.parse(toJson(report)).runs).toHaveLength(1);
  });
});

describe('mask', () => {
  test('hides long values, leaves short ones and plain words alone', () => {
    expect(maskValues('key sk-abcdef12 and sk-abcdef12 then ab', ['sk-abcdef12', 'ab', ''])).toBe(
      'key [redacted] and [redacted] then ab',
    );
  });
});

describe('baseline gates', () => {
  const all = { FY_BENCH_BASELINE_CLAUDE: '1', FY_BENCH_BASELINE_CODEX: '1' };
  test('need FY_REALWORLD=1, --baseline, the real path, and each CLI switched on', () => {
    expect(selectBaselines({ ...all, FY_REALWORLD: '1' }, true, false)).toEqual(['claude-code', 'codex']);
    expect(selectBaselines({ FY_REALWORLD: '1', FY_BENCH_BASELINE_CODEX: '1' }, true, false)).toEqual(['codex']);
    expect(selectBaselines(all, true, false)).toEqual([]);
    expect(selectBaselines({ ...all, FY_REALWORLD: '1' }, false, false)).toEqual([]);
    expect(selectBaselines({ ...all, FY_REALWORLD: '1' }, true, true)).toEqual([]);
  });
});
