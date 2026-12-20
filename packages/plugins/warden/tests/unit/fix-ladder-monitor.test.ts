import { expect, test } from 'bun:test';
import { WardenLivenessMonitor } from '../../daemon/lib/liveness-monitor.ts';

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

test.each(['intended', 'pressed', 'restart-requested', 'stop-requested'] as const)(
  'a cold %s episode survives baseline samples, then ends only on authored work after its last act',
  async phase => {
    let now = Date.parse('2026-12-20T01:00:00Z'),
      modelAt = new Date(now - 600000).toISOString();
    const at = new Date(now - 300000).toISOString();
    const monitor = new WardenLivenessMonitor(
      {
        nowMs: () => now,
        targets: async () => [
          { id: 'f', status: 'running', mode: 'auto', turn: 1, waiting: false, turnState: 'working' },
        ],
        sample: async () => ({ paneHash: 'same', transcriptHash: 'same', model: { at: modelAt } }),
      },
      30,
    );
    const interrupted = new Map([['f', { phase, at, lastActAt: at, pressedAt: at, messaged: 'delivered' as const }]]);
    expect(
      (await monitor.tick({ nudgeAllowed: true, interrupted })).some(e => e.kind === 'answered' || e.kind === 'nudge'),
    ).toBe(false);
    now += 30000;
    expect(
      (await monitor.tick({ nudgeAllowed: true, interrupted })).some(e => e.kind === 'answered' || e.kind === 'nudge'),
    ).toBe(false);
    modelAt = new Date(now + 1000).toISOString();
    now += 30000;
    expect((await monitor.tick({ nudgeAllowed: true, interrupted })).map(e => e.kind)).toContain('answered');
  },
);
test.each(['unknown', 'pending', 'delivered', 'not-delivered'] as const)(
  'a restored %s quiet nudge is never resent on a cold baseline; only an exhausted courtesy may Escape',
  async delivery => {
    let now = Date.parse('2026-12-20T01:00:00Z');
    const at = new Date(now - 1000).toISOString();
    const monitor = new WardenLivenessMonitor(
      {
        nowMs: () => now,
        targets: async () => [
          {
            id: 'f',
            status: 'running',
            mode: 'auto',
            turn: 1,
            waiting: false,
            turnState: 'working',
            nudgeAfterSeconds: 1,
            killAfterSeconds: 2,
          },
        ],
        sample: async () => ({ paneHash: 'same', transcriptHash: 'same', model: {} }),
      },
      1,
    );
    const interrupted = new Map([
      ['f', { phase: 'intended' as const, at, lastActAt: at, nudge: { at, delivery, tries: 1 } }],
    ]);
    const events = [];
    for (let i = 0; i < 12; i++) {
      events.push(...(await monitor.tick({ nudgeAllowed: true, interrupted })));
      now += 1000;
    }
    expect(events.some(e => e.kind === 'nudge' || e.kind === 'answered')).toBe(false);
    expect(events.some(e => e.kind === 'interrupt')).toBe(delivery !== 'not-delivered');
  },
);
test('a real new turn after a restored nudge ends its episode without another nudge', async () => {
  let now = Date.parse('2026-12-20T01:00:00Z'),
    turn = 1;
  const at = new Date(now - 60000).toISOString();
  const monitor = new WardenLivenessMonitor(
    {
      nowMs: () => now,
      targets: async () => [{ id: 'f', status: 'running', mode: 'auto', turn, waiting: false }],
      sample: async () => ({ paneHash: 'same', model: {} }),
    },
    30,
  );
  const interrupted = new Map([
    ['f', { phase: 'intended' as const, at, nudge: { at, delivery: 'unknown', tries: 1 } }],
  ]);
  expect((await monitor.tick({ nudgeAllowed: true, interrupted })).some(e => e.kind === 'answered')).toBe(false);
  turn++;
  now += 30000;
  expect((await monitor.tick({ nudgeAllowed: true, interrupted })).map(e => e.kind)).toContain('answered');
});
