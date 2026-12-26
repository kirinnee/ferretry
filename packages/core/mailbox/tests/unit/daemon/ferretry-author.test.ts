import { describe, it } from 'bun:test';
import should from 'should';
import { ferretryAuthor } from '../../../daemon/lib/ferretry-author.ts';

describe('ferretryAuthor', () => {
  it.each([
    ['the Warden', { warden: true as const }, 'Warden'],
    ['Agenda', { agenda: true as const }, 'Agenda'],
    ['the loops runner', { loops: true as const }, 'Loops'],
    ['the Board', { board: true as const }, 'Board'],
    ['a notice that names nobody', { notice: true as const }, 'Delivery'],
    [
      'a notice that names its producer',
      { notice: true as const, by: { kind: 'ferretry', feature: 'Terminals' } },
      'Terminals',
    ],
    [
      'a notice whose author is not Ferretry',
      { notice: true as const, by: { kind: 'owner', feature: 'Board' } },
      'Delivery',
    ],
    ['a notice whose author names no part', { notice: true as const, by: { kind: 'ferretry' } }, 'Delivery'],
    [
      'the Warden, whatever the queue named',
      { warden: true as const, by: { kind: 'ferretry', feature: 'Board' } },
      'Warden',
    ],
  ])('should name %s as %s', (_name, speaker, feature) => {
    should(ferretryAuthor(speaker)).eql({ kind: 'ferretry', feature });
  });

  it('should name no part of Ferretry for a person or a ferret', () => {
    should(ferretryAuthor({})).be.undefined();
    should(ferretryAuthor({ by: { kind: 'ferretry', feature: 'Board' } })).be.undefined();
  });
});
