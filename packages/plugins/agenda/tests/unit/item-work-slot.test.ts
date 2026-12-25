import { expect, test } from 'bun:test';
import { AGENDA_ITEM_WORK_SLOT, type AgendaItemWorkSlotProps } from '../../contract/index.ts';

/** Whoever fills this slot writes its name and props out again (Board: `board/tests/unit/app/item-work-pairing.test.ts`): change both. */
test('the item-work slot keeps the name and the props its fillers know', () => {
  expect(AGENDA_ITEM_WORK_SLOT).toBe('agenda.item-work');
  const props: Required<AgendaItemWorkSlotProps> = { item: 'A1', task: 'F1', kind: 'spec', stamp: 's' };
  expect(Object.keys(props)).toEqual(['item', 'task', 'kind', 'stamp']);
});
