import { describe, expect, test } from 'bun:test';
import type { AgendaBoardContext, AgendaFerretsContext } from '../../../contract/index.ts';
import { MACHINE_AGENDA_ID } from '../../../contract/snapshot/agenda.ts';
import { agendaContext } from '../../../daemon/adapters/agenda-context.ts';
import { coverOf } from '../../../daemon/lib/routes/visibility.ts';
import { subFerretRefusal } from '../../../daemon/lib/sub-ferret/index.ts';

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

  test('look: background and running as Ferrets says; a ferret nobody knows is undefined, and one that cannot be read is a rejection', async () => {
    const known: Record<string, object> = {
      helper: { background: true, live: true },
      ended: { background: true, live: false },
      // A record that says neither: not in the background, and running, so nothing of it is refused or lost on a guess.
      bare: {},
    };
    const { look } = bind({
      ferrets: {
        ...ferrets,
        get: async id => (id in known ? ({ id, mode: 'auto', updatedAt: '1', ...known[id] } as never) : undefined),
      },
    });
    expect(await look('helper')).toEqual({ background: true, live: true });
    expect(await look('ended')).toEqual({ background: true, live: false });
    expect(await look('bare')).toEqual({ background: false, live: true });
    expect(await look('ghost')).toBeUndefined();
    await expect(bind({}).look('helper')).rejects.toThrow('the ferrets cannot be read');
  });

  test('facts: whether a ferret ended for good, its project and who started it; a ferret nobody knows, no Ferrets, or one that cannot be read are undefined (living)', async () => {
    const known: AgendaFerretsContext = {
      ...ferrets,
      get: async id =>
        id === 'gone'
          ? ({ id, mode: 'auto', updatedAt: '1', ended: true, projectId: 'garden', parent: 'lead' } as never)
          : id === 'lead'
            ? ({ id, mode: 'auto', updatedAt: '1', projectId: 'garden' } as never)
            : id === 'busy'
              ? ({ id, mode: 'auto', updatedAt: '1' } as never)
              : id === 'rests'
                ? ({
                    id,
                    mode: 'interactive',
                    updatedAt: '1',
                    live: false,
                    stoppedAt: '2026-12-01T00:00:00.000Z',
                  } as never)
                : undefined,
    };
    const { facts } = bind({ ferrets: known });
    expect(await facts?.('gone')).toEqual({ ended: true, project: 'garden', parent: 'lead' });
    expect(await facts?.('busy')).toEqual({ ended: false });
    // Only a person's own ferret says its mode: a summary that names none is automatic.
    expect(await facts?.('rests')).toEqual({
      ended: false,
      stoppedAt: '2026-12-01T00:00:00.000Z',
      mode: 'interactive',
    });
    expect(await facts?.('ghost')).toBeUndefined();
    expect(await bind({}).facts?.('gone')).toBeUndefined();
    const down = bind({ ferrets: { ...known, get: async () => Promise.reject(new Error('down')) } });
    expect(await down.facts?.('gone')).toBeUndefined();
  });

  test('the project a ferret was started in: from its record; none for one that names none, one nobody knows, one that cannot be read and no Ferrets', async () => {
    const known: Record<string, object> = { started: { projectId: 'garden' }, plain: {} };
    const get: AgendaFerretsContext['get'] = async id =>
      id in known ? ({ id, mode: 'auto', updatedAt: '1', ...known[id] } as never) : undefined;
    const ctx = bind({ ferrets: { ...ferrets, get } });
    expect(await ctx.projectOf('started')).toBe('garden');
    expect(await ctx.projectOf('plain')).toBeUndefined();
    expect(await ctx.projectOf('ghost')).toBeUndefined();
    const down = bind({ ferrets: { ...ferrets, get: async () => Promise.reject(new Error('down')) } });
    expect(await down.projectOf('started')).toBeUndefined();
    expect(await bind({}).projectOf('started')).toBeUndefined();
  });

  test('the project of a ferret whose record names none: the Board’s answer, for a helper its root lead’s and only when its own is the same', async () => {
    const chain = (length: number): Record<string, object> =>
      Object.fromEntries(Array.from({ length }, (_, at) => [`link-${at}`, { parent: `link-${at + 1}` }]));
    const known: Record<string, object> = {
      amber: {},
      kale: { parent: 'amber' },
      lime: { parent: 'kale' },
      stray: { parent: 'amber' },
      loose: {},
      silent: {},
      orphan: { parent: 'ghost' },
      torn: { parent: 'unread' },
      ring: { parent: 'ring' },
      ...chain(200),
      watcher: { origin: 'warden' },
      wren: { parent: 'watcher' },
    };
    const projects: Record<string, string> = { loose: 'unfiled', stray: 'orchard' };
    const get: AgendaFerretsContext['get'] = async id => {
      if (id === 'unread') throw new Error('its record cannot be read');
      return id in known ? ({ id, mode: 'auto', updatedAt: '1', ...known[id] } as never) : undefined;
    };
    const projectOf = async (id: string) => {
      if (id === 'silent') throw new Error('git did not say');
      return projects[id] ?? 'garden';
    };
    const ctx = bind({ ferrets: { ...ferrets, get }, board: { ...board, projectOf } });
    const answers = Object.fromEntries(
      await Promise.all(
        [
          'amber',
          'kale',
          'lime',
          'stray',
          'loose',
          'silent',
          'orphan',
          'torn',
          'ring',
          'link-0',
          'watcher',
          'wren',
        ].map(async id => [id, (await ctx.projectOf(id)) ?? 'none']),
      ),
    );
    expect(answers).toEqual({
      amber: 'garden',
      kale: 'garden',
      lime: 'garden',
      stray: 'none',
      loose: 'none',
      silent: 'none',
      orphan: 'none',
      torn: 'none',
      ring: 'none',
      'link-0': 'none',
      watcher: 'none',
      wren: 'none',
    });
    // The facts of a ferret stand without a project when nobody can say which: it is known, and in none.
    expect(await ctx.facts?.('torn')).toEqual({ ended: false, parent: 'unread' });
    expect(await ctx.facts?.('kale')).toEqual({ ended: false, project: 'garden', parent: 'amber' });
    // With Board off nobody can say it for a record that names none.
    expect(await bind({ ferrets: { ...ferrets, get } }).projectOf('amber')).toBeUndefined();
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
