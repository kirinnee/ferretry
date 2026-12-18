import { describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { claudeSignalCommand } from '../../../daemon/lib/harness/signal-hook.ts';
import { fakeDaemon, runHook } from '../../support/signal-hook.ts';

/**
 * The speed half of the report hook (its correctness is `tests/unit/harness/signal-hook.test.ts`): a daemon that is down,
 * restarting or silent must never slow the harness, because Claude waits for a hook to return before it goes on.
 */
const TOKEN = 'fys_test-token-not-a-real-credential';
const BUDGET_MS = 1000;

async function timed(command: string, env: Record<string, string>) {
  const started = performance.now();
  const result = await runHook(command, env);
  return { ...result, took: performance.now() - started };
}

describe('the report hook never holds the harness up', () => {
  test('it returns at once when the daemon is down or its socket is dead', async () => {
    const home = await mkdtemp(join(tmpdir(), 'fyhook-'));
    try {
      const gone = await timed(claudeSignalCommand('turn-done'), { FY_HOME: home, FY_SESSION_TOKEN: TOKEN });
      await Bun.$`mkdir -p ${join(home, 'run')}`.quiet();
      await Bun.write(join(home, 'run', 'fyd.sock'), '');
      const dead = await timed(claudeSignalCommand('turn-done'), { FY_HOME: home, FY_SESSION_TOKEN: TOKEN });

      expect([gone.code, dead.code]).toEqual([0, 0]);
      expect(gone.took).toBeLessThan(BUDGET_MS);
      expect(dead.took).toBeLessThan(BUDGET_MS);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  test('it returns at once even when the daemon accepts the call and never answers', async () => {
    const home = await mkdtemp(join(tmpdir(), 'fyhook-'));
    const daemon = await fakeDaemon(home, () => new Promise<Response>(() => undefined));
    try {
      const result = await timed(claudeSignalCommand('turn-done'), { FY_HOME: home, FY_SESSION_TOKEN: TOKEN });

      expect(result.code).toBe(0);
      expect(result.took).toBeLessThan(BUDGET_MS);
    } finally {
      daemon.stop();
      await rm(home, { recursive: true, force: true });
    }
  });

  test('it returns at once when the daemon answers', async () => {
    const home = await mkdtemp(join(tmpdir(), 'fyhook-'));
    const daemon = await fakeDaemon(home);
    try {
      const result = await timed(claudeSignalCommand('turn-done'), { FY_HOME: home, FY_SESSION_TOKEN: TOKEN });

      expect(result.code).toBe(0);
      expect(result.took).toBeLessThan(BUDGET_MS);
    } finally {
      daemon.stop();
      await rm(home, { recursive: true, force: true });
    }
  });
});
