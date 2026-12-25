import { afterAll, describe, expect, test } from 'bun:test';
import { type AgendaFerretsContext, AgendaSnapshotSchema } from '@ferretry/core-asks/contract';
import { asksHalf } from '../../../../../../core/asks/tests/support/daemon/asks-half.ts';
import { phoneReachOf } from '../../../../daemon/adapters/phone-approval/reach.ts';
import { phoneWorld } from '../../../unit/daemon/phone-approval/world.ts';

/**
 * A PHONE APPROVAL OF A FERRET BY ITSELF, WITH THE REAL RULE: Asks' rule (the real half, over a made-up lineage) read through Accounts' own
 * view of it, `phoneReachOf` (what `rules.ts` calls), the real approval service, and the real queue of the lead.
 *
 * `tess` has a live lead `lead` (callsign `lizzette`); `solo` works by itself with nobody above; `ada` is the owner's own ferret; `ghost`
 * is not known to Ferrets at all (the rule cannot read it).
 */
const FERRETS: Record<string, { lead?: string; callsign?: string; mode: string; birth: string; live: boolean }> = {
  lead: { callsign: 'lizzette', mode: 'interactive', birth: 'person', live: true },
  tess: { lead: 'lead', callsign: 'tess', mode: 'auto', birth: 'agent', live: true },
  solo: { callsign: 'solo', mode: 'auto', birth: 'person', live: true },
  ada: { callsign: 'ada', mode: 'interactive', birth: 'person', live: true },
};
const ferrets: AgendaFerretsContext = {
  has: async id => id in FERRETS,
  leadOf: async id => FERRETS[id]?.lead,
  addressOf: async id => FERRETS[id]?.callsign ?? id,
  get: async id =>
    FERRETS[id] === undefined
      ? undefined
      : ({ id, mode: FERRETS[id].mode, birth: FERRETS[id].birth, live: FERRETS[id].live, updatedAt: '1' } as never),
  all: async () => Object.keys(FERRETS),
};

const halves: Awaited<ReturnType<typeof asksHalf>>[] = [];
afterAll(async () => {
  for (const half of halves) await half.close();
});

async function rig() {
  const half = await asksHalf({ 'agenda.context:ferrets': ferrets });
  halves.push(half);
  const view = half.asksV2For('accounts');
  const toldLead: { lead: string; text: string; sendId: string }[] = [];
  const reachFrom = {
    // exactly as `rules.ts` wires it
    byItself: async (ferret: string) => phoneReachOf(await view.ownerReach?.(ferret).catch(() => undefined)),
    tell: async (lead: string, text: string, sendId: string) => {
      toldLead.push({ lead, text, sendId });
      await view.tell?.(lead, text, sendId);
    },
    passToOwner: async (ferret: string, question: string) => void (await view.passToOwner?.(ferret, question)),
  };
  const w = await phoneWorld({ reachFrom, callsign: 'Willow' });
  /** What stands on a ferret's own list for the owner as a question in words (Ferretry's own item about it). */
  const items = async (ferret: string) => {
    const answer = await half.call('GET /v1/ferrets/:ferretId/agenda', { ferretId: ferret });
    // A ferret nobody knows has no list at all: nothing stands for it.
    return answer.status === 200
      ? AgendaSnapshotSchema.parse(answer.json()).items.filter(item => item.kind === 'reply')
      : [];
  };
  return { w, toldLead, items };
}

describe('the phone approval of a ferret by itself, through the real rule', () => {
  test('with a live lead above: no push, the lead is told by its id once, and once more when the approval runs out', async () => {
    const c = await rig();
    const view = await c.w.raiseBrowser('tess', { waitSeconds: 30 });
    expect(c.w.pushes).toEqual([]);
    expect(c.toldLead.map(sent => sent.lead)).toEqual(['lead']);
    expect(c.toldLead[0]?.sendId).toBe(`phone-lead-${view.id}`);
    await c.w.time.advance(36_000);
    expect(c.toldLead.map(sent => sent.lead)).toEqual(['lead', 'lead']);
    expect(c.toldLead[1]?.sendId).toBe(`phone-lead-${view.id}-expired`);
    expect(await c.items('tess')).toEqual([]);
  });

  test('with nobody above: no push, nobody is told; when it runs out Ferretry puts it in words as its own item for the ferret', async () => {
    const c = await rig();
    await c.w.raiseBrowser('solo', { waitSeconds: 30 });
    expect(c.w.pushes).toEqual([]);
    expect(c.toldLead).toEqual([]);
    await c.w.time.advance(36_000);
    const rows = await c.items('solo');
    expect(rows).toHaveLength(1);
    expect(rows[0]?.subject).toContain('solo');
    expect(rows[0]?.why).toContain('could not sign in');
  });

  test('the owner’s own ferret is pushed as ever and nobody is told; a ferret nobody can read gets no push and nothing is raised', async () => {
    const own = await rig();
    await own.w.raiseBrowser('ada', { waitSeconds: 30 });
    expect(own.w.pushes).toHaveLength(1);
    expect(own.toldLead).toEqual([]);
    const unread = await rig();
    await unread.w.raiseBrowser('ghost', { waitSeconds: 30 });
    await unread.w.time.advance(36_000);
    expect(unread.w.pushes).toEqual([]);
    expect(unread.toldLead).toEqual([]);
    expect(await unread.items('ghost')).toEqual([]);
  });
});
