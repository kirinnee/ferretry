import { describe, expect, it } from 'bun:test';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { Connectivity } from '../../daemon/lib/connectivity.ts';
import { createWardenRemedies } from '../../daemon/remedies.ts';
import { wardenAsks } from '../support/asks.ts';
import { boardOf, orphanView } from './board-fixtures.ts';
import { enabled, harness, NOW, session } from './sweep-harness.ts';

/** REAL Connectivity + REAL remedies (wired as features/shared.ts wires them), fake network, clock and ferrets. */
function world(options: Parameters<typeof harness>[0]) {
  const w = { up: true, now: NOW };
  const c = new Connectivity({
    probe: async () => (w.up ? 'answered' : 'failed'),
    hosts: ['a', 'b'],
    nowMs: () => w.now,
    after: () => () => undefined,
    store: { read: async () => [], update: async change => change([]) },
    journal: () => undefined,
    armed: () => true,
  });
  const gate = { offlineNow: async () => await c.offlineNow(), offlineKnown: () => c.offlineKnown() };
  const s = harness({
    ...options,
    now: () => w.now,
    offline: async f => await (f ? c.offlineFresh() : c.offlineNow()),
    offlineKnown: () => c.offlineKnown(),
  });
  const ferrets = new FakeFerrets();
  for (const id of ['lead', 'worker', 's1']) ferrets.add({ id: ferretId(id), state: 'working' });
  const conversation = fakeConversation();
  const sent: string[] = [];
  const send = conversation.send.bind(conversation);
  (conversation as { send: typeof conversation.send }).send = async (...a) => {
    sent.push(String(a[0]));
    return await send(...a);
  };
  const closed: string[] = [];
  const { asks } = wardenAsks();
  const { remedies } = createWardenRemedies({
    launchKey: async id => await ferrets.handle(id as never),
    nowMs: () => w.now,
    ferrets,
    asks,
    conversation,
    acted: () => undefined,
    browsers: () =>
      ({
        closeLeftoverBrowsers: async (id: string) => {
          closed.push(id);
          return { closed: 1, leftAlone: [] };
        },
      }) as never,
    gate: () => gate,
  });
  Object.assign(s.ports.remedies, { nudge: remedies.nudge, closeLeftoverBrowsers: remedies.closeLeftoverBrowsers });
  return { w, c, gate, s, sent, closed };
}

describe('4132 r5: callers of a gated port that take a refusal for a failure', () => {
  it('ORPHAN found while offline: must not go to the owner instead of the lead', async () => {
    const t = world({
      config: enabled(),
      board: { read: async () => boardOf(orphanView()), focusCard: async () => undefined },
      fleet: [
        session({ id: 'worker', status: 'stopped' }),
        session({
          id: 'lead',
          status: 'awaiting_user',
          state: { lastActivityAt: new Date(NOW - 60_000).toISOString() },
        }),
      ],
    });
    t.w.up = false;
    await t.s.service.run({ force: false });
    const opened = t.s.orphanItem.opened;
    t.w.up = true;
    t.w.now += 60_000;
    await t.s.service.run({ force: false });
    t.w.now += 60_000;
    await t.s.service.run({ force: false });
    expect({ opened, lead: t.sent }).toEqual({ opened: 0, lead: ['lead'] });
  });
  it('LEFTOVER browser due while offline: must be closed after the link returns', async () => {
    const t = world({
      config: enabled(),
      fleet: [
        {
          ...session({ id: 's1', status: 'running', state: { turnState: 'your-turn' } }),
          leftoverBrowserSince: new Date(NOW - 30 * 60_000).toISOString(),
        } as never,
      ],
    });
    t.w.up = false;
    await t.s.service.run({ force: false });
    t.w.up = true;
    for (let i = 0; i < 3; i++) {
      t.w.now += 60_000;
      await t.s.service.run({ force: false });
    }
    expect(t.closed).toContain('s1');
  });
  it('control, online: both are done', async () => {
    const t = world({
      config: enabled(),
      board: { read: async () => boardOf(orphanView()), focusCard: async () => undefined },
      fleet: [
        session({ id: 'worker', status: 'stopped' }),
        session({
          id: 'lead',
          status: 'awaiting_user',
          state: { lastActivityAt: new Date(NOW - 60_000).toISOString() },
        }),
        {
          ...session({ id: 's1', status: 'running', state: { turnState: 'your-turn' } }),
          leftoverBrowserSince: new Date(NOW - 30 * 60_000).toISOString(),
        } as never,
      ],
    });
    await t.s.service.run({ force: false });
    expect({ sent: t.sent, closed: t.closed, opened: t.s.orphanItem.opened }).toEqual({
      sent: ['lead'],
      closed: ['s1'],
      opened: 0,
    });
  });
});
