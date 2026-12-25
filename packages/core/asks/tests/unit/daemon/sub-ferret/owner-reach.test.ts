import { describe, expect, test } from 'bun:test';
import { StubAsksV2, StubAsksV2Store } from '../../../../contract/testing/v2.ts';
import { agendaContext } from '../../../../daemon/adapters/agenda-context.ts';
import type { AgendaFerretsContext } from '../../../../contract/index.ts';
import { ownerReachOf, type SubFerretDirectory } from '../../../../daemon/lib/sub-ferret/index.ts';

/**
 * MAY THIS FERRET REACH THE OWNER ITSELF: one rule, four rows for every shape of ferret. A ferret that works by itself (mode auto, a lead or
 * none), one whose mode is missing and one nobody can read are refused; the owner's own (interactive) is allowed, and the SAME ferret changes
 * its answer with its mode alone. Made-up ferrets: `tess` and `bo` are helpers of `ada`; `ada` is started by a person.
 */
interface Row {
  readonly mode?: string;
  readonly live?: boolean;
  readonly lead?: string;
  readonly birth?: string;
}
const directory = (rows: Record<string, Row>, over: Partial<SubFerretDirectory> = {}): SubFerretDirectory => ({
  leadOf: async id => rows[id]?.lead,
  addressOf: async id => `call-${id}`,
  session: async id => {
    const row = rows[id];
    return row?.mode === undefined
      ? undefined
      : {
          mode: row.mode,
          ...(row.live === undefined ? {} : { live: row.live }),
          ...(row.birth === undefined ? {} : { birth: row.birth }),
        };
  },
  ...over,
});
const SAYS = 'You work by yourself, so you do not ask the owner.';

