import { expect, test } from 'bun:test';
import { WardenLivenessMonitor, type InterruptWatch } from '../../daemon/lib/liveness-monitor.ts';
const NOW = Date.parse('2026-12-20T01:00:00Z');
const iso = (at: number) => new Date(at).toISOString();
test('C: model text from before the resume words finished is not an answer to those words', async () => {
  let now = NOW,
    modelAt = iso(NOW - 500);
  const monitor = new WardenLivenessMonitor(
    {
      nowMs: () => now,
      monotonicMs: () => now - NOW,
      targets: async () => [
        { id: 'f', status: 'running', mode: 'auto', turn: 1, waiting: false, turnState: 'working' },
      ],
      sample: async () => ({ paneHash: 'same', model: { at: modelAt } }),
    },
    30,
  );
  const interrupted = new Map<string, InterruptWatch>([
    [
      'f',
      { phase: 'pressed', at: iso(NOW - 2000), lastActAt: iso(NOW), pressedAt: iso(NOW - 1000), messaged: 'delivered' },
    ],
  ]);
  expect((await monitor.tick({ nudgeAllowed: true, interrupted })).some(event => event.kind === 'answered')).toBe(
    false,
  );
  now += 30000;
  modelAt = iso(now - 1);
  expect((await monitor.tick({ nudgeAllowed: true, interrupted })).some(event => event.kind === 'answered')).toBe(true);
});

test.each(['pressed', 'resume-requested'] as const)(
  'C: a turn opened by Warden words alone does not answer a %s episode; later model work does',
  async phase => {
    let now = NOW,
      turn = 1,
      modelAt = iso(NOW - 600000);
    const at = iso(NOW - 300000),
      lastActAt = iso(NOW);
    const monitor = new WardenLivenessMonitor(
      {
        nowMs: () => now,
        monotonicMs: () => now - NOW,
        targets: async () => [{ id: 'f', status: 'running', mode: 'auto', turn, waiting: false, turnState: 'working' }],
        sample: async () => ({ paneHash: 'same', transcriptHash: 'same', model: { at: modelAt } }),
      },
      30,
    );
    const interrupted = new Map<string, InterruptWatch>([
      ['f', { phase, at, lastActAt, pressedAt: lastActAt, messaged: 'delivered' }],
    ]);
    await monitor.tick({ nudgeAllowed: true, interrupted });
    turn++;
    now += 30000;
    expect((await monitor.tick({ nudgeAllowed: true, interrupted })).some(event => event.kind === 'answered')).toBe(
      false,
    );
    modelAt = iso(now + 1000);
    now += 30000;
    expect((await monitor.tick({ nudgeAllowed: true, interrupted })).some(event => event.kind === 'answered')).toBe(
      true,
    );
  },
);
test('D: a second nudge re-anchors silence and earns its own later frozen proof', async () => {
  let now = NOW;
  const at = iso(NOW);
  const monitor = new WardenLivenessMonitor(
    {
      nowMs: () => now,
      monotonicMs: () => now - NOW,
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
  const interrupted = new Map<string, InterruptWatch>([
    ['f', { phase: 'intended', at, lastActAt: at, nudge: { at, tries: 1, delivery: 'not-delivered' } }],
  ]);
  for (let i = 0; i < 8; i++) {
    await monitor.tick({ nudgeAllowed: true, interrupted });
    now += 1000;
  }
  const second = iso(now);
  interrupted.set('f', {
    phase: 'intended',
    at,
    lastActAt: second,
    nudge: { at: second, tries: 2, delivery: 'delivered' },
  });
  const events = [];
  for (let i = 0; i < 10; i++) {
    events.push(...(await monitor.tick({ nudgeAllowed: true, interrupted })));
    now += 1000;
  }
  expect(events.some(event => event.kind === 'interrupt')).toBe(true);
  expect(events.some(event => event.kind === 'answered')).toBe(false);
});

test('A: discarding an earlier episode clears its silence proof and earns a fresh courtesy nudge', async () => {
  let now = NOW;
  const monitor = new WardenLivenessMonitor(
    {
      nowMs: () => now,
      monotonicMs: () => now - NOW,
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
  const interrupted = new Map<string, InterruptWatch>([
    ['f', { phase: 'pressed', at: iso(NOW - 3000), pressedAt: iso(NOW - 3000), messaged: 'delivered' }],
  ]);
  for (let i = 0; i < 5; i++) {
    await monitor.tick({ nudgeAllowed: true, interrupted });
    now += 1000;
  }
  interrupted.clear();
  const events = [];
  for (let i = 0; i < 5; i++) {
    events.push(...(await monitor.tick({ nudgeAllowed: true, interrupted })));
    now += 1000;
  }
  expect(events.some(event => event.kind === 'nudge')).toBe(true);
  expect(events.some(event => event.kind === 'interrupt' || event.kind === 'unanswered')).toBe(false);
});
