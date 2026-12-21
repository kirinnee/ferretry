import { expect, test } from 'bun:test';
import { WardenLivenessMonitor, type LivenessTarget, type InterruptWatch } from '../../daemon/lib/liveness-monitor.ts';
import { WardenStuckLadder } from '../../daemon/lib/stuck-ladder.ts';
import { liveGate } from '../../daemon/lib/stuck-gate.ts';
import { DEFAULT_WARDEN_CONFIG } from '../../contract/wire.ts';
import type { WardenRuntimeState } from '../../daemon/lib/state.ts';
const NOW = Date.parse('2026-12-20T01:00:00Z'),
  iso = (n: number) => new Date(n).toISOString();
const target: LivenessTarget = { id: 'f', status: 'running', turn: 1, mode: 'auto', waiting: false };
function graceWorld() {
  const w = { now: NOW, mono: 1000, model: NOW - 1000, hash: 'same', present: true };
  const monitor = new WardenLivenessMonitor(
    {
      targets: async () => (w.present ? [target] : []),
      sample: async () => ({ paneHash: 'same', transcriptHash: w.hash, model: { at: iso(w.model) } }),
      nowMs: () => w.now,
      monotonicMs: () => w.mono,
    },
    30,
  );
  const advance = (ms: number) => {
    w.now += ms;
    w.mono += ms;
  };
  return { w, monitor, advance };
}
test('all bounded owner-hold reads start together and six open episodes behind slow reads are still judged', async () => {
  let now = NOW,
    mono = 1000;
  const targets = Array.from({ length: 6 }, (_, i) => ({ ...target, id: `f${i}`, nudgeAfterSeconds: 60 }));
  let started = 0,
    release = () => {};
  let barrier = new Promise<void>(r => {
    release = r;
  });
  const monitor = new WardenLivenessMonitor(
    {
      targets: async () => targets,
      sample: async () => ({ paneHash: 'same', transcriptHash: 'same' }),
      ownerHold: async () => {
        started++;
        const wall = now,
          clock = mono;
        await barrier;
        now = Math.max(now, wall + 5000);
        mono = Math.max(mono, clock + 5000);
        return undefined;
      },
      nowMs: () => now,
      monotonicMs: () => mono,
    },
    30,
  );
  monitor.arm();
  const interrupted = new Map<string, InterruptWatch>(targets.map(t => [t.id, { phase: 'intended' }]));
  const looking = monitor.tick({ nudgeAllowed: true, interrupted });
  for (let i = 0; i < 30; i++) await Promise.resolve();
  const simultaneous = started;
  release();
  await looking;
  expect(simultaneous).toBe(6);
  barrier = Promise.resolve();
  const events = [];
  for (let i = 0; i < 6; i++) {
    now += 25000;
    mono += 25000;
    events.push(...(await monitor.tick({ nudgeAllowed: true, interrupted })));
  }
  expect(events.some(e => e.sessionId === 'f5' && e.kind === 'nudge')).toBe(true);
  expect(monitor.stalled()).toBe(false);
});
test('repeated incomplete looks report a stalled monitor even when a screen was readable', async () => {
  let now = NOW,
    mono = 1000;
  const monitor = new WardenLivenessMonitor(
    {
      targets: async () => [target],
      sample: async () => {
        now += 30000;
        mono += 30000;
        return { paneHash: 'same', transcriptHash: 'same' };
      },
      nowMs: () => now,
      monotonicMs: () => mono,
    },
    30,
  );
  monitor.arm();
  for (let i = 0; i < 6; i++) {
    await monitor.tick({ nudgeAllowed: true });
    now += 30000;
    mono += 30000;
  }
  expect(monitor.stalled()).toBe(true);
  expect(monitor.watching('f')).toBe(false);
});
test.each(['launch', 'compaction'] as const)(
  '%s grace ends on monotonic time after the wall clock is set back',
  kind => {
    const { w, monitor } = graceWorld();
    if (kind === 'launch') monitor.launched('f');
    else monitor.compacted('f', 'start');
    expect(monitor.inGrace('f')).toBe(true);
    w.now -= 3600000;
    w.mono += kind === 'launch' ? 180001 : 600001;
    expect(monitor.inGrace('f')).toBe(false);
    expect(monitor.isCompacting('f')).toBe(false);
  },
);
test('compaction-start stays open until done, capped at ten minutes, then done leaves two minutes', () => {
  const { monitor, advance } = graceWorld();
  monitor.compacted('f', 'start');
  advance(300000);
  expect(monitor.isCompacting('f')).toBe(true);
  monitor.compacted('f', 'done');
  advance(119999);
  expect(monitor.isCompacting('f')).toBe(true);
  advance(1);
  expect(monitor.isCompacting('f')).toBe(false);
  const t = graceWorld();
  t.monitor.compacted('f', 'start');
  t.advance(599999);
  expect(t.monitor.isCompacting('f')).toBe(true);
  t.advance(1);
  expect(t.monitor.isCompacting('f')).toBe(false);
  t.monitor.compacted('f', 'done');
  expect(t.monitor.isCompacting('f')).toBe(false);
});
test('short compaction windows separated by small gaps stay exhausted until NEW strong model work after exhaustion', async () => {
  const t = graceWorld();
  await t.monitor.tick({ nudgeAllowed: true });
  for (let i = 0; i < 5; i++) {
    t.monitor.compacted('f', 'done');
    t.advance(130000);
  }
  t.monitor.compacted('f', 'done');
  expect(t.monitor.isCompacting('f')).toBe(false);
  // Establish an on-time look, then let only a harness/transcript echo change: no recovery.
  await t.monitor.tick({ nudgeAllowed: true });
  t.advance(30000);
  t.w.hash = 'compaction echo';
  await t.monitor.tick({ nudgeAllowed: true });
  t.monitor.compacted('f', 'start');
  expect(t.monitor.isCompacting('f')).toBe(false);
  t.advance(30000);
  t.w.model = t.w.now;
  t.w.hash = 'model answer';
  await t.monitor.tick({ nudgeAllowed: true });
  t.monitor.compacted('f', 'start');
  expect(t.monitor.isCompacting('f')).toBe(true);
});
test('a hook for an unknown ferret is removed even when it never had a liveness track', async () => {
  const { w, monitor } = graceWorld();
  w.present = false;
  monitor.compacted('ghost', 'start');
  await monitor.tick({ nudgeAllowed: true });
  expect(monitor.isCompacting('ghost')).toBe(false);
  const internals = monitor as unknown as { marks: ReadonlyMap<string, unknown>; paces: Map<string, unknown> };
  expect(internals.marks.has('ghost')).toBe(false);
  internals.paces.set('orphan', { turn: 1 });
  await monitor.tick({ nudgeAllowed: true });
  expect(internals.paces.has('orphan')).toBe(false);
});
test.each(['progress', 'idle', 'gone', 'intended'] as const)(
  'a held episode is not answered by %s; release allows the real answer',
  async kind => {
    let held = true;
    const watch: InterruptWatch = {
      phase: kind === 'intended' ? 'intended' : 'pressed',
      pressedAt: iso(NOW),
      messaged: 'delivered',
    };
    const monitor = new WardenLivenessMonitor(
      {
        targets: async () =>
          kind === 'gone' ? [] : [{ ...target, status: kind === 'idle' ? 'awaiting_user' : 'running' }],
        sample: async () => ({ paneHash: 'same', transcriptHash: 'answer', model: { at: iso(NOW + 1000) } }),
        ownerHold: async () => (held ? 'owner' : undefined),
        nowMs: () => NOW + 2000,
      },
      30,
    );
    const run = () => monitor.tick({ nudgeAllowed: true, interrupted: new Map([['f', watch]]) });
    expect((await run()).some(e => e.kind === 'answered')).toBe(false);
    held = false;
    expect((await run()).some(e => e.kind === 'answered')).toBe(true);
  },
);
test.each(['compaction', 'hold'] as const)(
  'the live gate sees a %s beginning while its fresh read was awaited',
  async kind => {
    let changed = false;
    const reason = await liveGate(
      {
        ferret: async () => ({ state: 'working', mode: 'auto', waiting: false, finished: false }),
        prompt: async () => ({ turnState: 'working' }),
        ownerHold: async () => (kind === 'hold' && changed ? 'owner took it' : undefined),
        compacting: () => kind === 'compaction' && changed,
        launch: async () => 'L1',
        launchedSince: () => false,
        fresh: async () => {
          changed = true;
          return undefined;
        },
        nowMs: () => NOW,
      },
      'f',
      'stop',
      { episode: iso(NOW - 1000), at: iso(NOW - 1000), launch: 'L1', phase: 'pressed' },
    );
    expect(reason).toBe(kind === 'compaction' ? 'it is compacting its conversation' : 'owner took it');
  },
);