describe('ownerReachOf: the one rule', () => {
  test('an interactive ferret is allowed, with a lead or without one', async () => {
    const dir = directory({ ada: { mode: 'interactive' }, tess: { mode: 'interactive', lead: 'ada' } });
    expect(await ownerReachOf(dir, 'ada')).toEqual({ allowed: true });
    expect(await ownerReachOf(dir, 'tess')).toEqual({ allowed: true });
  });

  test('an autonomous ferret WITH a lead is refused, with its lead’s address in the sentence', async () => {
    const dir = directory({ ada: { mode: 'interactive' }, tess: { mode: 'auto', lead: 'ada' } });
    expect(await ownerReachOf(dir, 'tess')).toEqual({
      allowed: false,
      sentence: `${SAYS} Tell your lead, with the whole question: fy send call-ada "…"`,
      lead: 'call-ada',
      leadId: 'ada',
      interactiveAbove: true,
    });
  });

  test('an autonomous ferret WITHOUT a lead is refused, and nobody above can pass it on', async () => {
    const reach = await ownerReachOf(directory({ bo: { mode: 'auto' } }), 'bo');
    expect(reach).toEqual({
      allowed: false,
      sentence: 'You work by yourself, so you do not ask the owner, and no ferret above you can pass it on.',
      interactiveAbove: false,
    });
  });

  test('a mode that is missing, an unknown mode and a ferret that cannot be read are refused, never allowed', async () => {
    const cases: Record<string, Row>[] = [{ ada: { mode: 'weird' } }, { ada: {} }, {}];
    for (const rows of cases) {
      const reach = await ownerReachOf(directory(rows), 'ada');
      expect(reach.allowed).toBe(false);
    }
    const unreadable = await ownerReachOf(
      directory({}, { session: async () => Promise.reject(new Error('down')) }),
      'ada',
    );
    expect(unreadable).toMatchObject({ allowed: false, interactiveAbove: false });
    expect((unreadable as { sentence: string }).sentence).toContain('cannot be read');
    // a directory that cannot read a ferret at all (no `session`) refuses too
    const blind = await ownerReachOf({ leadOf: async () => undefined, addressOf: async id => id }, 'ada');
    expect(blind.allowed).toBe(false);
  });

  test('the same ferret, in charge of a job: interactive is allowed, started as auto it is not', async () => {
    const asInteractive = directory({ boss: { mode: 'interactive' } });
    const asAuto = directory({ boss: { mode: 'auto' } });
    expect((await ownerReachOf(asInteractive, 'boss')).allowed).toBe(true);
    expect((await ownerReachOf(asAuto, 'boss')).allowed).toBe(false);
  });

  test('a live interactive ferret ABOVE is found at any height; a stopped one, or an autonomous chain, is not', async () => {
    const chain = (top: Row) =>
      directory({
        top,
        mid: { mode: 'auto', lead: 'top' },
        low: { mode: 'auto', lead: 'mid' },
        leaf: { mode: 'auto', lead: 'low' },
      });
    const above = async (dir: SubFerretDirectory) =>
      (await ownerReachOf(dir, 'leaf')) as { interactiveAbove: boolean; lead: string };
    expect((await above(chain({ mode: 'interactive' }))).interactiveAbove).toBe(true);
    expect((await above(chain({ mode: 'interactive', live: true }))).interactiveAbove).toBe(true);
    expect((await above(chain({ mode: 'interactive', live: false }))).interactiveAbove).toBe(false);
    expect((await above(chain({ mode: 'auto' }))).interactiveAbove).toBe(false);
    // the sentence names the NEAREST ferret above that runs, here its direct lead, not the ferret above that
    expect((await above(chain({ mode: 'interactive' }))).lead).toBe('call-low');
  });

  test('a lead that has STOPPED is passed over: the question goes to the nearest ferret above that still runs, and a message never wakes a stopped one', async () => {
    const stoppedLead = directory({
      top: { mode: 'interactive' },
      lead: { mode: 'auto', live: false, lead: 'top' },
      helper: { mode: 'auto', lead: 'lead' },
    });
    expect(await ownerReachOf(stoppedLead, 'helper')).toEqual({
      allowed: false,
      sentence: `${SAYS} Tell your lead, with the whole question: fy send call-top "…"`,
      lead: 'call-top',
      leadId: 'top',
      interactiveAbove: true,
    });
    // the nearest live one is an autonomous ferret: it gets the question and, refused in turn, passes it on; nothing interactive runs above
    const stoppedTop = directory({
      top: { mode: 'interactive', live: false },
      mid: { mode: 'auto', lead: 'top' },
      helper: { mode: 'auto', lead: 'mid' },
    });
    expect(await ownerReachOf(stoppedTop, 'helper')).toMatchObject({
      lead: 'call-mid',
      leadId: 'mid',
      interactiveAbove: false,
    });
  });

  test('the whole chain stopped, or above unreadable: nobody to tell, and nobody interactive: Ferretry itself must pass it on', async () => {
    const allStopped = directory({
      top: { mode: 'interactive', live: false },
      lead: { mode: 'auto', live: false, lead: 'top' },
      helper: { mode: 'auto', lead: 'lead' },
    });
    const reach = await ownerReachOf(allStopped, 'helper');
    expect(reach).toEqual({
      allowed: false,
      sentence: 'You work by yourself, so you do not ask the owner, and no ferret above you can pass it on.',
      interactiveAbove: false,
    });
    const unreadable = directory({ helper: { mode: 'auto', lead: 'ghost' } });
    expect(await ownerReachOf(unreadable, 'helper')).toEqual(reach);
  });

  test('the search above stops at a cycle and at a chain that is too deep, and a lead nobody can read ends it', async () => {
    const loop = directory({ a: { mode: 'auto', lead: 'b' }, b: { mode: 'auto', lead: 'a' } });
    expect(await ownerReachOf(loop, 'a')).toMatchObject({ allowed: false, interactiveAbove: false });
    const deep = directory({}, { leadOf: async id => `${id}x`, session: async () => ({ mode: 'auto' }) });
    expect(await ownerReachOf(deep, 'a')).toMatchObject({ allowed: false, interactiveAbove: false });
    const failing = directory(
      { a: { mode: 'auto', lead: 'b' }, b: { mode: 'auto' } },
      { leadOf: async id => (id === 'a' ? 'b' : Promise.reject(new Error('down'))) },
    );
    expect(await ownerReachOf(failing, 'a')).toMatchObject({
      allowed: false,
      lead: 'call-b',
      leadId: 'b',
      interactiveAbove: false,
    });
  });

  test('a lead whose address cannot be read is named by its id; a lead that cannot be read leaves no lead', async () => {
    const noAddress = directory(
      { a: { mode: 'auto', lead: 'b' }, b: { mode: 'auto' } },
      { addressOf: async () => Promise.reject(new Error('down')) },
    );
    expect(await ownerReachOf(noAddress, 'a')).toMatchObject({ lead: 'b', leadId: 'b' });
    const noLead = directory({ a: { mode: 'auto' } }, { leadOf: async () => Promise.reject(new Error('down')) });
    const reach = await ownerReachOf(noLead, 'a');
    expect(reach).not.toHaveProperty('lead');
  });
});

