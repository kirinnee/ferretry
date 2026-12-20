import { expect, test } from 'bun:test';
import type { Instant } from '@ferretry/std';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import feature from '../../daemon/features/026-loop-detector.feature.ts';
import { DEFAULT_WARDEN_CONFIG } from '../../contract/wire.ts';
import { WardenStuckLadder } from '../../daemon/lib/stuck-ladder.ts';
import type { WardenRuntimeState } from '../../daemon/lib/state.ts';
const NOW = Date.parse('2026-12-20T01:00:00Z'),
  AT = new Date(NOW - 1000).toISOString() as Instant;

test.each(['clear', 'monitor-off', 'machine', 'grace', 'held', 'stopped', 'failure', 'launch-unreadable'] as const)(
  'the armed loop feature uses the shared ladder and protects %s',
  async kind => {
    let tick: (() => void) | undefined,
      cancelled = false,
      stopped = kind === 'stopped';
    let state: WardenRuntimeState = { launches: { f: 1 } },
      sent = 0,
      masked = 0,
      exclusive = 0,
      warnings = 0;
    const conversation = fakeConversation();
    conversation.setEvents(
      'f' as never,
      Array.from({ length: 5 }, (_, i) => [
        {
          kind: 'tool-call' as const,
          role: 'assistant' as const,
          timestamp: AT,
          call: { id: `c${i}`, name: 'Bash', input: { command: 'bun test' } },
        },
        {
          kind: 'tool-result' as const,
          role: 'tool' as const,
          timestamp: AT,
          result: { callId: `c${i}`, isError: true, text: 'exit 1', content: 'exit 1' },
        },
      ]).flat(),
    );
    const store = {
      read: async () => {
        if (kind === 'failure') throw Error('disk');
        return state;
      },
      write: async (s: WardenRuntimeState) => {
        state = s;
      },
    };
    const ladder = new WardenStuckLadder({
      remedies: {
        nudgeReceipt: async () => {
          sent++;
          return { delivered: true, sendId: 'one' };
        },
        interrupt: async () => ({ pressed: true }),
        stop: async () => {},
      },
      gate: async () => undefined,
      launch: async () => '%1',
      present: async () => true,
      stop: async () => false,
      startCheck: async () => 'unavailable',
      stopped: async () => ({ state: 'unknown' }),
      start: async () => ({ kind: 'failed' }),
      lead: async () => 'pending',
      journal: { record: () => {} },
      nowMs: () => NOW,
      monotonicMs: () => NOW,
    });
    const late = {
      stuckPorts: {
        state: store,
        config: { read: async () => DEFAULT_WARDEN_CONFIG },
        redactor: {
          batch: async (fn: (scope: { text: (text: string) => Promise<string> }) => Promise<string>) => {
            masked++;
            return await fn({ text: async () => 'masked loop note' });
          },
        },
      },
      stuckLadder: ladder,
      liveness: { inGrace: () => kind === 'grace' },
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
      launchKey: async () => (kind === 'launch-unreadable' ? undefined : '%1'),
      fleetNow: async () => [
        {
          config: { id: 'f', mode: 'auto' },
          turn: 1,
          state: { status: 'running', turnState: 'working', turnStateAt: new Date(NOW - 2000).toISOString() },
        },
      ],
      ladderHeld: async () => (kind === 'held' ? 'owner' : undefined),
      boundedHold: async (p: Promise<string | undefined>) => await p,
      late,
      nowMs: () => NOW,
      host: { monotonicMs: () => NOW },
    } as never);
    const armed = registered.arm(() => stopped);
    tick?.();
    tick?.();
    for (let i = 0; i < 100; i++) await Promise.resolve();
    expect(sent).toBe(kind === 'clear' ? 1 : 0);
    expect(masked).toBe(kind === 'clear' ? 1 : 0);
    expect(exclusive).toBe(kind === 'stopped' ? 0 : 1);
    expect(warnings).toBe(kind === 'failure' ? 1 : 0);
    if (kind === 'clear') {
      expect(state.toolLoops?.f?.message).toBe('masked loop note');
      expect(state.recoveryNotes?.f?.cause).toBe('loop');
    }
    stopped = true;
    tick?.();
    for (let i = 0; i < 10; i++) await Promise.resolve();
    expect(exclusive).toBe(kind === 'stopped' ? 0 : 1);
    armed.stopTick();
    expect(cancelled).toBe(true);
  },
);