test('compaction beginning after confirmed Escape queues the parent resume words without another ladder state', async () => {
  let compacting = false,
    state: WardenRuntimeState = {},
    words = 0;
  const ladder = new WardenStuckLadder({
    stopBaseline: async () => ({ count: 0, last: 'null' }),
    monotonicMs: () => NOW,
    present: async () => true,
    stop: async () => true,
    startCheck: async () => {
      throw Error('unexpected restart');
    },
    stopped: async () => ({ state: 'unknown' }),
    start: async () => {
      throw Error('unexpected resume');
    },
    remedies: {
      interrupt: async () => {
        compacting = true;
        return { pressed: true };
      },
      nudgeReceipt: async () => {
        words++;
        return { delivered: true };
      },
      stop: async () => {},
    },
    gate: async (id, act, episode) =>
      await liveGate(
        {
          ferret: async () => ({ state: 'working', mode: 'auto', waiting: false, finished: false }),
          prompt: async () => ({ turnState: 'working' }),
          launch: async () => 'L1',
          launchedSince: () => false,
          ownerHold: async () => undefined,
          fresh: async () => undefined,
          compacting: () => compacting,
          nowMs: () => NOW,
        },
        id,
        act,
        episode,
      ),
    launch: async () => 'L1',

    lead: async () => 'lead',
    journal: { record: () => {} },
    nowMs: () => NOW,
  });
  const pass = await ladder.run([{ sessionId: 'f', kind: 'interrupt' }], DEFAULT_WARDEN_CONFIG, state, async next => {
    state = next;
  });
  expect(words).toBe(1);
  expect(pass.state.recoveryEpisodes?.f?.messaged).toBe('delivered');
  expect(pass.acts.map(a => a.action)).toEqual(['interrupt']);
});
test('a starting look retains the launch mark; a one-minute setting cannot nudge before three minutes', async () => {
  let now = NOW,
    status: LivenessTarget['status'] = 'starting';
  const monitor = new WardenLivenessMonitor(
    {
      nowMs: () => now,
      targets: async () => [{ ...target, status, nudgeAfterSeconds: 60 }],
      sample: async () => ({ paneHash: 'same', transcriptHash: 'same', model: {} }),
    },
    30,
  );
  monitor.launched('f');
  expect(await monitor.tick({ nudgeAllowed: true })).toEqual([]);
  status = 'running';
  for (let i = 1; i < 6; i++) {
    now = NOW + i * 30000;
    expect(await monitor.tick({ nudgeAllowed: true })).toEqual([]);
  }
  now = NOW + 180000;
  expect((await monitor.tick({ nudgeAllowed: true })).map(e => e.kind)).toContain('nudge');
});
test('a delayed model event dated inside compaction cannot renew exhausted grace; genuinely later work can', async () => {
  const t = graceWorld();
  t.monitor.compacted('f', 'start');
  for (let i = 0; i <= 20; i++) {
    await t.monitor.tick({ nudgeAllowed: true });
    t.advance(30000);
  }
  t.w.model = NOW + 599999;
  t.w.hash = 'late model';
  await t.monitor.tick({ nudgeAllowed: true });
  t.monitor.compacted('f', 'start');
  expect(t.monitor.isCompacting('f')).toBe(false);
  t.advance(30000);
  t.w.model = t.w.now;
  t.w.hash = 'new model';
  await t.monitor.tick({ nudgeAllowed: true });
  t.monitor.compacted('f', 'start');
  expect(t.monitor.isCompacting('f')).toBe(true);
});
test('a new-turn counter reset cannot renew exhausted grace, but a later counter advance can', async () => {
  let now = NOW,
    mono = 1000,
    turn = 1,
    tokens = 100;
  const monitor = new WardenLivenessMonitor(
    {
      nowMs: () => now,
      monotonicMs: () => mono,
      targets: async () => [{ ...target, turn }],
      sample: async () => ({
        paneHash: 'same',
        transcriptHash: 'same',
        pane: `✢ Thinking… (1m 0s · ↓ ${tokens} tokens)`,
        model: { at: iso(NOW - 1000) },
      }),
    },
    30,
  );
  const step = async () => {
    await monitor.tick({ nudgeAllowed: true });
    now += 30000;
    mono += 30000;
  };
  monitor.compacted('f', 'start');
  for (let i = 0; i <= 20; i++) {
    if (i === 10) tokens = 150;
    await step();
  }
  turn = 2;
  tokens = 1000;
  await step();
  monitor.compacted('f', 'start');
  expect(monitor.isCompacting('f')).toBe(false);
  await step();
  monitor.compacted('f', 'start');
  expect(monitor.isCompacting('f')).toBe(false);
  tokens = 1001;
  await step();
  monitor.compacted('f', 'start');
  expect(monitor.isCompacting('f')).toBe(true);
});
test('proven stopped ferrets drop grace marks and learned pace immediately', async () => {
  let status: LivenessTarget['status'] = 'running';
  const monitor = new WardenLivenessMonitor(
    {
      nowMs: () => NOW,
      targets: async () => [{ ...target, status }],
      sample: async () => ({ paneHash: 'same', transcriptHash: 'same' }),
    },
    30,
  );
  await monitor.tick({ nudgeAllowed: true });
  monitor.compacted('f', 'start');
  expect(monitor.isCompacting('f')).toBe(true);
  const maps = monitor as unknown as { marks: Map<string, unknown>; paces: Map<string, unknown> };
  expect(maps.paces.has('f')).toBe(true);
  status = 'stopped';
  await monitor.tick({ nudgeAllowed: true });
  expect(maps.marks.has('f')).toBe(false);
  expect(maps.paces.has('f')).toBe(false);
});
test.each(['answer', 'interrupt', 'stop', 'inactive'] as const)(
  'an owner taking over during the %s look prevents its episode from clearing or advancing',
  async kind => {
    for (const refusal of ['held', 'unreadable'] as const) {
      const run = async (protect: boolean) => {
        let now = NOW,
          mono = 1000,
          tick = 0,
          reads = 0,
          sampled = false;
        const last = kind === 'stop' ? 10 : kind === 'interrupt' ? 5 : 0;
        const watch: InterruptWatch = {
          phase: kind === 'interrupt' ? 'intended' : 'pressed',
          pressedAt: iso(NOW),
          messaged: 'delivered',
        };
        const monitor = new WardenLivenessMonitor(
          {
            nowMs: () => now,
            monotonicMs: () => mono,
            targets: async () =>
              kind === 'inactive' ? [] : [{ ...target, nudgeAfterSeconds: 60, killAfterSeconds: 120 }],
            sample: async () => {
              sampled = true;
              return {
                paneHash: 'same',
                transcriptHash: 'same',
                model: { at: iso(kind === 'answer' ? NOW + 1000 : NOW - 1000) },
              };
            },
            ownerHold: async () => {
              reads++;
              if (protect && tick === last && (kind === 'inactive' ? reads > 0 : sampled)) {
                if (refusal === 'unreadable') throw Error('read');
                return 'owner';
              }
              return undefined;
            },
          },
          30,
        );
        const events = [];
        for (tick = 0; tick <= last; tick++) {
          reads = 0;
          sampled = false;
          const batch = await monitor.tick({ nudgeAllowed: true, interrupted: new Map([['f', watch]]) });
          if (batch.some(e => e.kind === 'nudge')) monitor.nudgeSent('f', 'n', true);
          if (tick === last) events.push(...batch);
          now += 30000;
          mono += 30000;
        }
        return events;
      };
      const wanted =
        kind === 'answer' || kind === 'inactive' ? 'answered' : kind === 'interrupt' ? 'interrupt' : 'unanswered';
      expect((await run(false)).some(e => e.kind === wanted)).toBe(true);
      expect((await run(true)).some(e => e.kind === wanted)).toBe(false);
    }
  },
);

