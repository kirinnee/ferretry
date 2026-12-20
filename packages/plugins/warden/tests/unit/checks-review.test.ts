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
test('all bounded owner-hold reads start together and a stuck ferret behind six slow reads is still judged', async () => {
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
  const looking = monitor.tick({ nudgeAllowed: true });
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
    events.push(...(await monitor.tick({ nudgeAllowed: true })));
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
      { at: iso(NOW - 1000), launch: 'L1', phase: 'pressed' },
    );
    expect(reason).toBe(kind === 'compaction' ? 'it is compacting its conversation' : 'owner took it');
  },
);
function wordsWorld() {
  const w = {
    now: NOW,
    state: {} as WardenRuntimeState,
    held: true,
    acts: [] as string[],
    told: 0,
    queued: false,
    throws: false,
    writeFail: false,
    during: undefined as string | undefined,
    failure: 'none' as 'none' | 'launch' | 'gate' | 'ended' | 'lead',
  };
  const write = async (s: WardenRuntimeState) => {
    if (w.writeFail && s.interrupted?.f?.messaged === 'undelivered') throw Error('disk');
    w.state = structuredClone(s);
  };
  const make = () =>
    new WardenStuckLadder({
      remedies: {
        interrupt: async () => {
          w.acts.push('Escape');
          return { pressed: true };
        },
        nudgeReceipt: async () => {
          w.during = w.state.interrupted?.f?.messaged;
          w.acts.push('words');
          if (w.throws) throw Error('unclear');
          return { delivered: !w.queued };
        },
        stop: async () => {
          w.acts.push('stop');
        },
      },
      gate: async (_id, act) => {
        if (w.failure === 'gate') throw Error('gate unreadable');
        return act === 'message' && w.held ? 'compacting' : undefined;
      },
      launch: async () => {
        if (w.failure === 'launch') throw Error('launch unreadable');
        return 'L1';
      },
      ended: async () => {
        if (w.failure === 'ended') throw Error('outcome unreadable');
        return 'live';
      },
      lead: async () => {
        w.told++;
        if (w.failure === 'lead') throw Error('outbox unavailable');
        return 'lead';
      },
      journal: { record: () => {} },
      nowMs: () => w.now,
    });
  let ladder = make();
  const run = async (
    events: readonly { sessionId: string; kind: 'interrupt' | 'unanswered' | 'answered' }[] = [],
    allow = true,
  ) => {
    const p = await ladder.run(
      events,
      { ...DEFAULT_WARDEN_CONFIG, mayActAlone: { ...DEFAULT_WARDEN_CONFIG.mayActAlone, nudge: allow } },
      w.state,
      write,
    );
    w.state = p.state;
  };
  return {
    w,
    run,
    restart: () => {
      ladder = make();
    },
  };
}
test('a pre-send refusal durably owes the resume words, retries after the existing wait, and never presses Escape twice', async () => {
  const t = wordsWorld();
  await t.run([{ sessionId: 'f', kind: 'interrupt' }]);
  expect(t.w.state.interrupted?.f?.messaged).toBe('owed');
  expect(t.w.told).toBe(0);
  t.w.held = false;
  await t.run();
  expect(t.w.acts).toEqual(['Escape']);
  t.w.now += 300000;
  await t.run();
  expect(t.w.acts).toEqual(['Escape', 'words']);
  expect(t.w.during).toBe('undelivered');
  expect(t.w.state.interrupted?.f?.messaged).toBe('delivered');
  expect(t.w.told).toBe(0);
});
test('owed words survive daemon replacement, stay gated and never become a stop while owed', async () => {
  const t = wordsWorld();
  await t.run([{ sessionId: 'f', kind: 'interrupt' }]);
  t.restart();
  await t.run([{ sessionId: 'f', kind: 'unanswered' }]);
  expect(t.w.state.interrupted?.f?.messaged).toBe('owed');
  expect(t.w.told).toBe(0);
  t.w.held = false;
  t.w.now += 300000;
  await t.run();
  expect(t.w.acts).toEqual(['Escape', 'words']);
});
test.each(['queued', 'throw'] as const)(
  'an actually attempted %s delivery remains uncertain and is never replayed',
  async kind => {
    const t = wordsWorld();
    await t.run([{ sessionId: 'f', kind: 'interrupt' }]);
    t.w.held = false;
    t.w.queued = kind === 'queued';
    t.w.throws = kind === 'throw';
    t.w.now += 300000;
    await t.run();
    t.restart();
    t.w.now += 300000;
    await t.run();
    expect(t.w.during).toBe('undelivered');
    expect(t.w.acts).toEqual(['Escape', 'words']);
    expect(t.w.state.interrupted?.f?.messaged).toBe('undelivered');
    expect(t.w.told).toBe(1);
  },
);
test('a resumed-word intent write must succeed before a send is attempted', async () => {
  const t = wordsWorld();
  await t.run([{ sessionId: 'f', kind: 'interrupt' }]);
  t.w.held = false;
  t.w.writeFail = true;
  t.w.now += 300000;
  await expect(t.run()).rejects.toThrow('disk');
  expect(t.w.acts).toEqual(['Escape']);
  expect(t.w.state.interrupted?.f?.messaged).toBe('owed');
  t.w.writeFail = false;
  await t.run();
  expect(t.w.acts).toEqual(['Escape', 'words']);
});
test.each(['answered', 'off'] as const)('%s does not type deferred resume words', async kind => {
  const t = wordsWorld();
  await t.run([{ sessionId: 'f', kind: 'interrupt' }]);
  t.w.held = false;
  t.w.now += 300000;
  await t.run(kind === 'answered' ? [{ sessionId: 'f', kind: 'answered' }] : [], kind !== 'off');
  expect(t.w.acts).toEqual(['Escape']);
  expect(t.w.told).toBe(0);
});

