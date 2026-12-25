import { describe, expect, test } from 'bun:test';
import { changedByOwnerText, ferretChangedNotice, removedByOwnerText } from '../../../daemon/lib/rules/notices.ts';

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

  test('a ferret wrote a rule down: the owner is told which, and how to take it back', () => {
    const notice = ferretChangedNotice('lead', 'added', { id: 'R1', words: 'write plainly', source: 'ferret-note' });
    expect(notice.title).toBe('A ferret wrote down a rule');
    expect(notice.body).toContain(':lead wrote down R1 as a rule that holds from now on: "write plainly".');
    expect(notice.body).toContain("Remove it on the ferret's page");
  });

  test('a ferret dropped a rule: a rule that stood in the owner’s own words says so, a note does not', () => {
    const own = ferretChangedNotice('lead', 'dropped', { id: 'R2', words: 'write plainly', source: 'owner-message' });
    const note = ferretChangedNotice('lead', 'dropped', { id: 'R2', words: 'write plainly', source: 'ferret-note' });
    expect(own.title).toBe('A ferret dropped a rule');
    expect(own.body).toBe(':lead dropped its rule R2, which stood in your own words: "write plainly".');
    expect(note.body).toBe(':lead dropped its rule R2: "write plainly".');
  });

  test('a ferret replaced a rule: the old words and the new, and with no old rule it still reads', () => {
    const replaced = ferretChangedNotice(
      'lead',
      'replaced',
      { id: 'R5', words: 'ship on friday', source: 'ferret-note' },
      { id: 'R4', words: 'ship on thursday' },
    );
    expect(replaced.title).toBe('A ferret changed a rule');
    expect(replaced.body).toBe(':lead replaced its rule R4: "ship on thursday" is now R5: "ship on friday".');
    const noOld = ferretChangedNotice('lead', 'replaced', { id: 'R5', words: 'ship on friday', source: 'ferret-note' });
    expect(noOld.body).toBe(':lead replaced its rule : "" is now R5: "ship on friday".');
  });
});
