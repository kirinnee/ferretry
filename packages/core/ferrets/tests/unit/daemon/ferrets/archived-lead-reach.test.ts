import { describe, expect, test } from 'bun:test';
import { ApiError } from '@ferretry/kernel/contract';
import type { FerretId, FerretRecord } from '../../../../contract/index.ts';
import { ferretId, T0 } from '../../../../contract/testing/index.ts';
import { folderLister } from '../../../../daemon/lib/ferrets/folder-listing.ts';
import { ferretsAgendaContext } from '../../../../daemon/modules/agenda-context.ts';
import { additivesFixture } from './additives-fixture.ts';

/**
 * CORE-21, the security claim: a LIVE child of an ARCHIVED lead keeps exactly the reach and the grants it had.
 *
 * One scenario (lead → child → grand, plus a stranger), every caller kind that asks "may A touch B?" built from its real
 * adapter over the same registry, asked for every (caller, target) pair BEFORE the lead leaves memory and AFTER, and the two
 * answer sets must be identical. A caller kind that decided from the held records instead of the lineage index would answer
 * differently for the pairs that run through the lead.
 */
const LEAD = ferretId('lead');
const CHILD = ferretId('child');
const GRAND = ferretId('grand');
const STRANGER = ferretId('stranger');
const people = [LEAD, CHILD, GRAND, STRANGER] as const;
const targets = [CHILD, GRAND, STRANGER] as const;

const record = (name: FerretId, parent?: FerretId): FerretRecord => ({
  format: 1,
  id: name,
  name,
  ...(parent === undefined ? {} : { parent }),
  role: parent === undefined ? 'lead' : 'helper',
  mode: 'auto',
  harness: 'claude-code',
  runner: 'tmux',
  folder: `/work/${name}`,
  // An archived ferret is a stopped one: the lead the tests evict has ended, its helpers are still running.
  state: name === LEAD ? 'stopped' : 'working',
  createdAt: T0,
  stateAt: T0,
});

const world = () => {
  const f = additivesFixture({ empty: true });
  for (const each of [record(LEAD), record(CHILD, LEAD), record(GRAND, CHILD), record(STRANGER)]) f.registry.put(each);
  return f;
};

/** `allow` when the call went through, `refuse` on the 403 every kind answers a caller that may not touch the target. */
const outcome = async (run: () => unknown): Promise<'allow' | 'refuse'> => {
  try {
    await run();
    return 'allow';
  } catch (error) {
    if (error instanceof ApiError && error.status === 403) return 'refuse';
    throw error;
  }
};

type Kind = (f: ReturnType<typeof world>) => (caller: FerretId, target: FerretId) => Promise<'allow' | 'refuse'>;
const kinds: Readonly<Record<string, Kind>> = {
  'the registry (agent file reads, restarts, forks, folder listing, runtime control all call it)':
    f => async (caller, target) =>
      f.registry.mayTouch(caller, target) ? 'allow' : 'refuse',
  'FerretsApi.mayTouch (Warden, Packs, Agenda routes, Usage, conversation files menu)': f => async (caller, target) =>
    f.service.mayTouch(caller, target) ? 'allow' : 'refuse',
  'FerretsApi.harness (the Mailbox harness seam)': f => async (caller, target) =>
    await outcome(() => f.service.harness(target, caller)),
  'FerretsApi.turns': f => async (caller, target) => await outcome(() => f.service.turns(target, caller)),
  'FerretsApi.prompt': f => async (caller, target) => await outcome(() => f.service.prompt(target, caller)),
  'FerretsApi.compactAt': f => async (caller, target) => await outcome(() => f.service.compactAt(target, caller)),
  'FerretsApi.listFolder (the conversation files menu)': f => {
    const lister = folderLister({
      folderOf: ferret => f.registry.get(ferret)?.folder,
      filesystem: () => ({ list: async () => ({ root: '/work', path: '', entries: [] }) }),
      mayTouch: (caller, target) => f.registry.mayTouch(caller, target),
    });
    return async (caller, target) => await outcome(() => lister(target, '', caller));
  },
  'agenda.context ferrets (who started whom, for Asks’ helper limits and reach walk)': f => {
    const context = ferretsAgendaContext(f.registry, async () => undefined);
    // Asks' `reach.mayTouch` and `isAncestorOf` are walks over exactly this `leadOf`.
    return async (caller, target) => {
      let current: string | undefined = target;
      for (let depth = 0; current !== undefined && depth <= 16; depth += 1) {
        if (current === caller) return 'allow';
        current = await context.leadOf(current);
      }
      return 'refuse';
    };
  },
};

describe('a live child of an archived lead keeps the same reach, for every caller kind', () => {
  for (const [name, kind] of Object.entries(kinds)) {
    test(name, async () => {
      const f = world();
      const ask = kind(f);
      const answers = async () => {
        const out: Record<string, string> = {};
        for (const caller of people)
          for (const target of targets) out[`${caller} → ${target}`] = await ask(caller, target);
        return out;
      };
      const before = await answers();
      // The expectations that make "identical" mean something: the lead reaches its descendants, nobody reaches up or sideways.
      expect(before[`${LEAD} → ${GRAND}`]).toBe('allow');
      expect(before[`${CHILD} → ${GRAND}`]).toBe('allow');
      expect(before[`${GRAND} → ${CHILD}`]).toBe('refuse');
      expect(before[`${STRANGER} → ${CHILD}`]).toBe('refuse');

      expect(f.registry.evict(LEAD)).toBe(true);
      expect(f.registry.get(LEAD)).toBeUndefined();

      expect(await answers()).toEqual(before);
    });
  }

  test('an id the index has never heard of is touched by nobody, not even by itself (fail closed)', () => {
    const f = world();
    expect(f.registry.mayTouch(ferretId('ghost'), ferretId('ghost'))).toBe(false);
    expect(f.registry.mayTouch(LEAD, ferretId('ghost'))).toBe(false);
    expect(f.registry.isAncestorOf(LEAD, ferretId('ghost'))).toBe(false);
  });

  test('the archived lead is still a ferret that exists, and its helper still names it as lead', async () => {
    const f = world();
    f.registry.evict(LEAD);
    const context = ferretsAgendaContext(f.registry, async () => undefined);
    expect(await context.has(LEAD)).toBe(true);
    expect(await context.leadOf(CHILD)).toBe(LEAD);
    expect(await context.has(ferretId('ghost'))).toBe(false);
  });
});
