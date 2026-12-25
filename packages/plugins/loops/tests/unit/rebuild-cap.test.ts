/**
 * The owner's cap on living loop ferrets (`concurrentRuns`, on the machine and in the project) holds in the new loop: it is counted before
 * every start and every wake, and a seat that finds it full waits with the words of today and uses up no round.
 */
import { describe, expect, it } from 'bun:test';
import { act, rebuildRig } from '../support/rebuild-rig.ts';
import { facts } from '../support/rounds-facts.ts';

describe('the cap of living loop ferrets', () => {
  it.each([
    ['the project allows two', { machine: 8, project: 2 }, 'project unfiled is at its limit of live loop ferrets'],
    ['the machine allows two', { machine: 2, project: 4 }, 'the machine is at its limit of live loop ferrets'],
  ])('should hold six reviewers to two at a time when %s, and the run passes', async (_what, ceiling, words) => {
    const r = await rebuildRig(fakes => {
      fakes.task = facts({ size: 'large', risk: 'high' });
      fakes.ceiling = ceiling;
    });
    let most = 0;

    for (let look = 0; look < 40 && (await r.run())?.state === 'active'; look += 1) {
      await r.tick();
      most = Math.max(most, r.fakes.live().length);
      await act(r, {});
      r.fakes.advance(15_000);
    }

    expect(most).toBe(2);
    expect((await r.run())?.state).toBe('passed');
    expect((await r.told()).some(text => text.includes(words))).toBe(true);
    expect((await r.rounds.round('F12', 1))?.missed).not.toBe(true);
  });
});
