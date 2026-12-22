import { expect, test } from 'bun:test';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { createWardenRemedies } from '../../daemon/remedies.ts';
import { gated } from '../../daemon/lib/offline-guard.ts';
import { WardenStuckLadder, type StuckLadderPorts } from '../../daemon/lib/stuck-ladder.ts';
import { DEFAULT_WARDEN_CONFIG } from '../../daemon/lib/protocol.ts';
import type { WardenRuntimeState } from '../../daemon/lib/state.ts';
import { wardenAsks } from '../support/asks.ts';

const NOW = Date.parse('2026-12-20T01:00:00Z');
const config = {
  ...DEFAULT_WARDEN_CONFIG,
  enabled: true,
  mayActAlone: { ...DEFAULT_WARDEN_CONFIG.mayActAlone, nudge: true, restart: false, kill: true },
};
function world() {
  const w = { down: false, now: NOW, lead: [] as any[], keys: 0, stops: 0, sent: 0, live: true };
  const gate = { offlineNow: async () => w.down, offlineKnown: () => w.down };
  const ferrets = new FakeFerrets();
  ferrets.add({ id: ferretId('s1'), state: 'working' });
  const conversation = fakeConversation();
  const send = conversation.send.bind(conversation);
  (conversation as any).send = async (...a: any[]) => {
    w.sent++;
    return await (send as any)(...a);
  };
  const { asks } = wardenAsks();
  const { remedies } = createWardenRemedies({
    launchKey: async () => 'L1',
    nowMs: () => w.now,
    ferrets,
    asks,
    conversation,
    acted: () => undefined,
    gate: () => gate,
  });
  const ports = {
    remedies: {
      ...remedies,
      interrupt: async () =>
        await gated(gate, async () => {
          w.keys++;
          return { pressed: true };
        }),
    },
    stopBaseline: async () => ({ count: 0, last: 'null' }),
    monotonicMs: () => w.now,
    outage: () => gate,
    startCheck: async () => undefined,
    stopped: async () => (w.live ? { state: 'live' } : { state: 'stopped', cause: 'own' }),
    stop: async () =>
      await gated(gate, async () => {
        w.stops++;
        w.live = false;
        return true;
      }),
    start: async () => ({ kind: 'started' }),
    gate: async () => undefined,
    launch: async () => 'L1',
    present: async () => true,
    lead: async (r: unknown) => {
      w.lead.push(r);
      return 'pending';
    },
    journal: { record: () => undefined },
    nowMs: () => w.now,
  } as unknown as StuckLadderPorts;
  const box = { state: {} as WardenRuntimeState };
  const write = async (n: WardenRuntimeState) => {
    box.state = n;
  };
  return { w, ladder: new WardenStuckLadder(ports), box, write };
}
const pressed = (): WardenRuntimeState =>
  ({
    recoveryEpisodes: {
      s1: {
        at: new Date(NOW - 9e5).toISOString(),
        episode: 'e',
        launch: 'L1',
        phase: 'pressed',
        messaged: 'delivered',
        pressedAt: new Date(NOW - 9e5).toISOString(),
        attempts: 1,
      },
    },
  }) as never;

test('NUDGE refused at the call: spends no try, is retried online, and is not taken for a sent nudge', async () => {
  const t = world();
  t.w.down = true;
  const p = await t.ladder.nudge('s1', t.box.state, t.write, undefined, undefined, 'L1');
  expect(t.box.state.recoveryNotes?.s1?.tries ?? 0).toBe(0);
  expect(p.act).toBeUndefined();
  expect(t.box.state.recoveryDelays?.s1).toBeUndefined();
  t.w.down = false;
  for (let i = 0; i < 6; i++) {
    t.w.now += 10 * 60_000;
    const r = await t.ladder.run([], config, t.box.state, t.write);
    t.box.state = r.state;
    await t.ladder.nudge('s1', t.box.state, t.write, undefined, undefined, 'L1');
  }
  expect(t.w.sent).toBeGreaterThan(0);
});
test('INTERRUPT refused at the call: lead not told an Escape may have been pressed; Escape made online', async () => {
  const t = world();
  t.w.down = true;
  const ev = [{ sessionId: 's1', kind: 'interrupt', launch: 'L1' }] as never;
  let p = await t.ladder.run(ev, config, t.box.state, t.write);
  t.w.down = false;
  for (let i = 0; i < 4; i++) {
    t.w.now += 10 * 60_000;
    p = await t.ladder.run(ev, config, p.state, t.write);
  }
  expect({ keys: t.w.keys, lead: t.w.lead.length }).toEqual({ keys: 1, lead: 0 });
});
test('STOP refused at the call: lead not told of an unknown stop; stop made online', async () => {
  const t = world();
  t.w.down = true;
  const ev = [{ sessionId: 's1', kind: 'unanswered', launch: 'L1' }] as never;
  let p = await t.ladder.run(ev, config, pressed(), t.write);
  t.w.down = false;
  for (let i = 0; i < 4; i++) {
    t.w.now += 10 * 60_000;
    p = await t.ladder.run(ev, config, p.state, t.write);
  }
  expect({ stops: t.w.stops }).toEqual({ stops: 1 });
});
test('controls online', async () => {
  const t = world();
  await t.ladder.nudge('s1', {}, t.write, undefined, undefined, 'L1');
  const u = world();
  await u.ladder.run([{ sessionId: 's1', kind: 'interrupt', launch: 'L1' }] as never, config, {}, u.write);
  const v = world();
  await v.ladder.run([{ sessionId: 's1', kind: 'unanswered', launch: 'L1' }] as never, config, pressed(), v.write);
  expect([t.w.sent, u.w.keys, v.w.stops]).toEqual([1, 1, 1]);
});
