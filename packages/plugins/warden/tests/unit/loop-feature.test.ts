import { expect, test } from 'bun:test';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import feature from '../../daemon/features/026-loop-detector.feature.ts';
import { DEFAULT_WARDEN_CONFIG } from '../../contract/wire.ts';
import type { WardenRuntimeState } from '../../daemon/lib/state.ts';
import { failures, LOOP_NOW, loopIso } from '../support/loop-events.ts';
import { LadderLaunches } from '../../daemon/lib/fix-ladder-launch.ts';

test.each([
  'clear',
  'codex',
  'monitor-off',
  'machine',
  'grace',
  'held',
  'stopped',
  'failure',
  'launch-unreadable',
  'moved',
  'launch-during-snapshot',
  'turn-during-read',
] as const)('the armed loop feature only tells once and protects %s', async kind => {
  let tick: (() => void) | undefined,
    cancelled = false,
    stopped = kind === 'stopped';
  let state: WardenRuntimeState = { launches: { f: 1 } };
  let sent = 0,
    exclusive = 0,
    warnings = 0,
    launchReads = 0;
  let announced = false,
    turnReads = 0,
    clockReads = 0;
  const launches = new LadderLaunches();
  const conversation = fakeConversation();
  conversation.setEvents('f' as never, failures());
  conversation.currentTurn = async () => (kind === 'turn-during-read' && ++turnReads > 1 ? 'next-turn' : 'stable-turn');
  const late = {
    stuckPorts: {
      state: {
        read: async () => {
          if (kind === 'failure') throw Error('disk');
          return state;
        },
        write: async (s: WardenRuntimeState) => {
          state = s;
        },
      },
      config: { read: async () => DEFAULT_WARDEN_CONFIG },
    },
    leadTeller: {
      tell: async () => {
        sent++;
        return 'pending';
      },
    },
    liveness: { inGrace: () => kind === 'grace', ledger: () => undefined },
    monitorOn: () => kind !== 'monitor-off',
    loop: {
      exclusive: async (fn: () => Promise<void>) => {
        exclusive++;
        await fn();
      },
    },
  };
  const registered = feature.register({
    kernel: {
      clock: {
        every: (interval: number, callback: () => void) => {
          expect(interval).toBe(30000);
          tick = callback;
          return () => {
            cancelled = true;
          };
        },
      },
      loop: { machineHold: () => ({ shedOptional: kind === 'machine' }) },
      log: {
        warn: () => {
          warnings++;
        },
      },
    },
    conversation,
    launches,
    ferrets: { get: async () => ({ harness: kind === 'codex' ? 'codex' : 'claude-code' }) },
    launchKey: async () => {
      launchReads++;
      return kind === 'launch-unreadable' ? undefined : kind === 'moved' && launchReads > 1 ? '%2' : '%1';
    },
    fleetNow: async () => {
      if (kind === 'launch-during-snapshot' && !announced) {
        announced = true;
        launches.launched('f');
      }
      return [
        {
          config: { id: 'f', mode: 'auto' },
          turn: 1,
          state: { status: 'running', turnState: 'working', turnStateAt: loopIso(LOOP_NOW - 2000) },
        },
      ];
    },
    ladderHeld: async () => (kind === 'held' ? 'owner' : undefined),
    boundedHold: async (p: Promise<string | undefined>) => await p,
    late,
    // The first reading of the clock is the guard's first look (5 s before the circle: only circles after it count); the rest is now.
    nowMs: () => (clockReads++ === 0 ? LOOP_NOW - 5000 : LOOP_NOW),
  } as never);
  const armed = registered.arm!(() => stopped);
  tick?.();
  tick?.();
  for (let i = 0; i < 150; i++) await Promise.resolve();
  expect(sent).toBe(kind === 'clear' ? 1 : 0);
  expect(exclusive).toBe(kind === 'stopped' ? 0 : 1);
  expect(warnings).toBe(kind === 'failure' ? 1 : 0);
  if (kind === 'clear') {
    expect(state.loopNotes?.f?.told).toBe(true);
    expect(state.recoveryNotes).toBeUndefined();
  }
  if (kind === 'launch-during-snapshot') {
    // The durable announcement is queued behind this exclusive scan and settles before the next look.
    state = { ...state, launches: { f: 2 } };
    tick?.();
    for (let i = 0; i < 150; i++) await Promise.resolve();
    expect(sent).toBe(1);
  }
  stopped = true;
  tick?.();
  for (let i = 0; i < 10; i++) await Promise.resolve();
  expect(exclusive).toBe(kind === 'stopped' ? 0 : kind === 'launch-during-snapshot' ? 2 : 1);
  armed.stopTick!();
  expect(cancelled).toBe(true);
});
