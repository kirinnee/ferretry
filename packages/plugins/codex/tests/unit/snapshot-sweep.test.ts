/**
 * The once-at-start sweep of old shell-snapshot folders: a stopped ferret's goes, a running one's never, a folder that is no ferret's
 * never, and a start that lands before the removal keeps its folder. Made-up names only.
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
      has: async () => true,
      clear: async ferret => (cleared.push(ferret), ferret !== 'f4'),
    });
    expect(cleared).toEqual(['f1', 'f4']);
    expect(result).toEqual({ looked: 5, cleared: 1 });
  });

  test('nothing to look at, nothing done', async () => {
    const result = await sweepStoppedSnapshots({
      homes: async () => [],
      stopped: async () => true,
      has: async () => true,
      clear: async () => true,
    });
    expect(result).toEqual({ looked: 0, cleared: 0 });
  });

  test('a ferret with no snapshot folder is not touched', async () => {
    const cleared: string[] = [];
    const result = await sweepStoppedSnapshots({
      homes: async () => ['f1'],
      stopped: async () => true,
      has: async () => false,
      clear: async ferret => (cleared.push(ferret), true),
    });
    expect(cleared).toEqual([]);
    expect(result).toEqual({ looked: 1, cleared: 0 });
  });

  test('a start that lands between the first look and the removal keeps its folder: stopped is asked ONCE MORE right before', async () => {
    const asked: string[] = [];
    const cleared: string[] = [];
    const answers = [true, false];
    const result = await sweepStoppedSnapshots({
      homes: async () => ['f1'],
      stopped: async ferret => (asked.push(ferret), answers.shift() ?? false),
      has: async () => true,
      clear: async ferret => (cleared.push(ferret), true),
    });
    expect(asked).toEqual(['f1', 'f1']);
    expect(cleared).toEqual([]);
    expect(result).toEqual({ looked: 1, cleared: 0 });
  });
});
