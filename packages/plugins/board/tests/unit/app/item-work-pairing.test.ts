/**
 * THE SLOT AND PROPS BOARD FILLS, AND THE EVENT AN AGENDA HEARS. Board names nothing of the agenda (`plugins-apart`), so what they share is
 * written out on both sides; that both say the same is a check over the house, `scripts/gen/tests/plugins-that-pair.test.ts`.
 */

import { describe, expect, it } from 'bun:test';
import { isItemWorkProps } from '../../../app/views/item-work.tsx';
import { BoardChanged } from '../../../contract/index.ts';
import manifest from '../../../manifest.ts';

describe('the names an agenda knows', () => {
  it('offers a panel in the item-work slot', () => {
    expect(manifest.ui.panels.some(panel => panel.slot === 'agenda.item-work' && panel.id === 'item-work')).toBe(true);
  });

  it('takes the slot’s props, field for field', () => {
    expect(isItemWorkProps({ item: 'A1', task: 'F1', kind: 'spec', stamp: 's' })).toBe(true);
    expect(isItemWorkProps({ item: 'A1', task: 'F1', kind: 'cards', stamp: 's' })).toBe(true);
  });

  it('publishes a move under the name an agenda listens to', () => {
    expect(BoardChanged.name).toBe('board.changed');
  });
});
