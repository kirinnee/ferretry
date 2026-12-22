import { expect, test } from 'bun:test';
import type { RunnerHandle, RunSpec } from '@ferretry/core-ferrets/contract';
import { emptyChildEnvironment, fenced, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { TmuxRunner } from '../../../../daemon/adapters/tmux/tmux-runner.ts';
import { ConsoleWatch, PANE_STOP_CLAIM_MS } from '../../../../daemon/lib/session/console/console-watch.ts';

function world(stall: string, stale = false, existing = false) {
  let now = 0;
  const watch = new ConsoleWatch(() => now);
  const guard = watch.claimForStop('fern')!;
  const effects: string[] = [];
  let opened = false;
  const pause = async (point: string) => {
    if (point !== stall) return;
    await Promise.resolve();
    now += PANE_STOP_CLAIM_MS;
    await watch.use('fern', async () => {
      opened = true;
    });
  };
  const runner = new TmuxRunner({
    tmux: {
      execute: async args => {
        await pause(args[0]!);
        if (args[0] === 'kill-session' || args[0] === 'send-keys') effects.push(args[0]);
        if (args[0] === 'display-message')
          return { code: 0, stdout: `%1|4242|0|fy-${stale ? 'other' : 'fern'}|1\n`, stderr: '' };
        if (args[0] === 'has-session')
          return { code: existing || stale ? 0 : 1, stdout: '', stderr: "can't find session" };
        if (args[0] === 'list-panes') return { code: 0, stdout: '1\n', stderr: '' };
        return { code: 0, stdout: 'on\nPATH TERM\n', stderr: '' };
      },
    },
    spawn: {
      run: async () => {
        effects.push('spawn');
        return { exitCode: 0, signal: null, stdout: '%2|4243', stderr: '' };
      },
      runBytes: async () => {
        throw new Error('unused');
      },
      start: () => {
        throw new Error('unused');
      },
    },
    scopes: {
      recordScope: async () => await pause('scope'),
      scopeOf: async () => {
        await pause('processes');
        return undefined;
      },
    },
    // Enumeration passes through scopeOf even when no process is discovered.
    processes: {
      protectedPids: async () => [],
      startOf: async () => undefined,
      tree: async () => ({ kind: 'read', rows: [] }),
      signal: () => {},
    },
    socketPath: '/fixture/tmux.sock',
    politeGraceMs: 0,
    now: () => '2026-12-21T00:00:00.000Z' as never,
    instantOf: () => '2026-12-21T00:00:00.000Z' as never,
  });
  const spec: RunSpec = {
    ferret: ferretId('fern'),
    command: ['harness'],
    cwd: fenced('/work'),
    env: emptyChildEnvironment(),
    paneGuard: guard,
  };
  return { runner, effects, guard, spec, opened: () => opened };
}

for (const stale of [false, true]) {
  for (const how of ['now', 'polite'] as const) {
    for (const stall of ['display-message', 'processes']) {
      test(`expiry during ${stall}, ${stale ? 'by-name' : 'own pane'} ${how}: Console enters before any late kill or keys`, async () => {
        const w = world(stall, stale);
        await expect(w.runner.stop('%1' as RunnerHandle, how, ferretId('fern'), w.guard)).rejects.toThrow(
          'claim expired',
        );
        expect(w.opened()).toBe(true);
        expect(w.effects).toEqual([]);
      });
    }
  }
}

for (const stall of ['has-session', 'list-panes', 'start-server', 'scope']) {
  test(`expiry during launch ${stall} refuses all late replacement pane effects`, async () => {
    const w = world(stall, false, stall === 'list-panes');
    expect((await w.runner.start(w.spec)).ok).toBe(false);
    expect(w.opened()).toBe(true);
    expect(w.effects).toEqual([]);
  });
}

test('an unexpired guard permits the stop and the replacement', async () => {
  const w = world('never');
  await w.runner.stop('%1' as RunnerHandle, 'now', ferretId('fern'), w.guard);
  expect((await w.runner.start(w.spec)).ok).toBe(true);
  expect(w.effects).toEqual(['kill-session', 'spawn']);
});

for (const phase of ['SIGTERM', 'SIGKILL'] as const) {
  test(`expiry during final ${phase} process proof refuses that signal after Console entry`, async () => {
    const { endDoomed } = await import('../../../../daemon/adapters/tmux/session-tree-end.ts');
    let now = 0;
    const watch = new ConsoleWatch(() => now);
    const guard = watch.claimForStop('fern')!;
    const signals: string[] = [];
    let proofs = 0;
    const at = phase === 'SIGTERM' ? 2 : 4;
    await expect(
      endDoomed(
        {
          protectedPids: async () => [],
          startOf: async () => {
            if (++proofs === at) {
              now += PANE_STOP_CLAIM_MS;
              await watch.use('fern', async () => {});
            }
            return 1;
          },
          tree: async () => ({ kind: 'read', rows: [] }),
          signal: (_pid, signal) => {
            signals.push(signal);
          },
        },
        [{ pid: 4242, start: 1 }],
        'fy-fern',
        async () => {},
        { stepMs: 0, pollMs: 1 },
        guard,
      ),
    ).rejects.toThrow('claim expired');
    expect(signals).toEqual(phase === 'SIGTERM' ? [] : ['SIGTERM']);
  });
}