test.each(['wait', 'question'] as const)('owed words keep an idle ferret watched during a declared %s', async kind => {
  let released = false;
  const watch: InterruptWatch = { phase: 'pressed', pressedAt: iso(NOW), messaged: 'owed' };
  const monitor = new WardenLivenessMonitor(
    {
      targets: async () => [
        {
          ...target,
          status: released ? 'running' : 'awaiting_user',
          waiting: !released && kind === 'wait',
          turnState: !released && kind === 'question' ? 'needs-input' : 'working',
        },
      ],
      sample: async () => ({ paneHash: 'same', model: { at: iso(released ? NOW + 1000 : NOW - 1000) } }),
      nowMs: () => NOW + 2000,
    },
    30,
  );
  const run = () => monitor.tick({ nudgeAllowed: true, interrupted: new Map([['f', watch]]) });
  expect(await run()).toEqual([]);
  expect(monitor.ledger('f')).toBeDefined();
  released = true;
  expect((await run()).some(e => e.kind === 'answered')).toBe(true);
});

test.each(['reconcile-launch', 'interrupt-launch', 'ended', 'gate', 'lead'] as const)(
  'deferred resume recovery fails safely on an unreadable %s',
  async kind => {
    const t = wordsWorld();
    await t.run([{ sessionId: 'f', kind: 'interrupt' }]);
    expect(t.w.state.interrupted?.f?.messaged).toBe('owed');
    t.w.now += 300000;
    if (kind === 'interrupt-launch') {
      await t.run([{ sessionId: 'f', kind: 'answered' }]);
      t.w.failure = 'launch';
      await t.run([{ sessionId: 'f', kind: 'interrupt' }]);
      expect(t.w.state.interrupted?.f).toBeUndefined();
    } else if (kind === 'ended') {
      const record = t.w.state.interrupted!.f!;
      t.w.state = { ...t.w.state, interrupted: { f: { ...record, phase: 'stop-requested' } } };
      t.w.failure = 'ended';
      await t.run();
      expect(t.w.state.interrupted?.f?.phase).toBe('stop-requested');
    } else if (kind === 'lead') {
      t.w.held = false;
      t.w.queued = true;
      t.w.failure = 'lead';
      await t.run();
      expect(t.w.state.interrupted?.f?.messaged).toBe('undelivered');
      expect(t.w.state.interrupted?.f?.told).not.toBe(true);
    } else {
      t.w.failure = kind === 'gate' ? 'gate' : 'launch';
      await t.run();
      expect(t.w.state.interrupted?.f?.messaged).toBe('owed');
    }
    expect(t.w.acts).toEqual(kind === 'lead' ? ['Escape', 'words'] : ['Escape']);
  },
);
