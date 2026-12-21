import { expect, test } from 'bun:test';
import { FakeFerrets } from '@ferretry/core-ferrets/contract/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { createWardenRemedies } from '../../daemon/remedies.ts';
import { wardenAsks } from '../support/asks.ts';
import feature from '../../daemon/features/065-fix-ladder.feature.ts';
import { DEFAULT_WARDEN_CONFIG } from '../../contract/wire.ts';
import type { WardenStuckLadder } from '../../daemon/lib/stuck-ladder.ts';
import type { WardenRuntimeState } from '../../daemon/lib/state.ts';

const NOW = Date.parse('2026-12-20T01:00:00Z'),
  AT = new Date(NOW - 900000).toISOString();
test('Conversation owns nudge deduplication across an ambiguous retry', async () => {
  const conversation = fakeConversation();
  const { remedies } = createWardenRemedies({
    launchKey: async (id: string) => await new FakeFerrets().handle(id as never),
    nowMs: () => NOW,
    ferrets: new FakeFerrets(),
    conversation,
    asks: wardenAsks().asks,
    acted: () => {},
  });
  await remedies.nudgeReceipt!('f', 'continue', 'one-episode');
  await remedies.nudgeReceipt!('f', 'continue', 'one-episode');
  expect((await conversation.sends('f' as never)).sends).toHaveLength(1);
});

test.each(['clear', 'held', 'launched', 'config', 'unknown'] as const)(
  'the conditional final stop sees %s inside Ferrets queue',
  async kind => {
    let handles = 0;
    let held = false,
      changed = false,
      inside = false,
      stops = 0;
    const told: string[] = [];
    const late: { stuckLadder?: WardenStuckLadder; [key: string]: unknown } = {
      stuckPorts: { state: { read: async () => ({ launches: { f: changed ? 2 : 1 } }) } },
      liveness: { launchedSince: () => changed, isCompacting: () => false, freshLife: () => undefined },
      takeSample: async () => ({}),
      leadTeller: {
        tell: async () => {
          told.push('lead');
          return 'lead';
        },
      },
    };
    feature.register({
      launchKey: async () => {
        handles++;
        return kind === 'unknown' ? undefined : '%1';
      },
      launches: { pane: (key: string) => key, same: () => true },
      acted: () => {},
      host: { monotonicMs: () => NOW },
      kernel: { log: { info: () => {} } },
      nowMs: () => NOW,
      ferrets: {
        get: async () => ({ state: stops > 0 ? 'stopped' : 'working', mode: 'auto' }),
        causes: async () => ({
          kind: 'read',
          causes:
            stops === 0
              ? []
              : [{ at: new Date(NOW).toISOString(), act: 'stop', actor: { kind: 'warden' }, bootId: 'test' }],
        }),
        prompt: async () => ({ turnState: 'working' }),
        handle: async () => {
          handles++;
          return kind === 'unknown' ? undefined : '%1';
        },
      },
      remedies: {
        stop: async () => {
          throw new Error('unconditional stop');
        },
      },
      fleetNow: async () => [{ config: { id: 'f', mode: 'auto' }, state: { status: 'running', turnState: 'working' } }],
      ladderHeld: async () => (held ? 'owner took it' : undefined),
      boundedHold: async (p: Promise<string | undefined>) => await p,
      currentConfig: async () => ({
        ...DEFAULT_WARDEN_CONFIG,
        mayActAlone: { ...DEFAULT_WARDEN_CONFIG.mayActAlone, kill: !(inside && kind === 'config') },
      }),
      stopIf: async (_id: string, launch: string, _reason: string, confirm: () => Promise<boolean>) => {
        expect(launch).toBe('%1');
        inside = true;
        if (kind === 'held') held = true;
        if (kind === 'launched') changed = true;
        if (!(await confirm())) return 'declined';
        stops++;
        return 'stopped';
      },
      late,
    } as never);
    let state: WardenRuntimeState = {
      recoveryEpisodes: {
        f: { episode: AT, at: AT, launch: '%1', phase: 'pressed', pressedAt: AT, messaged: 'delivered' },
      },
      recoveryRestarts: { f: [AT, AT, AT] },
    };
    const pass = await late.stuckLadder!.run(
      [{ sessionId: 'f', kind: 'unanswered' }],
      DEFAULT_WARDEN_CONFIG,
      state,
      async s => {
        state = s;
      },
    );
    expect(stops).toBe(kind === 'clear' ? 1 : 0);
    expect(handles).toBeGreaterThan(0);
    expect(pass.acts[0]?.outcome).toBe(kind === 'clear' ? 'done' : 'held');
    expect(told.length).toBe(kind === 'clear' ? 1 : 0);
  },
);

test.each(['held', 'unreadable', 'compacting'] as const)(
  'a %s courtesy nudge stays with Mailbox while physical recovery is protected',
  async kind => {
    const { liveGate } = await import('../../daemon/lib/stuck-gate.ts');
    let reads = 0;
    const ports = {
      ferret: async () => ({ state: 'working' as const, mode: 'auto' as const, waiting: false, finished: false }),
      prompt: async () => ({ turnState: 'working' as const }),
      ownerHold: async () => {
        reads++;
        if (kind === 'unreadable') throw Error('surface unknown');
        return 'owner holds it';
      },
      launch: async () => '%1',
      launchedSince: () => false,
      fresh: async () => undefined,
      nowMs: () => NOW,
      compacting: () => kind === 'compacting',
    };
    const proof = { at: AT, launch: '%1', phase: 'intended' as const };
    expect(await liveGate(ports, 'f', 'nudge', proof)).toBeUndefined();
    expect(reads).toBe(0);
    expect(await liveGate(ports, 'f', 'interrupt', proof).catch(() => 'unreadable')).not.toBeUndefined();
  },
);
