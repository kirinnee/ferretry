import { describe, expect, it } from 'bun:test';
import {
  LOOP_PROJECTS_CONFIG,
  MachineSettingsFileSchema,
  ProjectSettingsFileSchema,
  readRebuild,
  weighingProblems,
} from '../../contract/index.ts';
import { facts } from '../support/rounds-facts.ts';
import { PROVED, act, playOut, rebuildRig, sha } from '../support/rebuild-rig.ts';

const risky = (fakes: { task: unknown }): void => {
  fakes.task = facts({ size: 'large', risk: 'high' });
};

describe('reader: who still runs', () => {
  it('R7 one ferret that cannot be stopped does not keep the others of ended loops alive', async () => {
    const r = await rebuildRig(fakes => {
      risky(fakes as never);
      const plain = fakes.loopFerrets.stopAll;
      fakes.loopFerrets = {
        ...fakes.loopFerrets,
        // What Ferrets does when a terminal cannot be killed: `stop` throws, at every try (service.ts, stopHeld).
        stopAll: async (ferret, reason) => {
          if (ferret.includes('review:1:1')) throw new Error('the terminal could not be killed');
          return await plain(ferret, reason);
        },
      };
    });
    await r.tick();
    await act(r, {});
    await r.tick();
    expect(r.fakes.live('review:')).toHaveLength(6);

    await r.stop('enough').catch(() => undefined);
    for (let look = 0; look < 5; look += 1) await r.tick();

    expect((await r.run())?.state).toBe('stopped');
    expect(r.fakes.live().map(each => each.slot)).toEqual(['review:1:1']);
  });

  it('R8 no builder starts in the folder while ferrets of the round before still work in it', async () => {
    const r = await rebuildRig(risky as never);
    await r.tick();
    await act(r, {});
    await r.tick();
    // One review seat ends without a word, twice; the other five go on reading and testing.
    for (let time = 0; time < 2; time += 1) {
      for (const seat of r.fakes.live('review:1:1')) seat.state = 'ended';
      await r.tick();
    }

    const builder = r.fakes.live('builder').find(each => each.round === 2);
    const before = r.fakes.live('review:').filter(each => each.round === 1);
    expect({ builder: builder !== undefined, before: builder === undefined ? [] : before.map(each => each.slot) }).toEqual({
      builder: builder !== undefined,
      before: [],
    });
  });
});

describe('reader: a pass that is none', () => {
  it('R9 a proved security fault called mechanical is not closed by a formatter', async () => {
    const finding = { ...PROVED, id: 'fnd-1', issue: 'iss-1', reviewer: 'fy-x', lens: 'security' };
    const place = { place: 'need', finding: 'fnd-1', why: 'anybody can write', mustHold: 'refused', mechanical: true } as const;
    expect(
      weighingProblems({
        weighing: { sha: sha(1, 1), places: [place], earlier: [], keep: [] },
        findings: [finding as never],
        unsettled: [],
      }),
    ).not.toEqual([]);
  });

  it('R9b the same through a whole round: the tools change something else, the checks are green, and it must not pass', async () => {
    const r = await rebuildRig(fakes => {
      fakes.tidies = true;
    });
    await playOut(r, {
      review: seat => (seat.round === 1 ? { findings: [{ ...PROVED, lens: 'security' }] } : { closes: ['fnd-1'] }),
      weigh: findings => ({
        places: findings.map(each => ({ place: 'need', finding: each.id, why: 'anybody can write', mustHold: 'refused', mechanical: true })),
        earlier: [],
        keep: [],
      }),
    });
    expect((await r.round())?.n).toBeGreaterThan(1);
  });
});

describe('reader: settings that loosen', () => {
  it.each([
    ['rounds', { rounds: 2 }, { rounds: 6 }],
    ['builder minutes', { minutes: { builder: 20 } }, { minutes: { builder: 90 } }],
    ['makers', { makers: 1 }, { makers: 'auto' }],
    ['standing checks', { checks: ['test'] }, { checks: [] }],
  ])('R10 a project file that lifts the machine’s %s is held', (_name, machine, project) => {
    const owner = MachineSettingsFileSchema.parse({ build: machine });
    const written = ProjectSettingsFileSchema.parse({ build: project });
    // It does take effect...
    expect(readRebuild(owner, written)).not.toEqual(readRebuild(owner, undefined));
    // ...so it has to wait for the owner.
    expect(LOOP_PROJECTS_CONFIG.loosens(undefined, written)).not.toEqual([]);
  });
});
