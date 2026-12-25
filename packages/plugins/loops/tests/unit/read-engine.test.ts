import { describe, expect, it } from 'bun:test';
import {
  LOOP_PROJECTS_CONFIG,
  MachineSettingsFileSchema,
  ProjectSettingsFileSchema,
  readRebuild,
  weighingProblems,
} from '../../contract/index.ts';
import { facts } from '../support/rounds-facts.ts';
import { PROVED, act, rebuildRig, sha } from '../support/rebuild-rig.ts';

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
    expect(r.fakes.live().map(each => each.slot).filter(slot => slot !== 'review:1:1')).toEqual([]);
  });

  it('R8 no builder starts in the folder while ferrets of the round before still work in it', async () => {
    // Who of round 1 still worked at the moment the builder of round 2 was started; undefined: it never was.
    let beside: string[] | undefined;
    const r = await rebuildRig(fakes => {
      risky(fakes as never);
      const plain = fakes.loopFerrets.start;
      fakes.loopFerrets = {
        ...fakes.loopFerrets,
        start: async request => {
          const [, , , round, slot] = request.requestId.split(':');
          if (round === '2' && slot === 'builder')
            beside ??= fakes.live().filter(each => each.round === 1).map(each => each.slot);
          return await plain(request);
        },
      };
    });
    await r.tick();
    await act(r, {});
    // One review seat ends without a word every time; the other five go on reading and testing.
    for (let look = 0; look < 12 && beside === undefined; look += 1) {
      await r.tick();
      for (const seat of r.fakes.live('review:1:1')) seat.state = 'ended';
      r.fakes.advance(15_000);
    }

    expect(beside).toEqual([]);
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

  it('R9b nor when it is merged into a mechanical need', async () => {
    const fault = { ...PROVED, id: 'fnd-1', issue: 'iss-1', reviewer: 'fy-x', lens: 'security' };
    const format = { ...PROVED, id: 'fnd-2', issue: 'iss-2', reviewer: 'fy-x' };
    const places = [
      { place: 'need', finding: 'fnd-2', why: 'the format', mustHold: 'formatted', mechanical: true },
      { place: 'merged', finding: 'fnd-1', into: 'fnd-2' },
    ] as const;
    expect(
      weighingProblems({
        weighing: { sha: sha(1, 1), places: [...places], earlier: [], keep: [] },
        findings: [fault as never, format as never],
        unsettled: [],
      }),
    ).not.toEqual([]);
  });

  it('R9c nor when only the dampener proved it', async () => {
    const finding = { ...PROVED, id: 'fnd-1', issue: 'iss-1', reviewer: 'fy-x', lens: 'data', evidence: [{ kind: 'code-reading', detail: 'x.ts' }] };
    const place = { place: 'need', finding: 'fnd-1', why: 'rows go', mustHold: 'they stay', mechanical: true, proof: { kind: 'input', detail: 'an empty list' } } as const;
    expect(
      weighingProblems({
        weighing: { sha: sha(1, 1), places: [place], earlier: [], keep: [] },
        findings: [finding as never],
        unsettled: [],
      }),
    ).not.toEqual([]);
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

describe('reader: a pass that never comes', () => {
  it('R12 a build that passed ends as passed when neither its branch nor its result can be made', async () => {
    const r = await rebuildRig(fakes => {
      fakes.landError = 'the branch holds other work';
      fakes.resultError = 'the Board does not take it';
    });
    // An hour of looks: ten minutes for the one, ten for the other, and time to spare.
    for (let look = 0; look < 240; look += 1) {
      await r.tick();
      await act(r, {});
      r.fakes.advance(15_000);
    }
    expect((await r.run())?.state).toBe('passed');
  });
});

/** A red row here is a note, not a block. */
describe('reader: notes', () => {
  it('N4 the folder of an ended loop goes when the ferret that kept it is done, also after more than a day', async () => {
    const r = await rebuildRig(fakes => {
      fakes.closeError = 'not yet';
    });
    await r.tick();
    await r.stop('enough');
    const [builder] = r.fakes.seated;
    if (builder === undefined) throw new Error('nobody was started');
    builder.state = 'live';
    // The owner woke it after the end: anybody else's would be stopped with the loop.
    r.fakes.starts.set(builder.ferret, { kind: 'known', at: r.fakes.now, by: 'owner' });
    r.fakes.closeError = undefined;
    await r.tick();
    expect(r.fakes.closedFolders).toEqual([]);

    r.fakes.advance(25 * 60 * 60_000);
    await r.tick();
    builder.state = 'ended';
    await r.tick();

    expect(r.fakes.closedFolders).toEqual(['F12-g1']);
  });

  it('N9 the clock of a loop that was stopped does not strike the next loop of the task', async () => {
    let busy: (() => Promise<void>) | undefined;
    const r = await rebuildRig(fakes => {
      const plain = fakes.tries.open;
      fakes.tries = {
        ...fakes.tries,
        open: async (run, base) => {
          await busy?.();
          return await plain(run, base);
        },
      };
      fakes.folderError = 'the disk is full';
    });
    // The lead stops the loop while its step waits for the folder, which then says no.
    busy = async () => {
      busy = undefined;
      await r.stop('enough');
    };
    await r.tick();
    expect((await r.run())?.state).toBe('stopped');

    r.fakes.advance(20 * 60_000);
    await r.start('start-2');
    await r.tick();

    // Its folder says no for the first time: it has ten minutes.
    expect((await r.run())?.state).toBe('active');
  });
});
