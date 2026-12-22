import { expect, test } from 'bun:test';
import { WardenLivenessMonitor, type LivenessTarget } from '../../daemon/lib/liveness-monitor.ts';
import { liveGate } from '../../daemon/lib/stuck-gate.ts';
import feature from '../../daemon/features/024-three-checks.feature.ts';

const NOW = Date.parse('2026-12-20T01:00:00Z');
const target: LivenessTarget = { id: 'f', status: 'running', mode: 'auto', turn: 1, waiting: false };

test('grace hooks reach the monitor through the new feature port', () => {
  const seen: string[] = [];
  const served = feature.register({
    late: { liveness: { compacted: (id: string, phase: string) => seen.push(`${id}:${phase}`) } },
  } as never);
  served.port.compacted('f', 'start');
  served.port.compacted('f', 'done');
  expect(seen).toEqual(['f:start', 'f:done']);
});

test('compaction refuses Escape and stop, while parent resume words may be queued', async () => {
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
      {
        episode: new Date(NOW - 1000).toISOString(),
        at: new Date(NOW - 1000).toISOString(),
        launch: 'L1',
        phase: 'pressed',
      },
    );
    expect(reason).toBe(act === 'message' ? undefined : 'it is compacting its conversation');
  }
});

test.each(['browser', 'unreadable'] as const)(
  '%s holds preserve parent nudge and frozen timing without hold reads',
  async kind => {
    const run = async (held: boolean) => {
      let now = NOW,
        reads = 0;
      const monitor = new WardenLivenessMonitor(
        {
          targets: async () => [{ ...target, nudgeAfterSeconds: 60, killAfterSeconds: 120 }],
          sample: async () => ({ paneHash: 'same', transcriptHash: 'same', subprocessAlive: false }),
          ownerHold: async () => {
            reads++;
            if (kind === 'unreadable' && held) throw Error('Terminals unavailable');
            return held ? 'browser page open' : undefined;
          },
          nowMs: () => now,
        },
        30,
      );
      monitor.launched('f');
      const events: string[] = [];
      for (let i = 0; i < 30; i++) {
        for (const event of await monitor.tick({ nudgeAllowed: true })) events.push(`${event.kind}:${now - NOW}`);
        now += 30000;
      }
      expect(reads).toBe(0);
      return events;
    };
    const parent = await run(false);
    expect(parent).toContain('nudge:180000');
    expect(parent.some(e => e.startsWith('frozen:'))).toBe(true);
    expect(await run(true)).toEqual(parent);
  },
);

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
  expect(() => subsystem.compacted('f', 'done')).not.toThrow();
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
  expect(monitor.inGrace('f')).toBe(false);
  expect(monitor.ledger('f')).toEqual({});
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
  expect(monitor.inGrace('f')).toBe(false);
});
