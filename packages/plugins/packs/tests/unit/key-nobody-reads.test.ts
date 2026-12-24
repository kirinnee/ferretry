import { expect, test } from 'bun:test';
import { PACKS_CONFIG } from '../../contract/index.ts';

test('packs.yaml: jev.usdPerDay and decision each warn that nothing reads them, and a plain file says nothing', () => {
  const notes = PACKS_CONFIG.notes?.({ decision: 'jev', jev: { usdPerDay: 3 } }) ?? [];
  expect(notes.map(note => (typeof note === 'string' ? note : note.message))).toEqual([
    expect.stringContaining('jev.usdPerDay is not in effect'),
    expect.stringContaining('decision is not in effect'),
  ]);
  expect(PACKS_CONFIG.notes?.({ enabled: true })).toEqual([]);
  expect(PACKS_CONFIG.notes?.(undefined)).toEqual([]);
});
