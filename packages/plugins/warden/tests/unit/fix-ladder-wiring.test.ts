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
      kernel: { log: { info: () => {} } },
      nowMs: () => NOW,
      ferrets: {
        get: async () => ({ state: 'working', mode: 'auto' }),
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
      interrupted: { f: { at: AT, launch: '%1', phase: 'pressed', pressedAt: AT, messaged: 'delivered' } },
      ladderRestarts: { f: [AT, AT, AT] },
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
    expect(pass.acts[0]?.outcome).toBe(kind === 'clear' ? 'done' : kind === 'unknown' ? 'held' : 'failed');
    expect(told.length).toBe(kind === 'clear' ? 1 : 0);
  },
);

test.each(['restarted', 'unknown', 'refused'] as const)(
  'the conditional %s result records the matching Warden act, never an unconditional resume',
  async kind => {
    const acted: string[] = [];
    const target = { id: 'f', state: 'working', mode: 'auto', folder: '/tmp/work' };
    const { remedies } = createWardenRemedies({
      ferrets: {
        get: async () => target,
        list: async () => [target],
        restartOnly: async () =>
          kind === 'restarted'
            ? { ok: true, value: { ferret: 'f', launch: '%own' } }
            : {
                ok: false,
                error: { code: kind === 'unknown' ? 'restart_uncertain' : 'restart_declined', reason: 'core' },
              },
        resume: async () => {
          throw Error('bare resume');
        },
      } as never,
      conversation: fakeConversation(),
      asks: wardenAsks().asks,
      acted: (_id, _action, outcome) => acted.push(outcome),
      nowMs: () => NOW,
    });
    expect(
      (await remedies.restartIf!('f', 'continue', { kind: 'agent' } as never, '%old', async () => true)).kind,
    ).toBe(kind);
    expect(acted).toEqual(kind === 'refused' ? [] : [kind === 'restarted' ? 'done' : 'failed']);
  },
);
