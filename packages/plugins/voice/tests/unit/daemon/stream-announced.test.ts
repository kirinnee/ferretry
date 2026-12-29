import { describe, expect, test } from 'bun:test';
import { StreamRegistry } from '../../../daemon/lib/stream/registry.ts';

const HOUR = 3_600_000;

describe('the ON marker record: one claim per session, renewed by every spoken turn', () => {
  test('the first claim carries the marker and a second claim of the same session does not', () => {
    const registry = new StreamRegistry();
    expect(registry.claimAnnounced('f', 's1', 0)).toBe(true);
    expect(registry.claimAnnounced('f', 's1', 1)).toBe(false);
    expect(registry.claimAnnounced('f', 's2', 2)).toBe(true);
  });

  test('a session that keeps speaking is not forgotten an hour after its first turn', () => {
    const registry = new StreamRegistry();
    expect(registry.claimAnnounced('f', 's1', 0)).toBe(true);
    expect(registry.claimAnnounced('f', 's1', HOUR - 1)).toBe(false);
    expect(registry.claimAnnounced('f', 's1', 2 * HOUR - 2)).toBe(false);
    // An hour of silence is the only thing that makes the ferret be told afresh.
    expect(registry.claimAnnounced('f', 's1', 3 * HOUR - 2)).toBe(true);
  });

  test('a released claim leaves the next turn to carry the marker; another session’s release changes nothing', () => {
    const registry = new StreamRegistry();
    registry.claimAnnounced('f', 's1', 0);
    registry.releaseAnnounced('f', 'other');
    expect(registry.claimAnnounced('f', 's1', 1)).toBe(false);
    registry.releaseAnnounced('f', 's1');
    expect(registry.claimAnnounced('f', 's1', 2)).toBe(true);
  });

  test('one stream that cannot be told keeps neither the others from hearing it nor voice from ending', () => {
    const registry = new StreamRegistry();
    const told: string[] = [];
    registry.opened({
      madeRoom: () => {
        throw new Error('this one is broken');
      },
    });
    registry.opened({ madeRoom: sentence => void told.push(sentence) });
    registry.makeRoom('Voice stopped.');
    expect(told).toEqual(['Voice stopped.']);
  });
});