test('unreadable counters at expiry establish a fresh baseline before any later advance renews grace', async () => {
  let now = NOW,
    mono = 1000,
    tokens = 100,
    readable = true;
  const monitor = new WardenLivenessMonitor(
    {
      nowMs: () => now,
      monotonicMs: () => mono,
      targets: async () => [target],
      sample: async () => ({
        paneHash: 'same',
        transcriptHash: 'same',
        ...(readable ? { pane: `✢ Thinking… (1m 0s · ↓ ${tokens} tokens)` } : {}),
        model: { at: iso(NOW - 1000) },
      }),
    },
    30,
  );
  const step = async () => {
    await monitor.tick({ nudgeAllowed: true });
    now += 30000;
    mono += 30000;
  };
  monitor.compacted('f', 'start');
  for (let i = 0; i <= 20; i++) {
    if (i === 20) readable = false;
    await step();
  }
  readable = true;
  tokens = 1000;
  await step();
  monitor.compacted('f', 'start');
  expect(monitor.isCompacting('f')).toBe(false);
  tokens = 1001;
  await step();
  monitor.compacted('f', 'start');
  expect(monitor.isCompacting('f')).toBe(true);
});

test('settled stop records pay no final hold-read cost; an open episode still gets its final check', async () => {
  const reads = async (phase: InterruptWatch['phase']) => {
    let count = 0;
    const monitor = new WardenLivenessMonitor(
      {
        nowMs: () => NOW,
        targets: async () => [],
        sample: async () => ({}),
        ownerHold: async () => {
          count++;
          return undefined;
        },
      },
      30,
    );
    await monitor.tick({
      nudgeAllowed: true,
      interrupted: new Map<string, InterruptWatch>([['f', { phase, pressedAt: iso(NOW), messaged: 'delivered' }]]),
    });
    return count;
  };
  expect(await reads('pressed')).toBe(1);
  expect(await reads('stopped')).toBe(0);
  expect(await reads('stop-requested')).toBe(0);
});
