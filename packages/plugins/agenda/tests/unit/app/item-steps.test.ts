/** Where an open item stands in the list it was opened from, and its neighbours there. */
import { describe, expect, it } from 'bun:test';
import { itemPlace } from '../../../app/lib/item-steps.ts';
import { row } from '../../support/app/ask-world.ts';

const said = (place: ReturnType<typeof itemPlace>) =>
  place === undefined ? undefined : [place.before?.id ?? null, place.at, place.of, place.after?.id ?? null];

describe('the place of an item in its list', () => {
  const rows = [
    row(1, { from: 'ferret-1' }),
    row(2, { from: 'ferret-2' }),
    row(3, { from: 'ferret-1' }),
    row(4, { from: 'ferret-1', waiting: 'snoozed' }),
    row(5, { from: 'ferret-1', type: 'permission', request: 'own' }),
    row(6, { from: 'ferret-1' }),
    row(7, { from: 'ferret-2', waiting: 'snoozed' }),
  ];

  it('from the Inbox: every ferret’s, in the order of the filter it stands under, and nothing past the ends', () => {
    expect(said(itemPlace(rows, 'A1', [], undefined))).toEqual([null, 1, 4, 'A2'] as never);
    expect(said(itemPlace(rows, 'A3', [], undefined))).toEqual(['A2', 3, 4, 'A6'] as never);
    expect(said(itemPlace(rows, 'A6', [], undefined))).toEqual(['A3', 4, 4, null] as never);
    expect(said(itemPlace(rows, 'A7', [], undefined))).toEqual(['A4', 2, 2, null] as never);
  });

  it('from a ferret’s chat: this ferret’s only', () => {
    expect(said(itemPlace(rows, 'A3', [], 'ferret-1'))).toEqual(['A1', 2, 3, 'A6'] as never);
    expect(itemPlace(rows, 'A2', [], 'ferret-1')).toBeUndefined();
  });

  it('is in the order that is drawn (what was refused stands first), and none for a Request or an item that is over', () => {
    expect(said(itemPlace(rows, 'A6', [{ itemId: 'A6' }], 'ferret-1'))).toEqual([null, 1, 3, 'A1'] as never);
    expect(itemPlace(rows, 'A5', [], undefined)).toBeUndefined();
    expect(itemPlace(rows, 'A99', [], undefined)).toBeUndefined();
  });
});
