import { describe, expect, test } from 'bun:test';
import { agendaContext } from '../../../../daemon/adapters/agenda-context.ts';
import { subFerretRefusal } from '../../../../daemon/lib/sub-ferret/index.ts';
import type { AgendaBoardContext, AgendaFerretsContext } from '../../../../contract/index.ts';

const TASK = { id: 'F12' } as never;
const ferrets = (over: Partial<AgendaFerretsContext> = {}): AgendaFerretsContext => ({
  has: async id => id === 'lead' || id === 'child',
  leadOf: async id => (id === 'child' ? 'lead' : undefined),
  addressOf: async id => (id === 'lead' ? 'lizzette' : id),
  get: async id => (id === 'lead' ? { id, mode: 'interactive', updatedAt: '1' } : undefined),
  all: async () => ['lead', 'child'],
  ...over,
});
const board = (over: Partial<AgendaBoardContext> = {}): AgendaBoardContext => ({
  focusOf: async () => TASK,
  ...over,
});
const of = (f?: AgendaFerretsContext, b?: AgendaBoardContext) =>
  agendaContext(key => (key === 'ferrets' ? (f ?? 'unavailable') : (b ?? 'unavailable')) as never);

describe('M3 the agenda context Asks binds from agenda.context', () => {
  test('tasksOf: the Board\'s word; unknown (never "none") while no plugin has tasks or an older one does not say', async () => {
    expect(await of(ferrets(), board({ tasksOf: async id => [`${id}-F1`] })).tasksOf('lead')).toEqual(['lead-F1']);
    expect(await of(ferrets(), board()).tasksOf('lead')).toBeUndefined();
    expect(await of(ferrets()).tasksOf('lead')).toBeUndefined();
  });

  test('sessions: only a ferret that exists has a board; no Ferrets means none does', async () => {
    expect(await of(ferrets()).sessions.has('lead')).toBe(true);
    expect(await of(ferrets()).sessions.has('ghost')).toBe(false);
    expect(await of().sessions.has('lead')).toBe(false);
    expect(await of(ferrets({ has: async () => Promise.reject(new Error('x')) })).sessions.has('lead')).toBe(false);
  });

  test('subFerrets: lineage from Ferrets; unreadable lineage is said, never read as "a lead"', async () => {
    const ctx = of(ferrets());
    expect(await ctx.subFerrets.leadOf('child')).toBe('lead');
    expect(await ctx.subFerrets.leadOf('lead')).toBeUndefined();
    expect(await ctx.subFerrets.addressOf('lead')).toBe('lizzette');
    expect(await ctx.subFerrets.readable?.('child')).toBe(true);
    expect(await of().subFerrets.readable?.('child')).toBe(false);
    const down = of(ferrets({ leadOf: async () => Promise.reject(new Error('down')) }));
    expect(await down.subFerrets.readable?.('child')).toBe(false);
  });

  test('stoppedAt: since when, for good for one that is there no more, nothing for one that stands or cannot be read', async () => {
    const at = '2026-12-28T20:00:00Z';
    const ctx = of(
      ferrets({ get: async id => (id === 'lead' ? { id, mode: 'auto', updatedAt: at, stoppedAt: at } : undefined) }),
    );
    expect(await ctx.stoppedAt('lead')).toBe('2026-12-28T20:00:00.000Z');
    expect(await ctx.stoppedAt('child')).toBeUndefined();
    expect(await ctx.stoppedAt('ghost')).toStartWith('9999-');
    expect(await of(ferrets()).stoppedAt('lead')).toBeUndefined();
    await expect(of().stoppedAt('lead')).rejects.toThrow('cannot be read');
  });

  test('look: background and running as Ferrets says; an older record runs; none for a stranger; a failed read is not a word', async () => {
    const ctx = of(
      ferrets({
        get: async id =>
          id === 'job'
            ? { id, mode: 'auto', updatedAt: '1', background: true, live: false }
            : id === 'lead'
              ? { id, mode: 'auto', updatedAt: '1' }
              : undefined,
      }),
    );
    expect(await ctx.look('job')).toEqual({ background: true, live: false });
    expect(await ctx.look('lead')).toEqual({ background: false, live: true });
    expect(await ctx.look('ghost')).toBeUndefined();
    await expect(of().look('lead')).rejects.toThrow('the ferrets cannot be read');
  });

  test('subFerrets.lineage reads Ferrets ONCE: readable and lead come from the same answer', async () => {
    let reads = 0;
    const counted = of(
      ferrets({
        leadOf: async id => {
          reads += 1;
          return id === 'child' ? 'lead' : undefined;
        },
      }),
    );
    expect(await counted.subFerrets.lineage?.('child')).toEqual({ readable: true, lead: 'lead' });
    expect(reads).toBe(1);
    expect(await counted.subFerrets.lineage?.('lead')).toEqual({ readable: true, lead: undefined });
    expect(await of().subFerrets.lineage?.('child')).toEqual({ readable: false });
    const down = of(ferrets({ leadOf: async () => Promise.reject(new Error('down')) }));
    expect(await down.subFerrets.lineage?.('child')).toEqual({ readable: false });
  });

  test('a provider that answers once and then goes away refuses the raise (fail closed on the second read)', async () => {
    let gone = false;
    const ctx = agendaContext(key =>
      key === 'ferrets'
        ? gone
          ? 'unavailable'
          : ferrets({
              leadOf: async id => {
                gone = true;
                return id === 'child' ? 'lead' : undefined;
              },
            })
        : 'unavailable',
    );
    const refusal = await subFerretRefusal(ctx.subFerrets, 'child', 'raise agenda items');
    expect(refusal).not.toBeNull();
  });

  test('focus comes from Board; absent Board is benign (no focus task)', async () => {
    expect(await of(undefined, board()).focus.focusOf('lead')).toEqual(TASK);
    expect(await of().focus.focusOf('lead')).toBeNull();
  });
});
