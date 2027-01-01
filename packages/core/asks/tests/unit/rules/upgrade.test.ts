import { describe, expect, test } from 'bun:test';
import { AsksRulesFile } from '../../../contract/rules.ts';
import { ownersWordsAreApproved } from '../../../contract/rules.upgrade.ts';

const rule = (id: string, more: object) => ({
  id,
  words: 'write plainly',
  at: `2026-12-24T20:0${id.slice(1)}:00.000Z`,
  source: 'ferret-note',
  writtenBy: 'ferret',
  ...more,
});

describe('the rules file, format 1 to 2', () => {
  test('what held as the owner’s word goes on holding from the day it was written down; a ferret’s own note waits', () => {
    const old = {
      last: 3,
      rules: [
        rule('R1', { source: 'owner-message' }),
        rule('R2', { source: 'owner-message', writtenBy: 'owner' }),
        rule('R3', {}),
      ],
    };
    const fresh = ownersWordsAreApproved(old) as { rules: { approvedAt?: string }[] };
    expect(fresh.rules.map(each => each.approvedAt)).toEqual([
      '2026-12-24T20:01:00.000Z',
      '2026-12-24T20:02:00.000Z',
      undefined,
    ]);
    expect(fresh.rules.map(({ approvedAt: _yes, ...rest }) => rest)).toEqual(old.rules as never);
    expect(fresh).not.toHaveProperty('agendaItem');
    expect(AsksRulesFile.schema?.safeParse(fresh).success).toBe(true);
  });

  test('what is not a rules body is refused, and the file declares format 2', () => {
    expect(() => ownersWordsAreApproved({ nothing: true })).toThrow();
    expect(AsksRulesFile.format).toBe(2);
  });
});
