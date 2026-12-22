import { describe, it } from 'bun:test';
import should from 'should';
import { fleetWaves } from '../../daemon/lib/fleet-waves.ts';

describe('the revive and outage wave order', () => {
  it('should place people first, leads next, then earlier turns and ids; children never share their lead wave', () => {
    const fleet = [
      { id: 'child', parent: 'lead', mode: 'auto', at: 0 },
      { id: 'later', mode: 'auto', at: 2 },
      { id: 'b', mode: 'auto', at: 1 },
      { id: 'a', mode: 'auto', at: 1 },
      { id: 'lead', mode: 'auto', at: 5 },
      { id: 'person', mode: 'interactive', at: 10 },
    ];
    should(fleetWaves(fleet, 3).map(w => w.map(f => f.id))).eql([
      ['person', 'lead', 'a'],
      ['child', 'b', 'later'],
    ]);
  });
  it('should break ancestry cycles deterministically and accept an empty fleet or absent timestamps', () => {
    should(fleetWaves([], 3)).eql([]);
    should(
      fleetWaves(
        [
          { id: 'b', parent: 'a' },
          { id: 'a', parent: 'b' },
        ],
        3,
      ).map(w => w.map(f => f.id)),
    ).eql([['a'], ['b']]);
  });
});
