import { expect, test } from 'bun:test';
import { WardenLivenessMonitor } from '../../daemon/lib/liveness-monitor.ts';

test('only an outright failed nudge gets another attempt, after ten seconds, and a launch clears it', async () => {
  let now = Date.parse('2026-12-20T01:00:00Z');
  let present = true;
  const monitor = new WardenLivenessMonitor(
    {
      nowMs: () => now,
      targets: async () =>
        present ? [{ id: 'f', status: 'running', mode: 'auto', turn: 1, waiting: false, nudgeAfterSeconds: 1 }] : [],
      sample: async () => ({ paneHash: 'same', transcriptHash: 'same' }),
    },
    1,
  );
  await monitor.tick({ nudgeAllowed: true });
  for (let i = 0; i < 2; i++) {
    now += 1000;
    await monitor.tick({ nudgeAllowed: true });
  }
  now += 1000;
  expect((await monitor.tick({ nudgeAllowed: true })).map(e => e.kind)).toEqual(['nudge']);
  monitor.nudgeSent('f', undefined, false);
  now += 1000;
  expect(await monitor.tick({ nudgeAllowed: true })).toEqual([]);
  for (let i = 0; i < 9; i++) {
    now += 1000;
    const kinds = (await monitor.tick({ nudgeAllowed: true })).map(e => e.kind);
    expect(kinds).toEqual(i === 8 ? ['nudge'] : []);
  }
  monitor.nudgeSent('f', undefined, false);
  monitor.launched('f');
  now += 1000;
  expect(await monitor.tick({ nudgeAllowed: true })).toEqual([]);
  present = false;
  await monitor.tick({ nudgeAllowed: true });
  expect(monitor.ledger('f')).toBeUndefined();
});

test('a look that finishes late cannot supply the last quiet interval before a stop', async () => {
  let now = Date.parse('2026-12-20T01:00:00Z'),
    mono = 1000,
    slow = false;
  const pressedAt = new Date(now).toISOString();
  const monitor = new WardenLivenessMonitor(
    {
      nowMs: () => now,
      monotonicMs: () => mono,
      targets: async () => [
        { id: 'f', status: 'running', mode: 'auto', turn: 1, waiting: false, turnState: 'working' },
      ],
      sample: async () => {
        if (slow) {
          now += 120000;
          mono += 120000;
        }
        return { paneHash: 'same', transcriptHash: 'same', model: {} };
      },
    },
    30,
  );
  const interrupted = new Map([['f', { phase: 'pressed' as const, pressedAt, messaged: 'delivered' as const }]]);
  for (let i = 0; i < 10; i++) {
    await monitor.tick({ nudgeAllowed: true, interrupted });
    now += 30000;
    mono += 30000;
  }
  slow = true;
  const events = await monitor.tick({ nudgeAllowed: true, interrupted });
  expect(events.some(event => event.kind === 'unanswered')).toBe(false);
});
