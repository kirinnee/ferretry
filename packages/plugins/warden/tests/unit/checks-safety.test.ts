import { expect, test } from 'bun:test';
import { WardenLivenessMonitor, type LivenessTarget } from '../../daemon/lib/liveness-monitor.ts';
import type { LivenessSample } from '../../daemon/lib/liveness.ts';
import { liveGate } from '../../daemon/lib/stuck-gate.ts';
import feature from '../../daemon/features/024-three-checks.feature.ts';

const NOW = Date.parse('2026-12-20T01:00:00Z');
const target: LivenessTarget = { id: 'f', status: 'running', mode: 'auto', turn: 1, waiting: false };

test('grace hooks reach the monitor through the new feature port', () => {
  const seen: string[] = [];
  const served = feature.register({ late: { liveness: { compacted: (id: string) => seen.push(id) } } } as never);
  served.port.compacted('f');
  expect(seen).toEqual(['f']);
});

test('compaction refuses every ladder act, even a stop planned before it began', async () => {
  for (const act of ['interrupt', 'message', 'stop'] as const) {
    const reason = await liveGate(
      {
        ferret: async () => ({ state: 'working', mode: 'auto', waiting: false, finished: false }),
        prompt: async () => ({ turnState: 'working' }),
        ownerHold: async () => undefined,
        launch: async () => 'L1',
        launchedSince: () => false,
        fresh: async () => undefined,
        nowMs: () => NOW,
        compacting: () => true,
      },
      'f',
      act,
      { at: new Date(NOW - 1000).toISOString(), launch: 'L1', phase: 'pressed' },
    );
    expect(reason).toBe('it is compacting its conversation');
  }
});

test.each(['held', 'unreadable'] as const)('%s stays protected throughout a quiet hour', async kind => {
  let now = NOW;
  const monitor = new WardenLivenessMonitor(
    {
      targets: async () => [{ ...target, waiting: false }],
      sample: async () => ({ paneHash: 'same', transcriptHash: 'same', subprocessAlive: false }),
      ownerHold: async () => {
        if (kind === 'unreadable') throw new Error('no read');
        return kind === 'held' ? 'held' : undefined;
      },
      nowMs: () => now,
    },
    30,
  );
  const events = [];
  for (let i = 0; i < 120; i++) {
    events.push(...(await monitor.tick({ nudgeAllowed: true })));
    now += 30000;
  }
  expect(events).toEqual([]);
});

test('a learned fast pace cannot shorten a configured frozen wait', async () => {
  let now = NOW,
    transcript = 'first';
  const monitor = new WardenLivenessMonitor(
    {
      targets: async () => [{ ...target, killAfterSeconds: 1800 }],
      sample: async (): Promise<LivenessSample> => ({ paneHash: 'same', transcriptHash: transcript }),
      nowMs: () => now,
    },
    30,
  );
  for (let i = 0; i <= 6; i++) {
    transcript = `t${i}`;
    await monitor.tick({ nudgeAllowed: true });
    now += 30000;
  }
  expect(monitor.checks('f').progress.hungAfterSeconds).toBe(600);
  const events: string[] = [];
  for (let i = 7; i <= 67; i++) {
    for (const e of await monitor.tick({ nudgeAllowed: true })) events.push(`${i}:${e.kind}`);
    now += 30000;
  }
  expect(events).toEqual(['16:nudge', '67:frozen']);
});

test('pace and grace are forgotten when a ferret leaves the watched fleet', async () => {
  let now = NOW,
    present = true,
    hash = 'first';
  const monitor = new WardenLivenessMonitor(
    {
      targets: async () => (present ? [target] : []),
      sample: async () => ({ paneHash: 'same', transcriptHash: hash }),
      nowMs: () => now,
    },
    30,
  );
  monitor.launched('f');
  for (let i = 0; i < 7; i++) {
    hash = `t${i}`;
    await monitor.tick({ nudgeAllowed: true });
    now += 30000;
  }
  expect(monitor.checks('f').progress.hungAfterSeconds).toBe(600);
  present = false;
  await monitor.tick({ nudgeAllowed: true });
  expect(monitor.checks('f').progress.hungAfterSeconds).toBeUndefined();
  expect(monitor.checks('f').started.state).toBe('not-started');
});

test('renewed sign-in/compaction grace is wired onto the internal subsystem port', async () => {
  const { createWardenSubsystem } = await import('../../daemon/subsystem.ts');
  const { FakeFerrets } = await import('@ferretry/core-ferrets/contract/testing');
  const { fakeConversation } = await import('@ferretry/plugin-conversation/contract/testing');
  const { wardenAsks } = await import('../support/asks.ts');
  const { fakeKernel, wardenConfig } = await import('../support/kernel.ts');
  const fake = fakeKernel({ config: wardenConfig() });
  const subsystem = createWardenSubsystem({
    kernel: fake.kernel,
    ferrets: new FakeFerrets(),
    conversation: fakeConversation(),
    asks: wardenAsks().asks,
    usage: () => undefined,
    board: () => undefined,
  });
  expect(() => subsystem.compacted('f')).not.toThrow();
});

test('a failed sample leaves no invented progress in the three checks', async () => {
  const monitor = new WardenLivenessMonitor(
    {
      targets: async () => [target],
      sample: async () => {
        throw new Error('unreadable transcript');
      },
      nowMs: () => NOW,
    },
    30,
  );
  expect(await monitor.tick({ nudgeAllowed: true })).toEqual([]);
  expect(monitor.checks('f').progress).toEqual({ hung: false });
});

test('an unreadable queued-nudge receipt cannot advance the ladder', async () => {
  let now = NOW;
  const monitor = new WardenLivenessMonitor(
    {
      targets: async () => [target],
      sample: async () => ({ paneHash: 'same', transcriptHash: 'same', model: {} }),
      receipt: async () => {
        throw new Error('receipt unreadable');
      },
      nowMs: () => now,
    },
    30,
  );
  for (let tick = 0; tick <= 10; tick++) {
    await monitor.tick({ nudgeAllowed: true });
    now += 30000;
  }
  monitor.nudgeSent('f', 'queued', false);
  const events = [];
  for (let tick = 11; tick <= 40; tick++) {
    events.push(...(await monitor.tick({ nudgeAllowed: true, interrupted: new Map() })));
    now += 30000;
  }
  expect(events.some(event => event.kind === 'interrupt')).toBe(false);
  expect(monitor.ladderStep('f')).toBeUndefined();
  expect(monitor.checks('f').started.state).toBe('not-started');
});
