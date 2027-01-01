import { describe, expect, test } from 'bun:test';
import {
  approvedByOwnerText,
  changedByOwnerText,
  ferretChangedNotice,
  removedByOwnerText,
} from '../../../daemon/lib/rules/notices.ts';

describe('what the ferret is told when the owner changes its rules, and what the owner is told when a ferret does', () => {
  test('a rule the owner removed: the id, the words in quotes on one line, and that it no longer holds', () => {
    expect(removedByOwnerText({ id: 'R3', words: 'stop asking me before small fixes' })).toBe(
      'The owner removed your rule R3: "stop asking me before small fixes". It no longer holds.',
    );
  });

  test('a rule the owner changed: the old words and the new ones, each with its id', () => {
    expect(
      changedByOwnerText({ id: 'R3', words: 'use metric units' }, { id: 'R4', words: 'use metric units, always' }),
    ).toBe('The owner changed your rule R3: "use metric units" is now R4: "use metric units, always".');
  });

  test('a rule the owner approved: one by its words, several by their numbers, and which no longer hold', () => {
    const one = { id: 'R3', words: 'use metric units' };
    expect(approvedByOwnerText([one])).toBe(
      'The owner approved your rule R3: "use metric units". It holds from now on.',
    );
    expect(approvedByOwnerText([{ ...one, replaces: 'R1' }])).toEndWith('It holds from now on. R1 no longer holds.');
    const two = { id: 'R4', words: 'write plainly', replaces: 'R2' };
    expect(approvedByOwnerText([{ ...one, replaces: 'R1' }, two])).toBe(
      'The owner approved your rules R3, R4. They hold from now on. R1, R2 no longer hold.',
    );
  });

  test('a ferret wrote a rule down: the owner is told which, and that it waits for their yes', () => {
    const notice = ferretChangedNotice('lead', 'added', { id: 'R1', words: 'write plainly' });
    expect(notice.title).toBe('A ferret wrote down a rule');
    expect(notice.body).toBe(
      ':lead wrote down R1 as a rule: "write plainly". It waits for your yes, under Rules beside its chat.',
    );
  });

  test('a ferret dropped a rule: a rule the owner had approved says so, a note does not', () => {
    const own = ferretChangedNotice('lead', 'dropped', { id: 'R2', words: 'write plainly', approvedAt: 'then' });
    const note = ferretChangedNotice('lead', 'dropped', { id: 'R2', words: 'write plainly' });
    expect(own.title).toBe('A ferret dropped a rule');
    expect(own.body).toBe(':lead dropped its rule R2, which you had approved: "write plainly".');
    expect(note.body).toBe(':lead dropped its rule R2: "write plainly".');
  });

  test('a ferret replaced a rule: the old words and the new, and with no old rule it still reads', () => {
    const replaced = ferretChangedNotice(
      'lead',
      'replaced',
      { id: 'R5', words: 'ship on friday' },
      { id: 'R4', words: 'ship on thursday' },
    );
    expect(replaced.title).toBe('A ferret changed a rule');
    expect(replaced.body).toBe(
      ':lead replaced its rule R4: "ship on thursday" is now R5: "ship on friday". It waits for your yes, under Rules beside its chat.',
    );
    const asks = ferretChangedNotice(
      'lead',
      'replaced',
      { id: 'R5', words: 'ship on friday', replaces: 'R4' },
      { id: 'R4', words: 'ship on thursday' },
    );
    expect(asks.title).toBe('A ferret wants to change a rule');
    expect(asks.body).toBe(
      ':lead wants to change its rule R4: "ship on thursday" would be R5: "ship on friday". It waits for your yes, under Rules beside its chat; until then R4 holds.',
    );
    const noOld = ferretChangedNotice('lead', 'replaced', { id: 'R5', words: 'ship on friday' });
    expect(noOld.body).toBe(
      ':lead replaced its rule : "" is now R5: "ship on friday". It waits for your yes, under Rules beside its chat.',
    );
  });
});
