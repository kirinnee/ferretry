/**
 * A start that never ran (the program showed no box in time, so nothing of it lives) is made again for the SAME seat under a new request id
 * (`start-again.ts`), up to three launches, one at each look. No word to the lead before the last one, never two ferrets in one seat, the
 * owner's stop read before each.
 */
import { describe, expect, it } from 'bun:test';
import { act, playOut, rebuildRig, type RebuildRig } from '../support/rebuild-rig.ts';

const MINUTE = 60_000;
const id = (slot: string, launch: number): string =>
  `rebuild:F12:g1:1:${slot}:1${launch > 1 ? `:again${String(launch)}` : ''}`;
const ticks = async (r: RebuildRig, count: number): Promise<void> => {
  for (let look = 0; look < count; look += 1) {
    await r.tick();
    r.fakes.advance(15_000);
  }
};
const alarms = (lines: readonly string[]): string[] =>
  lines.filter(line => /trouble|could not be started|tried \d times/u.test(line));
const logged = (r: RebuildRig): string[] => r.fakes.warnings.filter(line => line.startsWith('a seat is started again'));

describe('a start that never ran', () => {
  it('should be made again for the same seat at the next look, without a word to the lead', async () => {
    const r = await rebuildRig(fakes => {
      fakes.neverRan = 1;
    });

    await r.tick();
    expect(r.fakes.asked).toEqual([id('builder', 1)]);
    expect(r.fakes.seated).toEqual([]);
    await ticks(r, 1);

    expect(r.fakes.asked).toEqual([id('builder', 1), id('builder', 2)]);
    expect(r.fakes.live('builder')).toHaveLength(1);
    expect(alarms(await r.told())).toEqual([]);
    expect(logged(r)).toHaveLength(1);
    expect(logged(r)[0]).toContain('the program showed no box in time');
    expect(logged(r)[0]).toContain('"launch":2');
  });

  it('should pass the round after it, with one builder in all', async () => {
    const r = await rebuildRig(fakes => {
      fakes.neverRan = 2;
    });

    await playOut(r, {});

    expect((await r.run())?.state).toBe('passed');
    expect(r.fakes.asked.slice(0, 3)).toEqual([id('builder', 1), id('builder', 2), id('builder', 3)]);
    expect(r.fakes.seated.filter(each => each.slot === 'builder')).toHaveLength(1);
    expect(alarms(await r.told())).toEqual([]);
  });

  it('should miss the round after the third, with the last launch’s own sentence', async () => {
    const r = await rebuildRig(fakes => {
      fakes.neverRan = 3;
      fakes.neverRanWhy = 'the pane never came to its prompt';
    });

    await ticks(r, 4);

    expect(r.fakes.asked.slice(0, 3)).toEqual([id('builder', 1), id('builder', 2), id('builder', 3)]);
    expect((await r.rounds.round('F12', 1))?.missed).toBe(true);
    expect(
      (await r.told()).some(line =>
        line.includes('could not be started, tried 3 times: the pane never came to its prompt'),
      ),
    ).toBe(true);
  });

  it('should not be made again once the owner stopped the run', async () => {
    const r = await rebuildRig(fakes => {
      fakes.neverRan = 3;
    });
    r.fakes.afterNeverRan = async () => await r.stop('the owner stopped it');

    await ticks(r, 3);

    expect(r.fakes.asked).toEqual([id('builder', 1)]);
    expect((await r.run())?.state).toBe('stopped');
    expect(r.fakes.seated).toEqual([]);
  });

  it('should not use up the reviewer’s one replacement', async () => {
    const r = await rebuildRig();
    await r.tick();
    await act(r, {});
    r.fakes.neverRan = 1;
    await ticks(r, 2);
    expect(r.fakes.asked.slice(-2)).toEqual([id('review:1:1', 1), id('review:1:1', 2)]);
    expect(r.fakes.live('review:')).toHaveLength(1);

    r.fakes.advance(46 * MINUTE);
    await ticks(r, 1);

    expect(r.fakes.seated.filter(each => each.slot === 'review:1:1')).toHaveLength(2);
    expect(alarms(await r.told())).toEqual([]);
  });

  it('should end the same after a cut behind every single write and every single effect', async () => {
    const setup = (fakes: { neverRan: number }): void => {
      fakes.neverRan = 1;
    };
    const whole = await rebuildRig(setup as never);
    await playOut(whole, {});
    expect((await whole.run())?.state).toBe('passed');
    const { steps } = whole.fakes;

    for (let cutAt = 1; cutAt <= steps; cutAt += 1) {
      const r = await rebuildRig(fakes => {
        setup(fakes);
        fakes.cutAt = cutAt + 1;
      });
      await playOut(r, {});
      r.restart();
      await r.tick();
      const at = `cut after step ${String(cutAt + 1)} of ${String(steps)}`;
      expect({ at, state: (await r.run())?.state }).toEqual({ at, state: 'passed' });
      expect({ at, builders: r.fakes.seated.filter(each => each.slot === 'builder').length }).toEqual({
        at,
        builders: 1,
      });
      expect({ at, third: r.fakes.asked.includes(id('builder', 3)) }).toEqual({ at, third: false });
    }
  });
});