describe('a lead is told by its ID, and the call name is only for the sentence (a ferret whose name is not its id)', () => {
  test('lead is the call name and leadId the id of the SAME ferret: the id is what tell takes', async () => {
    const dir = directory({ boss: { mode: 'interactive' }, tess: { mode: 'auto', lead: 'boss' } });
    const reach = await ownerReachOf(dir, 'tess');
    expect(reach).toMatchObject({ allowed: false, lead: 'call-boss', leadId: 'boss' });
    expect((reach as { sentence: string }).sentence).toContain('fy send call-boss');
    expect((reach as { sentence: string }).sentence).not.toContain('fy send boss');
  });

  test('a ferret with nobody live above has no lead and no leadId', async () => {
    const reach = await ownerReachOf(directory({ tess: { mode: 'auto' } }), 'tess');
    expect(reach).not.toHaveProperty('lead');
    expect(reach).not.toHaveProperty('leadId');
  });
});

describe('an interactive ferret that a ferret started is the owner’s only when the one that started it is', () => {
  test('under an interactive ferret a person started: allowed, as today', async () => {
    const dir = directory({
      ada: { mode: 'interactive', birth: 'person' },
      helper: { mode: 'interactive', birth: 'agent', lead: 'ada' },
    });
    expect(await ownerReachOf(dir, 'helper')).toEqual({ allowed: true });
  });

  test('under an autonomous ferret: refused like it, and told to tell that lead', async () => {
    const dir = directory({
      worker: { mode: 'auto', lead: 'ada' },
      ada: { mode: 'interactive', birth: 'person' },
      helper: { mode: 'interactive', birth: 'agent', lead: 'worker' },
    });
    expect(await ownerReachOf(dir, 'helper')).toMatchObject({
      allowed: false,
      lead: 'call-worker',
      leadId: 'worker',
      interactiveAbove: true,
    });
  });

  test('a chain of interactive helpers is the owner’s at the top and refused under an autonomous one', async () => {
    const owners = directory({
      ada: { mode: 'interactive', birth: 'person' },
      mid: { mode: 'interactive', birth: 'agent', lead: 'ada' },
      low: { mode: 'interactive', birth: 'agent', lead: 'mid' },
    });
    expect((await ownerReachOf(owners, 'low')).allowed).toBe(true);
    const broken = directory({
      top: { mode: 'auto' },
      mid: { mode: 'interactive', birth: 'agent', lead: 'top' },
      low: { mode: 'interactive', birth: 'agent', lead: 'mid' },
    });
    expect((await ownerReachOf(broken, 'low')).allowed).toBe(false);
  });

  test('a person’s own ferret, a birth nobody recorded and a ferret nobody started are never locked out', async () => {
    expect((await ownerReachOf(directory({ a: { mode: 'interactive', birth: 'person' } }), 'a')).allowed).toBe(true);
    expect((await ownerReachOf(directory({ a: { mode: 'interactive' } }), 'a')).allowed).toBe(true);
    expect((await ownerReachOf(directory({ a: { mode: 'interactive', birth: 'daemon' } }), 'a')).allowed).toBe(true);
  });

  test('a doubt refuses: started by a ferret nobody can read, a cycle, or a chain too deep', async () => {
    const noLead = directory({ a: { mode: 'interactive', birth: 'agent' } });
    expect((await ownerReachOf(noLead, 'a')).allowed).toBe(false);
    const unreadable = directory({ a: { mode: 'interactive', birth: 'agent', lead: 'ghost' } });
    expect((await ownerReachOf(unreadable, 'a')).allowed).toBe(false);
    const loop = directory({
      a: { mode: 'interactive', birth: 'agent', lead: 'b' },
      b: { mode: 'interactive', birth: 'agent', lead: 'a' },
    });
    expect((await ownerReachOf(loop, 'a')).allowed).toBe(false);
    const deep = directory(
      {},
      { leadOf: async id => `${id}x`, session: async () => ({ mode: 'interactive', birth: 'agent' }) },
    );
    expect((await ownerReachOf(deep, 'a')).allowed).toBe(false);
  });
});

