/** A loop that does not move says so on its run, and is ready for the owner's one item, whatever holds it; a wait that is no fault says nothing. */
import { describe, expect, it } from 'bun:test';
import { type RebuildRig, rebuildRig } from '../support/rebuild-rig.ts';

const MINUTE = 60_000;
/** Looks once a minute for this long. */
const wait = async (r: RebuildRig, minutes: number): Promise<void> => {
  for (let minute = 0; minute < minutes; minute += 1) {
    r.fakes.advance(MINUTE);
    await r.tick();
  }
};
const reason = async (r: RebuildRig): Promise<string | null | undefined> => (await r.run())?.reason;

describe('a loop that stands still', () => {
  it('should say so while the lead cannot be read, be ready for the item after 45 minutes, and take it back once it moves', async () => {
    const r = await rebuildRig();
    r.fakes.leads.delete('fy-lead');
    r.fakes.rosterComplete = false;
    await r.tick();
    await wait(r, 4);
    expect(await reason(r)).toBeNull();
    await wait(r, 2);
    expect(await reason(r)).toStartWith('Stuck since');
    expect(r.still.stuckRuns()).toEqual([]);

    await wait(r, 40);

    expect(r.still.stuckRuns()).toMatchObject([{ task: 'F12', generation: 1, kind: 'lead-record' }]);
    expect(r.still.recovered()).toEqual([]);
    r.fakes.leads.add('fy-lead');
    await r.tick();
    expect(await reason(r)).toBeNull();
    expect(r.still.stuckRuns()).toEqual([]);
    expect(r.still.recovered()).toEqual(['F12']);
    expect(r.fakes.live('builder')).toHaveLength(1);
  });

  it('should not hand what the run before it waited for to the next loop of the task', async () => {
    const r = await rebuildRig(fakes => {
      fakes.folderError = 'no space for a worktree';
    });
    await r.tick();
    await wait(r, 6);
    await r.stop('the lead stopped it');
    r.fakes.advance(45 * MINUTE);
    expect(r.still.stuckRuns()).toEqual([]);

    await r.start('start-2');
    await r.tick();
    expect(await r.run()).toMatchObject({ state: 'active', generation: 2, reason: null });
    expect(r.still.stuckRuns()).toEqual([]);
    await wait(r, 6);
    expect(await reason(r)).toStartWith('Stuck since');
  });

  it('should say what the computer has no room for while a ferret stands in the start line', async () => {
    const r = await rebuildRig(fakes => {
      fakes.line = 'disk space, 2 ahead of it';
    });
    await r.tick();

    await wait(r, 46);

    expect(await reason(r)).toContain('the disk of this computer is nearly full');
    expect(r.still.stuckRuns()).toMatchObject([{ kind: 'busy', cause: 'disk' }]);
    for (const seat of r.fakes.live()) seat.waitsFor = undefined;
    await r.tick();
    expect(await reason(r)).toBeNull();
  });

  it('should say so of a step that throws, long before the loop gives up', async () => {
    const r = await rebuildRig(fakes => {
      fakes.ownerWords = async () => {
        throw new Error('the Board is not running');
      };
    });
    await r.tick();

    await wait(r, 6);

    expect((await r.run())?.state).toBe('active');
    expect(await reason(r)).toStartWith('Stuck since');
    expect(await reason(r)).not.toContain('the Board is not running');
  });

  it('should say so of a trouble it meets at every look', async () => {
    const r = await rebuildRig(fakes => {
      fakes.folderError = 'no space for a worktree';
    });
    await r.tick();

    await wait(r, 6);

    expect((await r.run())?.state).toBe('active');
    expect(await reason(r)).toStartWith('Stuck since');
  });

  it('should say nothing of a login that has nothing left, nor of a builder at work', async () => {
    const r = await rebuildRig(fakes => {
      fakes.refusal = { kind: 'waits', why: 'the login has nothing left' };
    });
    await r.tick();
    await wait(r, 50);
    expect(await reason(r)).toBeNull();
    r.fakes.refusal = undefined;

    await wait(r, 50);

    expect(r.fakes.live('builder')).toHaveLength(1);
    expect(await reason(r)).toBeNull();
    expect(r.still.stuckRuns()).toEqual([]);
  });
});
