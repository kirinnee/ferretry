/** The owner's item says what his yes also does, in his words, before the button (`contract/work/fits-yes.ts`). */
import { describe, expect, it } from 'bun:test';
import { type YesRow, yesAlsoLines } from '../../../contract/work/fits-yes.ts';

const row = (kind: YesRow['kind'], id: string, title: string, building = false): YesRow => ({
  kind,
  id,
  title,
  building,
});

describe('yesAlsoLines', () => {
  it('says nothing when the plan touches no task', () => {
    expect(yesAlsoLines([])).toEqual([]);
  });

  it('says each of the three in plain words under "Your yes also:"', () => {
    expect(
      yesAlsoLines([
        row('replaces', 'F9', 'Badge colour'),
        row('joins', 'F12', 'Login page'),
        row('waits', 'F7', 'Config split'),
      ]),
    ).toEqual([
      'Your yes also:',
      '- closes &F9 Badge colour: this one replaces it',
      '- makes this a part of &F12 Login page',
      '- starts only after &F7 Config split is done',
    ]);
  });

  it('says that a task being built is not stopped but waited for', () => {
    expect(yesAlsoLines([row('joins', 'F12', 'Login page', true)])[1]).toBe(
      '- makes this a part of &F12 Login page, which is being built: this part waits for it',
    );
  });

  it('cuts a long name, draws three rows at most and counts the rest', () => {
    const lines = yesAlsoLines([
      row('waits', 'F1', 'A very long name of a task that would not fit a narrow screen at all'),
      row('waits', 'F2', 'Two'),
      row('waits', 'F3', 'Three'),
      row('waits', 'F4', 'Four'),
      row('waits', 'F5', 'Five'),
    ]);
    expect(lines).toHaveLength(5);
    expect(lines[1]).toBe('- starts only after &F1 A very long name of a task… is done');
    expect(lines.at(-1)).toBe('- and 2 more');
    expect(lines.every(line => line.length <= 80)).toBe(true);
  });
});
