import { describe, expect, test } from 'bun:test';
import type { AgendaBoardContext, AgendaFerretsContext } from '../../../contract/index.ts';
import { MACHINE_AGENDA_ID } from '../../../contract/snapshot/agenda.ts';
import { agendaContext } from '../../../daemon/adapters/agenda-context.ts';
import { coverOf } from '../../../daemon/lib/routes/visibility.ts';
import { ownerReachOf, subFerretRefusal } from '../../../daemon/lib/sub-ferret/index.ts';
import { asksRig } from '../../support/daemon/asks-db-rig.ts';

/**
 * The agenda context Asks binds from `agenda.context`, read the way the daemon reads it: each half is looked up again
 * at every call, and the bound reach is what `coverOf` (the rule for what a ferret reads of a Warden ask) is handed.
 * The Ferrets half here is a real lead chain over real ferret records; only the registry that holds them is in memory.
 */
const leads: Record<string, string> = {
  investigator: 'lead',
  child: 'investigator',
  lead: 'owner-ferret',
  loop: 'loop',
};
const origins: Record<string, 'warden' | 'owner'> = { investigator: 'warden', lead: 'owner', child: 'owner' };

const ferrets: AgendaFerretsContext = {
  has: async id => id in leads || id === 'owner-ferret',
  leadOf: async id => (id === 'loop' ? 'loop' : leads[id]),
  addressOf: async id => (id === 'lead' ? 'lizzette' : id),
  get: async id => (id in origins ? ({ id, mode: 'auto', updatedAt: '1', origin: origins[id] } as never) : undefined),
  all: async () => Object.keys(leads),
};
const board: AgendaBoardContext = {
  focusOf: async ferret => (ferret === 'lead' ? ({ id: 'F12' } as never) : null),
};
const bind = (halves: { ferrets?: AgendaFerretsContext; board?: AgendaBoardContext }) =>
  agendaContext(
    key => (key === 'ferrets' ? (halves.ferrets ?? 'unavailable') : (halves.board ?? 'unavailable')) as never,
  );

