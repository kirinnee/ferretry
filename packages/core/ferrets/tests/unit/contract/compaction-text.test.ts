import { describe, expect, test } from 'bun:test';
import {
  type CompactionExtras,
  compactionExtrasOf,
  compactionKeepLines,
  compactionPageTemplate,
  compactionReabsorbTemplate,
} from '../../../contract/index.ts';

/** The frame of what a ferret reads again after its context went, and the list each plugin adds to. */

const WORK: CompactionExtras = {
  order: 10,
  reabsorb: 'Read your parcel.',
  keep: 'your parcel number',
  reread: 'the parcel',
};
const RULES: CompactionExtras = {
  order: 50,
  reabsorb: 'Read your rules.',
  page: 'Your rules stand below.',
  reread: 'the rules',
};
const REST: CompactionExtras = { order: 51, reabsorb: 'Read the rest.', page: '', keep: 'the rest' };

describe('what a ferret reads again after its context went', () => {
  test('with no plugin: the assignment and the messages it owes, and no plugin is named', () => {
    const lines = [
      ...compactionReabsorbTemplate(),
      ...compactionReabsorbTemplate([], 'clear'),
      ...compactionKeepLines(),
    ];
    expect(compactionReabsorbTemplate().map(line => line.slice(0, 12))).toEqual([
      'You were jus',
      'Before you c',
      '1. Your assi',
      '2. Messages ',
      'Then carry o',
    ]);
    expect(lines.join('\n')).not.toMatch(/agenda|topic|task|board|loop|rule/iu);
    expect(compactionPageTemplate()).toBeUndefined();
    expect(compactionPageTemplate([WORK])).toBeUndefined();
    expect(compactionPageTemplate([WORK, REST])).toBeUndefined();
  });

  test('every plugin adds its own, in the order they ask for, and the last one takes nothing from the others', () => {
    const extras = compactionExtrasOf([
      { kind: 'compaction', ...REST },
      { kind: 'env', env: {} },
      { kind: 'compaction', ...RULES },
      { kind: 'compaction', reabsorb: 'First, with no place asked for.' },
      { kind: 'compaction', ...WORK },
    ]);
    expect(extras).toEqual([{ reabsorb: 'First, with no place asked for.' }, WORK, RULES, REST]);
    expect(compactionReabsorbTemplate(extras).slice(3, 7)).toEqual([
      '2. First, with no place asked for.',
      '3. Read your parcel.',
      '4. Read your rules.',
      '5. Read the rest.',
    ]);
    const keep = compactionKeepLines(extras).join(' ');
    expect(keep).toContain(
      'your assignment and how far you are; your parcel number; the rest; every message you still owe',
    );
    expect(keep).toContain('read the assignment, the parcel, the rules and the owed messages again');
  });

  test('where a page is printed, a plugin says the shorter words, or none, and the numbers have no hole', () => {
    const page = compactionPageTemplate([WORK, RULES, REST], 'clear');
    expect(page?.before.slice(3)).toEqual(['2. Read your parcel.', '3. Your rules stand below.']);
    expect(page?.after[0]).toStartWith('4. Messages you still owe');
    expect(page?.before[0]).toContain('Your context was cleared');
  });
});
