import { describe, expect, test } from 'bun:test';
import { Authority, MAX_LEAD_HOPS } from '../../daemon/lib/authority.ts';
import { slugOf } from '../../daemon/lib/service.ts';
import type { LoopRecord } from '../../daemon/lib/store.ts';

const loop = (creator: string): LoopRecord => ({
  seq: 1,
  id: 'L1',
  slug: 'a-loop',
  project: 'unfiled',
  state: 'on',
  nextAt: null,
  failClass: null,
  failStreak: 0,
  configEtag: 'e',
  creator,
});

/** `fy-lead` leads `fy-mid`, which leads `fy-leaf`; `fy-other` stands alone. */
const parents: Record<string, string | undefined> = { 'fy-leaf': 'fy-mid', 'fy-mid': 'fy-lead' };
const authority = (runFerrets: readonly string[] = []) =>
  new Authority({
    parentOf: async ferret => parents[ferret],
    isLiveRunFerret: async (_loop, ferret) => runFerrets.includes(ferret),
  });

const ferret = (id: string) => ({ kind: 'ferret', ferret: id }) as const;

describe('who may change a loop', () => {
  test('the owner may do anything', async () => {
    for (const act of ['new', 'edit', 'tighten', 'pause', 'stop', 'resume', 'settings', 'halt'] as const)
      expect(await authority().may({ kind: 'owner' }, act, loop('fy-lead'))).toEqual({ allowed: true });
  });

  test('a ferret may pause, stop, tighten and edit a loop it created', async () => {
    for (const act of ['edit', 'tighten', 'pause', 'stop'] as const)
      expect((await authority().may(ferret('fy-leaf'), act, loop('fy-leaf'))).allowed).toBe(true);
  });

  test('a ferret may change a loop its LEAD created, at any distance', async () => {
    expect((await authority().may(ferret('fy-leaf'), 'pause', loop('fy-mid'))).allowed).toBe(true);
    expect((await authority().may(ferret('fy-leaf'), 'stop', loop('fy-lead'))).allowed).toBe(true);
  });

  test('a ferret cannot change a loop that neither it nor its lead created', async () => {
    const verdict = await authority().may(ferret('fy-other'), 'pause', loop('fy-lead'));
    expect(verdict.allowed).toBe(false);
    // the lead's helper is not the lead's lead: a lead has no say over a loop its HELPER made
    expect((await authority().may(ferret('fy-lead'), 'pause', loop('fy-leaf'))).allowed).toBe(false);
  });

  test("a loop made by the owner is not a ferret's to change", async () => {
    expect((await authority().may(ferret('fy-leaf'), 'stop', loop('owner'))).allowed).toBe(false);
  });

  test('only the owner resumes, writes settings or halts', async () => {
    for (const act of ['resume', 'settings', 'halt'] as const)
      expect((await authority().may(ferret('fy-leaf'), act, loop('fy-leaf'))).allowed).toBe(false);
  });

  test("a loop's own live run may pause and stop THAT loop, never tighten or edit it", async () => {
    const run = authority(['fy-run']);
    expect((await run.may(ferret('fy-run'), 'pause', loop('owner'))).allowed).toBe(true);
    expect((await run.may(ferret('fy-run'), 'stop', loop('owner'))).allowed).toBe(true);
    expect((await run.may(ferret('fy-run'), 'tighten', loop('owner'))).allowed).toBe(false);
    expect((await run.may(ferret('fy-run'), 'edit', loop('owner'))).allowed).toBe(false);
  });

  test('any ferret may make a loop (it is held for the owner)', async () => {
    expect((await authority().may(ferret('fy-other'), 'new')).allowed).toBe(true);
  });

  test('a lead chain that loops, or runs past the hop limit, finds nobody', async () => {
    const cycle = new Authority({ parentOf: async f => (f === 'a' ? 'b' : 'a'), isLiveRunFerret: async () => false });
    expect((await cycle.may(ferret('a'), 'pause', loop('z'))).allowed).toBe(false);
    const deep = new Authority({ parentOf: async f => `${f}x`, isLiveRunFerret: async () => false });
    expect((await deep.may(ferret('a'), 'pause', loop(`a${'x'.repeat(MAX_LEAD_HOPS + 1)}`))).allowed).toBe(false);
  });
});

describe('a loop file name from its title', () => {
  test.each([
    ['Review rounds for my PRs', 'review-rounds-for-my-prs'],
    ['  --Nightly bench!!  ', 'nightly-bench'],
    ['日本語', 'loop'],
    ['A'.repeat(80), 'a'.repeat(48)],
  ])('%s', (title, slug) => {
    expect(slugOf(title)).toBe(slug);
  });
});
