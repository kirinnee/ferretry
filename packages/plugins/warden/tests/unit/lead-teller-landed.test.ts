import { expect, test } from 'bun:test';
import feature from '../../daemon/features/020-lead-teller.feature.ts';
import { fakeKernel, wardenConfig } from '../support/kernel.ts';
import { session } from './sweep-harness.ts';

/**
 * The lead's letter about a move that LANDED on a login and failed after it, over the real teller: the ferret stands on the NEW login by
 * definition, and is no longer rate limited, so "it left the login it was on" must not read as "over" and drop the letter.
 */
const view = (id: string, agent: string, parent?: string) => {
  const base = session({ id, status: 'running', mode: 'auto' });
  return { ...base, config: { ...base.config, agent, ...(parent ? { parent } : {}) } };
};

function world() {
  const w: { sent: string[]; now: number; t: any } = {
    sent: [],
    now: Date.parse('2026-12-22T09:00:00Z'),
    t: undefined,
  };
  const late: any = { outage: { offlineNow: async () => false, offlineKnown: () => false }, chatLeads: { take: async () => false } };
  const { kernel } = fakeKernel({ config: wardenConfig() });
  feature.register({
    host: { accounts: () => ({ ownerHold: () => false }), pulls: () => ({ ciRuns: async () => undefined }) },
    kernel,
    conversation: {
      send: async (_id: string, request: { message?: string }) => {
        w.sent.push(request.message ?? '');
        return { ok: true, value: { fate: 'delivered' } };
      },
    },
    asks: { find: async () => ({ rows: [] }) },
    nowMs: () => w.now,
    agenda: { noticeOutcome: async () => ({ write: 'created' }) },
    // The child now stands on claude-b; it was moved there from claude-a.
    fleetNow: async () => [view('child', 'claude-b', 'boss'), view('boss', 'claude-a')],
    late,
    currentConfig: async () => ({ enabled: true }),
    ferrets: { get: async () => ({ state: 'working', stateAt: '2026-12-22T08:50:00.000Z' }) },
  } as any);
  w.t = late.leadTeller;
  return w;
}

const cause = (landed?: 'ended' | 'unfed') =>
  ({
    kind: 'cannot_move',
    from: 'claude-a',
    because: 'claude-a hit its usage limit',
    why: {
      code: 'move_refused',
      to: 'claude-b',
      reason: 'the new turn could not be typed',
      ...(landed === undefined ? {} : { landed }),
    },
  }) as const;

test.each(['ended', 'unfed'] as const)(
  'a move that LANDED (%s) is told to the lead once, though the ferret is no longer on the login it left',
  async landed => {
    const w = world();

    await w.t.tell({ sessionId: 'child', causeKey: `landed:${landed}`, cause: cause(landed) });
    await w.t.reconcile();
    await w.t.reconcile();

    // One letter; its words are the lead-report's (lead-report.test.ts reads them whole): what is sent here is the pointer to them.
    expect(w.sent.length).toBe(1);
  },
);

test('a move that was refused without landing is still dropped once the ferret has left that login (as before)', async () => {
  const w = world();

  await w.t.tell({ sessionId: 'child', causeKey: 'refused', cause: cause() });
  await w.t.reconcile();

  expect(w.sent).toEqual([]);
});
