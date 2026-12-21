import { expect, test } from 'bun:test';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { createWardenRemedies } from '../../daemon/remedies.ts';
import { WardenStuckLadder, type StuckLadderPorts } from '../../daemon/lib/stuck-ladder.ts';
import { DEFAULT_WARDEN_CONFIG } from '../../contract/wire.ts';
import type { WardenRuntimeState } from '../../daemon/lib/state.ts';
import { wardenAsks } from '../support/asks.ts';
const NOW = Date.parse('2026-12-20T01:00:00Z'),
  AT = new Date(NOW - 300000).toISOString();
function remedies() {
  const ferrets = new FakeFerrets();
  ferrets.add({ id: ferretId('f'), mode: 'auto', state: 'stopped' });
  const acts: { action: string; outcome: string }[] = [];
  const bound = createWardenRemedies({
    launchKey: async (id: string) => await ferrets.handle(id as never),
    ferrets,
    asks: wardenAsks().asks,
    conversation: fakeConversation(),
    nowMs: () => NOW,
    acted: (_id, action, outcome) => {
      acts.push({ action, outcome });
    },
  });
  return { ferrets, acts, bound };
}
test('E: a refused ordinary resume remains a refusal instead of a failed start', async () => {
  const { ferrets, bound } = remedies();
  ferrets.resume = async () => ({ ok: false, error: { code: 'refused', reason: 'login unavailable' } });
  expect(await bound.startStopped('f', undefined, { kind: 'warden' } as never)).toEqual({
    kind: 'refused',
    reason: 'login unavailable',
  });
});
test('E: an uncertain ordinary-resume throw remains unknown', async () => {
  const { ferrets, bound } = remedies();
  ferrets.resume = async () => {
    throw Error('launch acknowledgement lost');
  };
  expect(await bound.startStopped('f', undefined, { kind: 'warden' } as never)).toEqual({
    kind: 'unknown',
    reason: 'launch acknowledgement lost',
  });
});
test('E: a conditional-stop acknowledgement alone cannot publish a confirmed Warden stop', async () => {
  const { ferrets, bound, acts } = remedies();
  ferrets.stop = async (_id, _how, _why, only) => {
    await only!.confirm!();
  };
  await bound.stopIf('f', '%0', 'why', async () => true);
  expect(acts.filter(act => act.action === 'stop' && act.outcome === 'done')).toEqual([]);
});
test('E: a stopped state without Warden own-cause proof cannot be called Warden stopped after a failed resume', async () => {
  let state: WardenRuntimeState = {
      recoveryEpisodes: {
        f: { at: AT, episode: AT, launch: '%0', phase: 'pressed', pressedAt: AT, messaged: 'delivered' },
      },
    },
    reads = 0;
  const told: unknown[] = [];
  const ports: StuckLadderPorts = {
    stopBaseline: async () => ({ count: 0, last: 'null' }),
    remedies: {
      interrupt: async () => ({ pressed: true }),
      nudgeReceipt: async () => ({ delivered: true }),
      stop: async () => {},
    },
    launch: async () => '%0',
    gate: async () => undefined,
    present: async () => true,
    stop: async () => true,
    startCheck: async () => undefined,
    stopped: async () => (++reads <= 2 ? { state: 'stopped', cause: 'own-stop' } : { state: 'unknown' }),
    start: async () => ({ kind: 'failed', reason: 'launch failed' }),
    lead: async r => {
      told.push(r.cause);
      return 'pending';
    },
    nowMs: () => NOW,
    monotonicMs: () => 0,
    journal: { record: () => {} },
  };
  const pass = await new WardenStuckLadder(ports).run(
    [{ sessionId: 'f', kind: 'unanswered' }],
    DEFAULT_WARDEN_CONFIG,
    state,
    async next => {
      state = next;
    },
  );
  expect(told).toEqual([
    { kind: 'unanswered', stopped: false, restart: 'unknown', restartWhy: 'Resume failed: launch failed' },
  ]);
  expect(pass.acts[0]?.detail).toContain('Unknown');
});

test.each([
  ['refused', 'stop'],
  ['unknown', 'stop'],
  ['refused', 'restart'],
  ['unknown', 'restart'],
] as const)('E: a %s %s is never called a confirmed Warden stop', async (kind, act) => {
  let state: WardenRuntimeState = {
    recoveryEpisodes: {
      f: { at: AT, episode: AT, launch: '%0', phase: 'pressed', pressedAt: AT, messaged: 'delivered' },
    },
  };
  let stops = 0;
  const told: unknown[] = [];
  const ports: StuckLadderPorts = {
    stopBaseline: async () => ({ count: 0, last: 'null' }),
    remedies: {
      interrupt: async () => ({ pressed: true }),
      nudgeReceipt: async () => ({ delivered: true }),
      stop: async () => {},
    },
    launch: async () => '%0',
    gate: async () => undefined,
    present: async () => true,
    stop: async () => {
      stops++;
      if (kind === 'unknown') throw Error('stop acknowledgement lost');
      return false;
    },
    stopped: async () => ({ state: 'unknown' }),
    startCheck: async () => undefined,
    start: async () => ({ kind: 'failed' }),
    lead: async r => {
      told.push(r.cause);
      return 'pending';
    },
    nowMs: () => NOW,
    monotonicMs: () => 0,
    journal: { record: () => {} },
  };
  const ladder = new WardenStuckLadder(ports),
    config = {
      ...DEFAULT_WARDEN_CONFIG,
      mayActAlone: { ...DEFAULT_WARDEN_CONFIG.mayActAlone, restart: act === 'restart', kill: act === 'stop' },
    };
  const first = await ladder.run([{ sessionId: 'f', kind: 'unanswered' }], config, state, async next => {
    state = next;
  });
  state = first.state;
  expect(first.acts[0]?.action).toBe(act);
  expect(first.acts[0]?.outcome).toBe(kind === 'refused' ? 'held' : 'failed');
  expect(first.acts[0]?.detail).toContain(kind === 'refused' ? 'Refused' : 'Unknown');
  const later = await ladder.run([], config, state, async next => {
    state = next;
  });
  expect(later.acts.some(action => action.action === act && action.outcome === 'done')).toBe(false);
  if (kind === 'unknown')
    expect(told).toEqual([
      act === 'stop'
        ? { kind: 'unanswered', stopped: false, stopUnknown: true, stopWhy: 'stop acknowledgement lost' }
        : { kind: 'unanswered', stopped: false, restart: 'unknown', restartWhy: 'stop acknowledgement lost' },
    ]);
  expect(stops).toBe(1);
});

test.each([undefined, 'the cause ledger is unreadable'])(
  'E: an unknown stop report keeps its uncertainty in lead and owner words (%s)',
  async reason => {
    const { buildLeadReport, leadMessage, leadOwnerNotice } = await import('../../daemon/lib/lead-report.ts');
    const report = buildLeadReport(
      { id: 'f', name: 'ferret' },
      { kind: 'unanswered', stopped: false, stopUnknown: true, ...(reason === undefined ? {} : { stopWhy: reason }) },
    );
    expect(report.happened).toContain('unknown');
    expect(report.happened).toContain('will not claim it stopped');
    expect(report.why).toContain(reason ?? 'could not both be confirmed');
    expect(leadMessage(report)).toContain(report.happened);
    expect(leadOwnerNotice(report).subject).toContain('unknown');
  },
);