describe('the directory Asks binds from agenda.context reads mode and whether the ferret runs', () => {
  const ferrets = (over: Partial<AgendaFerretsContext> = {}): AgendaFerretsContext => ({
    has: async () => true,
    leadOf: async () => undefined,
    addressOf: async id => id,
    get: async id => ({ id, mode: id === 'ada' ? 'interactive' : 'auto', updatedAt: '1', live: id !== 'old' }),
    all: async () => [],
    ...over,
  });
  const bound = (f?: AgendaFerretsContext) =>
    agendaContext(key => (key === 'ferrets' ? (f ?? 'unavailable') : 'unavailable') as never).subFerrets;

  test('mode and live come from Ferrets’ own record; a ferret it cannot read, or Ferrets off, answers nothing (the rule refuses)', async () => {
    expect(await bound(ferrets()).session?.('ada')).toEqual({ mode: 'interactive', live: true });
    const born = ferrets({ get: async id => ({ id, mode: 'interactive', updatedAt: '1', birth: 'agent' }) });
    expect(await bound(born).session?.('ada')).toEqual({ mode: 'interactive', birth: 'agent' });
    expect(await bound(ferrets()).session?.('old')).toEqual({ mode: 'auto', live: false });
    expect(await bound(ferrets({ get: async () => undefined })).session?.('x')).toBeUndefined();
    expect(await bound(ferrets({ get: async () => Promise.reject(new Error('down')) })).session?.('x')).toBeUndefined();
    expect(await bound().session?.('ada')).toBeUndefined();
    expect(await ownerReachOf(bound(), 'ada')).toMatchObject({ allowed: false });
  });

  test('a record without a live flag reads as running (no `live` key)', async () => {
    const quiet = ferrets({ get: async id => ({ id, mode: 'auto', updatedAt: '1' }) });
    expect(await bound(quiet).session?.('x')).toEqual({ mode: 'auto' });
  });
});

describe('the stub port a plugin’s test holds', () => {
  test('allows every ferret until a test names one that works by itself', async () => {
    const store = new StubAsksV2Store();
    const view = new StubAsksV2(store, 'terminals');
    expect(await view.ownerReach('anyone')).toEqual({ allowed: true });
    store.ownerReaches.set('bo', { allowed: false, sentence: 'x', interactiveAbove: false });
    expect(await view.ownerReach('bo')).toMatchObject({ allowed: false });
  });
});

describe('the stub’s passToOwner', () => {
  test('refuses a ferret that may reach the owner, joins a second question of one that may not', async () => {
    const store = new StubAsksV2Store();
    const view = new StubAsksV2(store, 'terminals');
    await expect(view.passToOwner('ada', 'Q?')).rejects.toThrow('may reach the owner itself');
    store.ownerReaches.set('bo', { allowed: false, sentence: 'x', interactiveAbove: false });
    expect((await view.passToOwner('bo', 'one')).joined).toBe(false);
    expect((await view.passToOwner('bo', 'two')).joined).toBe(true);
    expect(store.passed.get('bo')).toEqual(['one', 'two']);
  });
});

describe('the stub’s describeFerret', () => {
  test('answers the id until a test names the ferret’s callsign and task', async () => {
    const store = new StubAsksV2Store();
    const view = new StubAsksV2(store, 'vault');
    expect(await view.describeFerret('tess')).toEqual({ name: 'tess' });
    store.described.set('tess', { name: 'tess-callsign', job: '&F12' });
    expect(await view.describeFerret('tess')).toEqual({ name: 'tess-callsign', job: '&F12' });
  });
});

describe('the callsign and the task of a ferret, from the facts the program holds', () => {
  test('addressOf and focusOf give them; a read that fails gives the id and no task', async () => {
    const ctx = agendaContext(
      key =>
        (key === 'ferrets'
          ? {
              has: async () => true,
              leadOf: async () => undefined,
              addressOf: async (id: string) => (id === 'tess' ? 'tess-callsign' : Promise.reject(new Error('down'))),
              get: async () => undefined,
              all: async () => [],
            }
          : {
              focusOf: async (id: string) => (id === 'tess' ? { id: 'F12' } : Promise.reject(new Error('down'))),
            }) as never,
    );
    expect(await ctx.subFerrets.addressOf('tess')).toBe('tess-callsign');
    expect(await ctx.focus.focusOf('tess')).toEqual({ id: 'F12' });
    expect(await ctx.focus.focusOf('bo').catch(() => null)).toBeNull();
  });
});
