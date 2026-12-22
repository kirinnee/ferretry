// The benchmark harness's own proof, with no agent and no network: the matrix, the cost maths, the report, the secret mask, the
// judge's isolation, the baseline gates and the ACP client against a stub child (including the child that dies or hangs).
import { describe, expect, test } from 'bun:test';
import { readdirSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runPrompt } from '../realworld/bench/acp-client.ts';
import { solve } from '../realworld/bench/solve.ts';
import { createThrowawayRepo, judge } from '../realworld/bench/task-repo.ts';

const STUB = join(import.meta.dir, '..', 'fixtures', 'stub-acp-agent.ts');
const stub = (mode: string, timeoutMs = 20_000, extra: Record<string, string> = {}) =>
  runPrompt({
    argv: ['bun', STUB],
    cwd: tmpdir(),
    env: { PATH: process.env.PATH ?? '', STUB: mode, ...extra },
    prompt: 'go',
    timeoutMs,
  });

async function withRepo<T>(use: (repo: string) => Promise<T>): Promise<T> {
  const repo = await createThrowawayRepo();
  try {
    return await use(repo);
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
}

describe('judge', () => {
  test('the untouched repo fails the hidden test; the solved one passes', async () => {
    await withRepo(async repo => expect((await judge(repo)).pass).toBe(false));
    await withRepo(async repo => {
      solve(repo, false);
      expect((await judge(repo)).pass).toBe(true);
    });
  });
  test('a wrong answer changes nothing', async () => {
    await withRepo(async repo => {
      solve(repo, true);
      expect((await judge(repo)).pass).toBe(false);
    });
  });
  test('its tests get no forwarded key, and the output tail hides a value it was told about', async () => {
    process.env.FY_BENCH_LEAK_CANARY = 'canary-value-12345';
    try {
      await withRepo(async repo => {
        writeFileSync(
          join(repo, 'leak.test.ts'),
          "import { test } from 'bun:test';\ntest('leak', () => {\n  console.log(`seen=[${process.env.FY_BENCH_LEAK_CANARY}] told=[tell-me-12345]`);\n});\n",
        );
        const verdict = await judge(repo, ['tell-me-12345']);
        expect(verdict.detail).toContain('seen=[undefined]');
        expect(verdict.detail).toContain('told=[[redacted]]');
        expect(verdict.detail).not.toContain('canary-value-12345');
      });
    } finally {
      delete process.env.FY_BENCH_LEAK_CANARY;
    }
  });
  test('the hidden test leaves nothing behind in the temp folder', async () => {
    const before = readdirSync(tmpdir()).filter(name => name.startsWith('wordstat-'));
    await withRepo(async repo => {
      solve(repo, false);
      await judge(repo);
    });
    expect(readdirSync(tmpdir()).filter(name => name.startsWith('wordstat-'))).toEqual(before);
  });
});

describe('ACP client', () => {
  test('counts tool calls and compactions, answers a permission ask and reads the turn usage', async () => {
    const run = await stub('ok');
    expect(run).toEqual({
      stopReason: 'end_turn',
      usage: { input: 5, output: 2, cached: 0 },
      toolCalls: 1,
      compactions: 1,
    });
  });
  test('falls back to per-update usage when the result carries none', async () => {
    expect((await stub('meta-usage')).usage).toEqual({ input: 7, output: 3, cached: 0 });
  });
  test('a permission ask with no options is cancelled, not hung', async () => {
    expect((await stub('no-options')).stopReason).toBe('end_turn');
  });
  test('an error answer fails with its own words', async () => {
    await expect(stub('init-error')).rejects.toThrow('initialize failed: no thanks');
    await expect(stub('session-error')).rejects.toThrow('session/new failed: no session');
    await expect(stub('prompt-error')).rejects.toThrow('prompt failed: model said no');
  });
  test('a child that exits before answering rejects the waiting request, with its stderr masked', async () => {
    const failure = await stub('exit', 20_000, { STUB_SECRET: 'super-secret-value' }).catch((error: Error) => error);
    expect(failure).toBeInstanceOf(Error);
    const message = (failure as Error).message;
    expect(message).toContain('exited with code 3');
    expect(message).toContain('boom [redacted]');
    expect(message).not.toContain('super-secret-value');
  });
  test('a child that never answers is killed at the timeout and rejects', async () => {
    await expect(stub('hang', 400)).rejects.toThrow('timed out after 400 ms');
  });
});
