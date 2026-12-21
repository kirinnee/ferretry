import { describe, expect, test } from 'bun:test';
import {
  AskIdSchema,
  ClosedCursorSchema,
  closedCursorBefore,
  closedCursorOf,
  parseClosedCursor,
} from '../../contract/v2/index.ts';

const at = (hour: number): string => `2026-12-09T${String(hour).padStart(2, '0')}:00:00.000Z`;
const place = (hour: number, id: string) => closedCursorOf(at(hour), AskIdSchema.parse(id));

describe('a place in the closed list (when it ended, then its id)', () => {
  test('is made from the instant and the id, and taken apart again', () => {
    const cursor = place(9, 'A12');
    expect(cursor).toBe('2026-12-09T09:00:00.000Z~A12');
    expect(ClosedCursorSchema.safeParse(cursor).success).toBe(true);
    expect(parseClosedCursor(cursor)).toEqual({ at: at(9), id: 12 });
  });

  test('is not an ask id, not an instant alone, and not a place with no row', () => {
    for (const text of ['A12', at(9), `${at(9)}~12`, `${at(9)}~A0`, '~A12', 'nope'])
      expect(ClosedCursorSchema.safeParse(text).success).toBe(false);
  });

  test('is further down the list when it ended earlier, or at the same instant with a lower id', () => {
    expect(closedCursorBefore(place(8, 'A9'), place(9, 'A1'))).toBe(true);
    expect(closedCursorBefore(place(9, 'A1'), place(8, 'A9'))).toBe(false);
    expect(closedCursorBefore(place(9, 'A3'), place(9, 'A4'))).toBe(true);
    expect(closedCursorBefore(place(9, 'A4'), place(9, 'A3'))).toBe(false);
    expect(closedCursorBefore(place(9, 'A4'), place(9, 'A4'))).toBe(false);
  });
});
