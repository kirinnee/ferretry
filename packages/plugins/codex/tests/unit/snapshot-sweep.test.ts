/**
 * The once-at-start sweep of old shell-snapshot folders: a stopped ferret's goes, a running one's never, a folder that is no ferret's
 * never. Made-up names only.
 */
import { describe, expect, test } from 'bun:test';
import { sweepStoppedSnapshots } from '../../daemon/lib/snapshot-sweep.ts';

describe('the start-up sweep of old shell snapshots', () => {
  test('clears the stopped ferrets, leaves the running ones and the folders that are no ferret’s, and says how many', async () => {
    const cleared: string[] = [];
    const states: Record<string, 'stopped' | 'idle' | 'working' | undefined> = {
      f1: 'stopped',
      f2: 'idle',
      f3: 'working',
      f4: 'stopped',
      catalog: undefined,
    };
    const result = await sweepStoppedSnapshots({
      homes: async () => Object.keys(states),
      stopped: async ferret => states[ferret] === 'stopped',
      clear: async ferret => (cleared.push(ferret), ferret !== 'f4'),
    });
    expect(cleared).toEqual(['f1', 'f4']);
    expect(result).toEqual({ looked: 5, cleared: 1 });
  });

  test('nothing to look at, nothing done', async () => {
    expect(
      await sweepStoppedSnapshots({ homes: async () => [], stopped: async () => true, clear: async () => true }),
    ).toEqual({ looked: 0, cleared: 0 });
  });
});
