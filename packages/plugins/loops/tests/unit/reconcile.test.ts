import { describe, expect, test } from 'bun:test';
import { rowMove } from '../../daemon/lib/reconcile.ts';

describe('a loop row follows its file (one switch, rows for the rest)', () => {
  test('a file that is on moves only an `off` row, to `on`', () => {
    expect(rowMove({ enabled: true })).toEqual({ from: ['off'], to: 'on' });
  });

  test('a file that is off, or gone, moves on/paused/halted to `off` and never touches `done`', () => {
    expect(rowMove({ enabled: false })).toEqual({ from: ['on', 'paused', 'halted'], to: 'off' });
    expect(rowMove(undefined)).toEqual({ from: ['on', 'paused', 'halted'], to: 'off' });
    expect(rowMove(undefined).from).not.toContain('done');
  });

  test("an enabled file never moves a paused or halted row (pause is the row's, the switch is the file's)", () => {
    expect(rowMove({ enabled: true }).from).not.toContain('paused');
    expect(rowMove({ enabled: true }).from).not.toContain('halted');
  });
});
