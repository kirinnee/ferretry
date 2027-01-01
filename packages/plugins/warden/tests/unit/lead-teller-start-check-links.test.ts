import { expect, test } from 'bun:test';
import feature from '../../daemon/features/020-lead-teller.feature.ts';
import { fakeKernel, wardenConfig } from '../support/kernel.ts';
import { session } from './sweep-harness.ts';
const view = (id: string, parent?: string) => {
  const base = session({ id, status: 'running', mode: 'auto' });
  return { ...base, config: { ...base.config, agent: 'a', ...(parent ? { parent } : {}) } };
};
const stateAt = '2026-12-22T08:50:00.000Z';
function world(o: any = {}) {
  const w: any = {
    on: true,
    held: false,
    link: true,
    now: Date.parse('2026-12-22T09:00:00Z'),
    sent: [] as any[],
    ferret: { state: 'starting', stateAt },
    ...o,
  };
  const late: any = {
    outage: { offlineNow: async () => !w.link, offlineKnown: () => !w.link },
    chatLeads: { take: async () => false },
  };
  const { kernel } = fakeKernel({ config: wardenConfig() });
  feature.register({
    host: { accounts: () => ({ ownerHold: () => w.held }), pulls: () => ({ ciRuns: async () => w.runs?.() }) },
    kernel,
    conversation: {
      send: async () => {
        w.sent.push({ on: w.on, link: w.link, state: w.ferret.state });
        return { ok: true, value: { fate: 'delivered' } };
      },
    },
    asks: { find: async () => ({ rows: [] }) },
    nowMs: () => w.now,
    agenda: { noticeOutcome: async () => ({ write: 'created' }) },
    fleetNow: async () => [view('child', 'boss'), view('boss')],
    late,
    currentConfig: async () => ({ enabled: w.on }),
    ferrets: { get: async () => w.ferret },
  } as any);
  w.t = late.leadTeller;
  w.mem = late.leadMemory;
  return w;
}
const slow = {
  sessionId: 'child',
  causeKey: `starting:child@${stateAt}`,
  cause: { kind: 'slow_start', startingMin: 10, asOf: '2026-12-22T09:00:00.000Z' },
  still: { ferret: 'child', stateAt },
} as any;
test('A: slow_start queued behind a held lead is not sent after Warden is switched off', async () => {
  const w = world({ held: true });
  await w.t.tell(slow);
  await w.t.reconcile();
  expect(w.sent).toEqual([]);
  w.held = false;
  w.on = false;
  w.now += 6 * 60_000;
  await w.t.reconcile();
  expect(w.sent).toEqual([]);
});
test('B: link lost between the two re-reads keeps the row for the next online sweep', async () => {
  const w = world();
  let reads = 0;
  w.t.ports.stillTrue = async () => {
    reads++;
    if (reads === 2) {
      w.link = false;
    }
    return w.link;
  }; // unreadable base => false
  await w.t.tell(slow);
  await w.t.reconcile();
  expect(w.sent).toEqual([]);
  w.link = true;
  w.now += 6 * 60_000;
  w.t.ports.stillTrue = async () => true;
  await w.t.reconcile();
  expect(w.sent.length).toBe(1);
});
test('C: control, ready ferret is dropped; starting is sent once', async () => {
  const a = world();
  await a.t.tell(slow);
  a.ferret = { state: 'idle', stateAt };
  await a.t.reconcile();
  expect(a.sent).toEqual([]);
  const b = world();
  await b.t.tell(slow);
  await b.t.reconcile();
  b.now += 6 * 60_000;
  await b.t.reconcile();
  expect(b.sent.length).toBe(1);
});
