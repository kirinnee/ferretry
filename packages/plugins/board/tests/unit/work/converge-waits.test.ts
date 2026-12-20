import { describe, expect, test } from 'bun:test';
import { CARD_BLOCK_EVENTS, type BoardDependency } from '../../../contract/index.ts';
import { convergeWaits } from '../../../daemon/lib/board/converge-waits.ts';
import { JOIN_AT } from '../../support/join.ts';

const wait = (freedBy: string, over: Partial<BoardDependency> = {}): BoardDependency => ({
  task: { id: 'F3' },
  until: 'review',
  freedBy,
  ...over,
});
describe('canonical converging dependency conditions', () => {
  for (const [a, first] of CARD_BLOCK_EVENTS.entries())
    for (const [b, second] of CARD_BLOCK_EVENTS.entries()) {
      test(`keeps the later milestone for ${first}/${second} in both orders`, () => {
        const left = wait(first),
          right = wait(second);
        const later = a >= b ? left : right;
        expect(convergeWaits(left, right)).toEqual(later);
        expect(convergeWaits(right, left)).toEqual(later);
      });
    }
  test('keeps released after shipped and active conditions after explicit waivers', () => {
    const ship: BoardDependency = { task: { id: 'F3' }, until: 'shipped' };
    const release: BoardDependency = { task: { id: 'F3' }, until: 'released' };
    expect(convergeWaits(ship, release)).toEqual(release);
    expect(convergeWaits(release, ship)).toEqual(release);
    const waived = wait('released', { override: { by: 'owner', at: JOIN_AT, reason: 'waived' } });
    const freed = wait('done', { freedAt: JOIN_AT });
    expect(convergeWaits(waived, ship)).toEqual(ship);
    expect(convergeWaits(ship, freed)).toEqual(ship);
    expect(convergeWaits(waived, freed)).toEqual(convergeWaits(freed, waived));
    expect(convergeWaits(wait('built', { note: 'z' }), wait('built', { note: 'a' }))).toEqual(
      wait('built', { note: 'a' }),
    );
  });
  test('refuses different targets and incomparable manual holds', () => {
    expect(() => convergeWaits(wait('built'), wait('done', { task: { id: 'F4' } }))).toThrow('same task');
    expect(() => convergeWaits(wait('built'), wait('done', { task: { id: 'F3', machineId: 'elsewhere' } }))).toThrow(
      'same task',
    );
    expect(() => convergeWaits(wait('by-hand'), wait('built'))).toThrow('manual holds');
    expect(() => convergeWaits(wait('built'), wait('by-hand'))).toThrow('manual holds');
  });
});
