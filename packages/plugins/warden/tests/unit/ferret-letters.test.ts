import { describe, it } from 'bun:test';
import should from 'should';
import { ferretLetters } from '../../daemon/lib/ferret-letters.ts';
import { session } from './sweep-harness.ts';

const AT = '2026-07-31T10:00:00.000Z';
const child = session({ id: 'child' });
const fleet = [
  { ...child, config: { ...child.config, parent: 'boss' } },
  session({ id: 'boss' }),
  session({ id: 'other' }),
];

describe('what leads were told of a ferret itself', () => {
  it('should name the lead that was told of a rest, and the lead of now where an older build did not write it down', () => {
    const episode = 'child|x';
    should(ferretLetters({ child: { episode, wayUpAt: AT, wayUpTo: 'other' } }, [], fleet)).eql([
      { ferret: 'child', to: 'other', at: AT },
    ]);
    should(ferretLetters({ child: { episode, wayUpAt: AT } }, [], fleet)).eql([
      { ferret: 'child', to: 'boss', at: AT },
    ]);
  });

  it('should name nothing for a ferret whose lead was not told, or that has none', () => {
    should(ferretLetters({ child: { episode: 'x', pushedAt: AT, wayUpFailedAt: AT } }, [], fleet)).eql([]);
    should(ferretLetters({ boss: { episode: 'x', wayUpAt: AT } }, [], fleet)).eql([]);
  });

  it('should name every lead that has the word that a ferret hangs', () => {
    const hangs = [{ ferret: 'child', to: 'boss', at: AT }];
    should(ferretLetters({}, hangs, fleet)).eql(hangs);
  });
});
