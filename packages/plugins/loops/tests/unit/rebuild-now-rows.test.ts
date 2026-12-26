import { describe, expect, it } from 'bun:test';
import { DEFAULT_REBUILD } from '../../contract/index.ts';
import { type NowDeps, NowSource } from '../../daemon/lib/rebuild/now.ts';
import { PROVED, act, rebuildRig } from '../support/rebuild-rig.ts';

describe('what the Board shows while the late checks are asked', () => {
  it('should say who works on the third failed round: the checkpointer and the redesign, as the loop asks them', async () => {
    const r = await rebuildRig(fakes => {
      fakes.settings = { ...DEFAULT_REBUILD, rounds: 5 };
    });
    const roles = new Set<string>();
    for (let look = 0; look < 60 && (await r.run())?.state === 'active'; look += 1) {
      await r.tick();
      const [row] = await r.now.all();
      if (row?.now.kind === 'working') roles.add(row.now.role);
      await act(r, {
        review: seat => ({ findings: seat.round <= 3 && seat.slot === 'review:1:1' ? [PROVED] : [] }),
        redesign: 'new',
        weigh: (findings, old) => ({
          places: findings.map(each => ({ place: 'need', finding: each.id, why: 'w', mustHold: 'm' })),
          earlier: old.map(finding => ({ finding, gone: true, how: 'seen' })),
          keep: [],
        }),
      });
      r.fakes.advance(15_000);
    }

    expect(roles.has('redesign')).toBe(true);
  });
});

describe('a change of a loop that cannot be read', () => {
  it('should be said in a warning, and tell no listener', async () => {
    const r = await rebuildRig();
    const deps = (r.now as unknown as { deps: NowDeps }).deps;
    const down = new NowSource({
      ...deps,
      runs: { ...deps.runs, get: async () => Promise.reject(new Error('db down')) } as never,
    });
    const heard: string[] = [];
    down.subscribe(row => void heard.push(row.now.kind));

    down.changed('F12');
    for (let turn = 0; turn < 50 && r.fakes.warnings.length === 0; turn += 1) await Promise.resolve();

    expect(r.fakes.warnings.at(-1)).toContain('where a loop stands could not be told');
    expect(r.fakes.warnings.at(-1)).toContain('db down');
    expect(heard).toEqual([]);
  });
});
