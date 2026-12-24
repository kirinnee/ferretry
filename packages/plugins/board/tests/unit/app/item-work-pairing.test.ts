/**
 * THE SLOT AND PROPS BOARD FILLS ARE THE ONES THE AGENDA OFFERS. Board imports nothing of Agenda's (and Agenda nothing of Board's), so the two
 * are written out twice; this reads the Agenda's contract as TEXT and checks the slot's name and the fields of its props against Board's own, so
 * a rename on either side fails here rather than showing an empty tab.
 */

import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { isItemWorkProps } from '../../../app/views/item-work.tsx';
import manifest from '../../../manifest.ts';

const agenda = readFileSync(resolve(import.meta.dir, '../../../../agenda/contract/slots.ts'), 'utf8');

describe('the item-work slot', () => {
  it('has the name the Agenda gives it, and Board’s manifest offers a panel in it', () => {
    const named = /export const AGENDA_ITEM_WORK_SLOT = '([^']+)'/.exec(agenda)?.[1];
    expect(named).toBe('agenda.item-work');
    expect(manifest.ui.panels.some(panel => panel.slot === named && panel.id === 'item-work')).toBe(true);
  });

  it('takes the props the Agenda hands it, field for field', () => {
    const body = /export interface AgendaItemWorkSlotProps \{([\s\S]*?)\n\}/.exec(agenda)?.[1] ?? '';
    const fields = [...body.matchAll(/readonly (\w+): ([^;]+);/g)].map(match => [match[1], match[2]?.trim()]);
    expect(fields).toEqual([
      ['item', 'string'],
      ['task', 'string'],
      ['kind', "'spec' | 'cards'"],
      ['stamp', 'string'],
    ]);
    expect(isItemWorkProps({ item: 'A1', task: 'F1', kind: 'spec', stamp: 's' })).toBe(true);
    expect(isItemWorkProps({ item: 'A1', task: 'F1', kind: 'cards', stamp: 's' })).toBe(true);
  });
});
