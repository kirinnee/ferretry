/** The owner's item says what his yes also does, in his words, before the button (`contract/work/fits-yes.ts`). */
import { describe, expect, it } from 'bun:test';
import type { FitsLine } from '../../../contract/work/fits.ts';
import { fitsPlanLines, type YesRow, yesAlsoLines } from '../../../contract/work/fits-yes.ts';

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
      '- closes Badge colour: this one replaces it',
      '- makes this a part of Login page',
      '- starts only after Config split is done',
    ]);
  });

  it('says that a task being built is not stopped but waited for', () => {
    expect(yesAlsoLines([row('joins', 'F12', 'Login page', true)])[1]).toBe(
      '- makes this a part of Login page, which is being built: this part waits for it',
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
    expect(lines[1]).toBe('- starts only after A very long name of a task… is done');
    expect(lines.at(-1)).toBe('- and 2 more');
    expect(lines.every(line => line.length <= 80)).toBe(true);
  });
});

describe('fitsPlanLines', () => {
  const line = (kind: FitsLine['kind'], task: string | undefined, why: string, byFerretry = false): FitsLine => ({
    kind,
    ...(task === undefined ? {} : { task }),
    why,
    byFerretry,
  });
  const titles: Record<string, string> = { F9: 'Badge colour', F12: 'Login page' };

  it('says the plan line before the yes, naming each task as it is now', () => {
    expect(
      fitsPlanLines([line('joins', 'F12', 'same screen'), line('waits', 'F9', 'needs its colour')], id => titles[id]),
    ).toEqual([
      'How it fits the open work:',
      '- joins Login page: same screen',
      '- waits for Badge colour: needs its colour',
    ]);
  });

  it('says that a plan stands alone, with what was looked at, and marks a line the Board wrote itself', () => {
    expect(
      fitsPlanLines([line('nothing', undefined, 'looked at 12 open tasks, none is about badges')], () => undefined),
    ).toEqual(['How it fits the open work:', '- stands alone: looked at 12 open tasks, none is about badges']);
    expect(fitsPlanLines([line('nothing', undefined, 'no other open task', true)], () => undefined)[1]).toBe(
      '- stands alone: no other open task (written by Ferretry)',
    );
  });

  it('draws nothing for a plan with no line, and no title for a task that is gone', () => {
    expect(fitsPlanLines([], () => undefined)).toEqual([]);
    expect(fitsPlanLines([line('joins', 'F77', 'same screen')], () => undefined)[1]).toBe(
      '- joins a task no longer on the board: same screen',
    );
  });
});
