/**
 * The merge grants' real wiring against a Ferrets port that behaves like the real one at boot (point 21): `list()` never
 * waits for the load, so until `rosterComplete()` is true a live lead is missing from it, and nothing may read that as
 * "gone". Every plugin's `beforeListen` runs at once, so the boot sweep lands in exactly that window.
 */
import { describe, expect, test } from 'bun:test';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import { MergeGrantsState } from '../../contract/index.ts';
import { mergeGrantWiring } from '../../daemon/features/merge-consent/wiring.ts';

const PROJECT = '00000000-0000-4000-8000-000000000001';
const LEAD = { id: 'lead-1', name: 'jonas', state: 'idle' };

function boot() {
  const disk = new MemoryStateFolder();
  const state = disk.port([MergeGrantsState]);
  const roster = { loaded: true, members: [LEAD] as { id: string; name: string; state: string }[] };
  const ferrets = {
    get: async (id: string) => (roster.loaded ? roster.members.find(each => each.id === id) : undefined),
    // The real `list()` is the registry's, with no wait for the load.
    list: async () => (roster.loaded ? roster.members : []),
    rosterComplete: undefined as undefined | (() => Promise<boolean>),
    resolve: async () => ({ kind: 'ferret', id: LEAD.id }),
    workFolder: async () => undefined,
  };
  ferrets.rosterComplete = async () => roster.loaded;
  const ports = {
    state,
    now: () => '2026-12-16T12:00:00.000Z',
    ferrets: () => ferrets as never,
    projects: () => undefined,
    commonDirectory: (async () => undefined) as never,
  };
  return { roster, ports, ferrets };
}

describe('a merge grant and a daemon restart', () => {
  test('a boot sweep before Ferrets has loaded its roster must not delete a live lead grant', async () => {
    const { roster, ports } = boot();
    expect((await mergeGrantWiring(ports).grants.grant(LEAD.id, PROJECT, 'owner')).ok).toBe(true);
    roster.loaded = false; // restart: Ferrets' own load is still reading records
    const after = mergeGrantWiring(ports);
    await after.grants.sweep();
    roster.loaded = true; // the roster lands a moment later
    expect(await after.grants.find(LEAD.id, PROJECT)).toBeDefined();
  });

  test('a merge-time find during the window keeps the record and answers "no grant" (the owner is asked)', async () => {
    const { roster, ports } = boot();
    await mergeGrantWiring(ports).grants.grant(LEAD.id, PROJECT, 'owner');
    roster.loaded = false;
    const after = mergeGrantWiring(ports);
    expect(await after.grants.find(LEAD.id, PROJECT)).toBeUndefined();
    expect(await after.grants.list()).toEqual([]);
    roster.loaded = true;
    expect(await after.grants.find(LEAD.id, PROJECT)).toBeDefined();
  });

  test('a Ferrets that cannot say whether its roster is whole is `unknown`, never gone', async () => {
    const { ports, ferrets } = boot();
    expect((await mergeGrantWiring(ports).grants.grant(LEAD.id, PROJECT, 'owner')).ok).toBe(true);
    ferrets.rosterComplete = undefined; // a provider that does not say
    const after = mergeGrantWiring(ports);
    await after.grants.sweep();
    expect(await after.grants.find(LEAD.id, PROJECT)).toBeUndefined();
    // the record is still there for when the roster can be trusted
    expect(await ports.state.list(MergeGrantsState)).toHaveLength(1);
  });

  test('once the roster is whole, a ferret that is not in it is gone and its grant is swept', async () => {
    const { roster, ports } = boot();
    const wiring = mergeGrantWiring(ports);
    await wiring.grants.grant(LEAD.id, PROJECT, 'owner');
    roster.members = []; // archived: it left the roster while the roster is complete
    await wiring.grants.sweep();
    expect(await ports.state.list(MergeGrantsState)).toEqual([]);
  });
});