describe('the agenda context Asks binds from agenda.context, over real lineage', () => {
  test('which ferrets exist: the machine agenda and a known ferret do; an unknown one, a failing read and no Ferrets do not', async () => {
    const ctx = bind({ ferrets });
    expect(await ctx.sessions.has(MACHINE_AGENDA_ID)).toBe(true);
    expect(await ctx.sessions.has('lead')).toBe(true);
    expect(await ctx.sessions.has('ghost')).toBe(false);
    expect(await bind({}).sessions.has('lead')).toBe(false);
    expect(await bind({}).sessions.has(MACHINE_AGENDA_ID)).toBe(true);
    const down = bind({ ferrets: { ...ferrets, has: async () => Promise.reject(new Error('down')) } });
    expect(await down.sessions.has('lead')).toBe(false);
  });

  test('who started whom: the lead, the address, and a lineage that cannot be read is said so and refuses a raise', async () => {
    const ctx = bind({ ferrets });
    expect(await ctx.subFerrets.leadOf('child')).toBe('investigator');
    expect(await bind({}).subFerrets.leadOf('child')).toBeUndefined();
    expect(await ctx.subFerrets.addressOf('lead')).toBe('lizzette');
    expect(await bind({}).subFerrets.addressOf('lead')).toBe('lead');
    expect(await ctx.subFerrets.readable?.('child')).toBe(true);
    expect(await ctx.subFerrets.lineage?.('child')).toEqual({ readable: true, lead: 'investigator' });
    const down = bind({ ferrets: { ...ferrets, leadOf: async () => Promise.reject(new Error('down')) } });
    expect(await down.subFerrets.lineage?.('child')).toEqual({ readable: false });
    expect(await subFerretRefusal(down.subFerrets, 'child', 'raise agenda items')).not.toBeNull();
    expect(await subFerretRefusal(ctx.subFerrets, 'child', 'raise agenda items')).not.toBeNull();
    expect(await subFerretRefusal(ctx.subFerrets, 'owner-ferret', 'raise agenda items')).toBeNull();
  });

  test('a focus task comes from Board; with Board off a ferret has none', async () => {
    expect(await bind({ board }).focus.focusOf('lead')).toEqual({ id: 'F12' });
    expect(await bind({ board }).focus.focusOf('child')).toBeNull();
    expect(await bind({ ferrets }).focus.focusOf('lead')).toBeNull();
  });

  test('reach.mayTouch: the ferret itself or a ferret whose lead chain reaches it; an unreadable chain reaches nobody', async () => {
    const reach = bind({ ferrets }).reach;
    expect(await reach.mayTouch('child', 'child')).toBe(true);
    expect(await reach.mayTouch('lead', 'child')).toBe(true);
    expect(await reach.mayTouch('child', 'lead')).toBe(false);
    expect(await reach.mayTouch('stranger', 'child')).toBe(false);
    // A chain that loops on itself is cut at the depth bound instead of walked for ever.
    expect(await reach.mayTouch('stranger', 'loop')).toBe(false);
    expect(await bind({}).reach.mayTouch('child', 'child')).toBe(false);
  });

  test('reach.startedByWarden: only a ferret Ferrets records as the Warden’s; Ferrets that cannot answer says it IS (the safe side)', async () => {
    const reach = bind({ ferrets }).reach;
    expect(await reach.startedByWarden('investigator')).toBe(true);
    expect(await reach.startedByWarden('lead')).toBe(false);
    // Ferrets off, a read that fails, or a ferret it cannot read (`get` says undefined): read as the Warden's, never plain.
    expect(await reach.startedByWarden('ghost')).toBe(true);
    expect(await bind({}).reach.startedByWarden('investigator')).toBe(true);
    expect(await bind({}).reach.startedByWarden('lead')).toBe(true);
    const down = bind({ ferrets: { ...ferrets, get: async () => Promise.reject(new Error('down')) } });
    expect(await down.reach.startedByWarden('lead')).toBe(true);
  });

  test('with Ferrets unavailable a ferret caller reads an ask a ferret raised as omitted, not plain', async () => {
    const reach = bind({}).reach;
    const row = {
      raiser: 'plugin',
      raised_by: 'agent',
      from_ferret: 'investigator',
      about_kind: 'ferret',
      about_ref: 'child',
    } as never;
    expect(await coverOf(reach, 'lead', 'lead', row)).toBe('omit');
    // The owner and a device read everything whatever Ferrets says.
    expect(await coverOf(reach, undefined, 'lead', row)).toBe('plain');
  });

  test('handed to the Warden-ask visibility rule: a lead reads its investigator’s notice projected, a stranger not at all', async () => {
    const reach = bind({ ferrets }).reach;
    const row = {
      raiser: 'plugin',
      raised_by: 'agent',
      from_ferret: 'investigator',
      about_kind: 'ferret',
      about_ref: 'child',
    } as never;
    expect(await coverOf(reach, undefined, 'lead', row)).toBe('plain');
    expect(await coverOf(reach, 'lead', 'lead', row)).toBe('project');
    expect(await coverOf(reach, 'stranger', 'lead', row)).toBe('omit');
  });
});

describe('the rule and the delivery, over the real binding and a real store: a lead is told by its ID', () => {
  // `lead` is a ferret whose callsign (`lizzette`) is not its id; `child` is an autonomous helper of it; `lead` is the owner's own.
  const reachFerrets: AgendaFerretsContext = {
    ...ferrets,
    get: async id =>
      id === 'lead'
        ? ({ id, mode: 'interactive', birth: 'person', updatedAt: '1', live: true } as never)
        : id === 'child'
          ? ({ id, mode: 'auto', birth: 'agent', updatedAt: '1', live: true } as never)
          : undefined,
    leadOf: async id => (id === 'child' ? 'lead' : undefined),
  };

  test('the rule answers the call name for the sentence and the id for tell; the vault’s view queues the message to that ID', async () => {
    const rig = await asksRig();
    try {
      const reach = await ownerReachOf(bind({ ferrets: reachFerrets }).subFerrets, 'child');
      if (reach.allowed) throw new Error('an autonomous helper must be refused');
      expect(reach.lead).toBe('lizzette');
      expect(reach.leadId).toBe('lead');
      expect(reach.sentence).toContain('fy send lizzette');
      const sent = await rig
        .service()
        .view('vault')
        .tell?.(reach.leadId ?? '', 'Your helper needs a decision.', 'send-1');
      expect(sent).toBe('queued');
      const queued = await rig.db().read<{ payload: string }>('SELECT payload FROM outbox LIMIT 5');
      const rows = queued.ok ? queued.value.map(row => JSON.parse(row.payload) as { ferret: string }) : [];
      expect(rows.map(row => row.ferret)).toEqual(['lead']);
    } finally {
      await rig.dispose();
    }
  });
});
