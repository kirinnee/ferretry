import { afterAll, describe, expect, test } from 'bun:test';
import { type AgendaFerretsContext, AgendaSnapshotSchema } from '@ferretry/core-asks/contract';
import { asksHalf } from '../../../../asks/tests/support/daemon/asks-half.ts';
import { InputAgentNotifierAdapter, InputAsksAdapter, leadTellSendId } from '../../../daemon/adapters/inputs/asks.ts';
import { byItselfOf } from '../../../daemon/inputs.ts';
import { SESSION } from '../../unit/daemon/inputs/grant-fixtures.ts';
import { SUDO_RAISE, world } from '../../unit/daemon/inputs/world.ts';

/**
 * A REQUEST OF A FERRET BY ITSELF THAT NOBODY ANSWERS, ALL REAL PARTS: how long it stands is told to its lead, and when it runs out nothing
 * ends unseen: the nearest live lead is told once (by id), or, with nobody live above, Ferretry's own item says it in words.
 *
 *   the real Asks half (its rule, over a made-up lineage) -> the Vault's real view of it -> the Vault's real input service and Asks adapter.
 *
 * Only the places that hold bytes are not real. `tess` has a live lead `lead`; `solo` works by itself with nobody above; `ada` is the
 * owner's own ferret; `ghost` is not known to Ferrets at all (the rule cannot read it).
 */
const TESS = SESSION;
const FERRETS: Record<string, { lead?: string; callsign?: string; mode: string; birth: string; live: boolean }> = {
  lead: { callsign: 'lizzette', mode: 'interactive', birth: 'person', live: true },
  [TESS]: { lead: 'lead', callsign: 'tess', mode: 'auto', birth: 'agent', live: true },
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

async function chain() {
  const half = await asksHalf({ 'agenda.context:ferrets': ferrets });
  halves.push(half);
  const view = half.asksV2For('vault');
  const toldLead: { ferret: string; message: string; sendId: string }[] = [];
  const queued = (view as { tell?: typeof view.tell }).tell;
  const recorded = {
    ...view,
    tell: async (ferret: string, text: string, sendId: string) => {
      // The message to a LEAD (the adapter's); what the service tells the ferret itself is not this.
      if (sendId.startsWith('input-lead-')) toldLead.push({ ferret, message: text, sendId });
      return (await queued?.(ferret, text, sendId)) ?? 'queued';
    },
  } as typeof view;
  const adapter = new InputAsksAdapter(recorded, {} as never);
  const w = world({
    sessions: [TESS, 'solo', 'ada', 'ghost'],
    byItselfFrom: byItselfOf(recorded),
    reachOwner: async (session, card, id, standsMs) => await adapter.reachOwner(session, card, id, standsMs),
    expired: async (session, card, id) => await adapter.expired(session, card, id),
    notifier: new InputAgentNotifierAdapter(recorded),
  });
  /** What stands on a ferret's own list for the owner: Ferretry's own items about it. */
  const items = async (ferret: string) => {
    const answer = await half.call('GET /v1/ferrets/:ferretId/agenda', { ferretId: ferret });
    // A ferret nobody knows has no list at all: nothing stands for it.
    return answer.status === 200 ? AgendaSnapshotSchema.parse(answer.json()).items : [];
  };
  /** The owner never comes: the request's own time passes and the service sweeps. */
  const runOut = async () => {
    w.clock.ms += 3_600_000;
    await w.service.sweep();
  };
  return { w, toldLead, items, runOut };
}

describe('a request nobody answers (all real parts)', () => {
  test('with a live lead above: told how long it stands, and told once more, by id, when it runs out; nothing else is raised', async () => {
    const c = await chain();
    await c.w.service.raise(TESS, SUDO_RAISE);
    expect(c.toldLead.map(sent => sent.ferret)).toEqual(['lead']);
    // The standing time is in the lead's own words (the default request stands for ten minutes).
    expect(c.toldLead[0]?.message).toContain('it stands for 10 minutes');
    expect(c.toldLead[0]?.message).toContain('is never shown to you');
    await c.runOut();
    expect(c.toldLead.map(sent => sent.ferret)).toEqual(['lead', 'lead']);
    expect(c.toldLead[1]?.sendId).toBe(`${leadTellSendId(TESS, c.w.cards[0]?.requestId ?? '')}:expired`);
    expect(c.toldLead[1]?.message).toContain('Nobody answered in time');
    // a lead is told; the owner's list gets no second item
    expect((await c.items(TESS)).filter(item => item.raisedBy === 'daemon' && item.kind === 'reply')).toEqual([]);
    expect(JSON.stringify(c.toldLead)).not.toContain('hunter2');
    // running out again (a second sweep) says nothing more
    await c.w.service.sweep();
    expect(c.toldLead).toHaveLength(2);
  });

  test('with nobody above: nobody is told; when it runs out Ferretry puts the question in words as its own item for that ferret', async () => {
    const c = await chain();
    await c.w.service.raise('solo', SUDO_RAISE);
    expect(c.toldLead).toEqual([]);
    await c.runOut();
    expect(c.toldLead).toEqual([]);
    const rows = (await c.items('solo')).filter(item => item.kind === 'reply');
    expect(rows).toHaveLength(1);
    expect(rows[0]?.subject).toContain('solo');
    expect(rows[0]?.why).toContain('NOT been done');
  });

  test('Asks failing under it: neither the start nor the end of a request throws, and nobody is told', async () => {
    const c = await chain();
    const broken = new InputAsksAdapter(
      {
        ownerReach: async () => {
          throw new Error('Asks is down');
        },
      } as never,
      {} as never,
    );
    const card = {
      requestId: 'r'.repeat(32),
      title: 'Input',
      ask: 'sudo',
      prompt: 'Password:',
      blocking: true,
      expiresAt: '2099-01-01T00:00:00.000Z',
    };
    await expect(broken.reachOwner(TESS, card as never, 'A1' as never, 600_000)).resolves.toBeUndefined();
    await expect(broken.expired(TESS, card as never, 'A1' as never)).resolves.toBeUndefined();
    expect(c.toldLead).toEqual([]);
  });

  test('the owner’s own ferret and a ferret nobody can read: nobody is told and nothing is raised, at the start or at the end', async () => {
    for (const ferret of ['ada', 'ghost']) {
      const c = await chain();
      await c.w.service.raise(ferret, SUDO_RAISE);
      await c.runOut();
      expect(c.toldLead).toEqual([]);
      expect((await c.items(ferret)).filter(item => item.kind === 'reply')).toEqual([]);
    }
  });
});
