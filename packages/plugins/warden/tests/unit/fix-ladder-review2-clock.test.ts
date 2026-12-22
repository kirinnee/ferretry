import { expect, test } from 'bun:test';
import { DEFAULT_WARDEN_CONFIG } from '../../contract/wire.ts';
import { WardenStuckLadder, type StuckLadderPorts } from '../../daemon/lib/stuck-ladder.ts';
import type { WardenRuntimeState } from '../../daemon/lib/state.ts';
const NOW = Date.parse('2026-12-20T01:00:00Z');
const iso = (at: number) => new Date(at).toISOString();

test('F: a thirty-minute forward wall jump cannot grant a fourth restart inside one daemon', async () => {
  let wall = NOW,
    mono = 0,
    state: WardenRuntimeState = {};
  const calls: string[] = [];
  const ports: StuckLadderPorts = {
    stopBaseline: async () => ({ count: 0, last: 'null' }),
    remedies: {
      interrupt: async () => ({ pressed: true }),
      nudgeReceipt: async () => ({ delivered: true }),
      stop: async () => {},
    },
    gate: async () => undefined,
    launch: async () => '%0',
    present: async () => true,
    stop: async () => {
      calls.push('stop');
      return true;
    },
    startCheck: async () => undefined,
    stopped: async () => ({ state: 'stopped', cause: 'own-stop' }),
    start: async () => {
      calls.push('restart');
      return { kind: 'started' };
    },
    lead: async () => {
      calls.push('lead');
      return 'pending';
    },
    journal: { record: () => {} },
    nowMs: () => wall,
    monotonicMs: () => mono,
  };
  Object.assign(ports, { monotonicMs: () => mono });
  const ladder = new WardenStuckLadder(ports);
  const run = async () => {
    const at = iso(wall - 300000);
    state = {
      ...state,
      recoveryEpisodes: {
        f: { at, episode: iso(wall), launch: '%0', phase: 'pressed', pressedAt: at, messaged: 'delivered' },
      },
    };
    const pass = await ladder.run(
      [{ sessionId: 'f', kind: 'unanswered' }],
      {
        ...DEFAULT_WARDEN_CONFIG,
        mayActAlone: { ...DEFAULT_WARDEN_CONFIG.mayActAlone, restart: true, kill: false },
      },
      state,
      async next => {
        state = next;
      },
    );
    state = pass.state;
  };
  for (let i = 0; i < 3; i++) {
    await run();
    wall++;
    mono++;
  }
  expect(calls.filter(call => call === 'restart')).toHaveLength(3);
  wall += 1800000;
  mono += 30000;
  await run();
  expect(calls.filter(call => call === 'restart')).toHaveLength(3);
  expect(calls.filter(call => call === 'stop')).toHaveLength(3);
  expect(calls.filter(call => call === 'lead')).toHaveLength(1);
  expect(state.recoveryRestarts?.f).toHaveLength(3);
});

test('F: current-run ages survive wall jumps, and a replacement daemon reads those persisted wall ages', async () => {
  const { LadderClock } = await import('../../daemon/lib/fix-ladder-clock.ts');
  let wall = NOW,
    mono = 1000;
  const clock = new LadderClock(
      () => wall,
      () => mono,
    ),
    at = iso(NOW - 300000);
  let state: WardenRuntimeState = {
    recoveryRestarts: { f: [at, at, at] },
    recoveryDelays: { f: { count: 3, lastAtMs: NOW - 1000 } },
    recoveryEpisodes: { f: { at, episode: at, launch: '%0', phase: 'restarting', restartAt: at } },
  };
  state = clock.project(state);
  wall += 1800000;
  mono += 30000;
  state = clock.project(state);
  expect(wall - Date.parse(state.recoveryRestarts!.f![0]!)).toBe(330000);
  expect(wall - state.recoveryDelays!.f!.lastAtMs).toBe(31000);
  expect(clock.restartAge('f', state.recoveryEpisodes!.f!.restartAt!)).toBe(330000);
  expect(state.recoveryEpisodes!.f!.episode).toBe(at);
  const restarted = new LadderClock(
    () => wall,
    () => 10,
  );
  state = restarted.project(state);
  expect(wall - Date.parse(state.recoveryRestarts!.f![0]!)).toBe(330000);
  wall -= 3600000;
  mono += 30000;
  state = clock.project(state);
  expect(wall - Date.parse(state.recoveryRestarts!.f![0]!)).toBe(360000);
});
test('F: an unknown new stamp is counted conservatively and unreadable or backwards monotonic time cannot age it', async () => {
  const { LadderClock } = await import('../../daemon/lib/fix-ladder-clock.ts');
  let wall = NOW,
    mono = 1000;
  const clock = new LadderClock(
    () => wall,
    () => mono,
  );
  clock.project({});
  let state = clock.project({ recoveryRestarts: { f: [iso(NOW - 3600000)] } });
  expect(state.recoveryRestarts!.f).toEqual([iso(NOW)]);
  wall += 30000;
  mono += 30000;
  state = clock.project(state);
  expect(wall - Date.parse(state.recoveryRestarts!.f![0]!)).toBe(30000);
  wall += 1800000;
  mono = NaN;
  state = clock.project(state);
  expect(wall - Date.parse(state.recoveryRestarts!.f![0]!)).toBe(30000);
  mono = 1;
  state = clock.project(state);
  mono = 0;
  state = clock.project(state);
  expect(wall - Date.parse(state.recoveryRestarts!.f![0]!)).toBe(30000);
  mono = 1000;
  wall += 1000;
  state = clock.project(state);
  expect(wall - Date.parse(state.recoveryRestarts!.f![0]!)).toBe(31000);
});
test('F: stop recovery starts ageing before the stop awaits, and initial future timer stamps clamp to now', async () => {
  const { LadderClock } = await import('../../daemon/lib/fix-ladder-clock.ts');
  let wall = NOW,
    mono = 0;
  const clock = new LadderClock(
    () => wall,
    () => mono,
  );
  const future = iso(NOW + 3600000);
  const state = clock.project({
    recoveryRestarts: { f: [future] },
    recoveryDelays: { f: { count: 1, lastAtMs: NOW + 3600000 } },
    recoveryEpisodes: { f: { at: future, episode: future, launch: '%0', phase: 'restarting', restartAt: future } },
  });
  expect(state.recoveryRestarts!.f).toEqual([iso(NOW)]);
  expect(state.recoveryDelays!.f!.lastAtMs).toBe(NOW);
  expect(state.recoveryEpisodes!.f!.restartAt).toBe(iso(NOW));
  clock.rememberRestart('f', iso(wall));
  mono += 600000;
  wall += 1800000;
  expect(clock.restartAge('f', iso(NOW))).toBe(600000);
  expect(clock.restartAge('new', iso(wall - 3600000))).toBe(0);
});
