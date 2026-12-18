import { describe, expect, test } from 'bun:test';
import { askBuzzPath, buzzBody, buzzTitle, clipAtWord } from '../../contract/index.ts';
import { requestNotificationPath } from '../../contract/v2/index.ts';

describe('clipAtWord', () => {
  test('keeps a short line whole and one-lines it', () => {
    expect(clipAtWord('  fix   the\nbadge ', 40)).toBe('fix the badge');
  });

  test('cuts a long line at a word with an ellipsis', () => {
    const clipped = clipAtWord('review the release notes before the owner reads them tonight', 30);
    expect(clipped.length).toBeLessThanOrEqual(30);
    expect(clipped.endsWith('…')).toBe(true);
    expect(clipped).not.toMatch(/\s…$/u);
  });
});

describe('buzzTitle', () => {
  test('writes an ordinary title as written, clipped at 40', () => {
    expect(buzzTitle('Badge colour is at Released')).toBe('Badge colour is at Released');
    expect(buzzTitle('x'.repeat(100)).length).toBeLessThanOrEqual(40);
  });

  test('labels a title that reads as the daemon’s new-device alert, in any letters that look like it', () => {
    expect(buzzTitle('A new device was paired')).toMatch(/^Ferret “/u);
    // Cyrillic е and о look like the Latin letters.
    expect(buzzTitle('A nеw dеvice was paired')).toMatch(/^Ferret “/u);
    expect(buzzTitle('new device!')).toMatch(/^Ferret “/u);
  });

  test('labels a title that reads as the Request push', () => {
    expect(buzzTitle('A ferret needs your approval')).toMatch(/^Ferret “/u);
    expect(buzzTitle('a fеrret needs your аpproval!')).toMatch(/^Ferret “/u);
    // the old approve-on-phone heading is a card heading now, not a push a ferret could be mistaken for
    expect(buzzTitle('Approve on your phone')).toBe('Approve on your phone');
  });

  test('keeps a labelled title inside the title limit', () => {
    expect(buzzTitle('A new device was paired, please approve on your phone right now').length).toBeLessThanOrEqual(41);
  });
});

describe('buzzBody', () => {
  test('is one line of at most 120 characters', () => {
    expect(buzzBody(`${'word '.repeat(60)}`).length).toBeLessThanOrEqual(120);
    expect(buzzBody('a\nb')).toBe('a b');
  });
});

describe('where a buzz opens', () => {
  test('a machine ask opens the Agenda page at the ask, never /ferrets//chat', () => {
    expect(askBuzzPath('', 'A12' as never)).toBe('/agenda?ask=A12');
    expect(askBuzzPath('f1', 'A3' as never)).toBe('/ferrets/f1/chat?ask=A3');
    // A Request (kind input) opens the modal on the machine's home, whatever ferret raised it.
    expect(askBuzzPath('f1', 'A3' as never, 'input')).toBe('/?ask=A3');
    expect(askBuzzPath('', 'A3' as never, 'input')).toBe('/?ask=A3');
    expect(askBuzzPath('f1', 'A3' as never, 'yesno')).toBe('/ferrets/f1/chat?ask=A3');
    expect(requestNotificationPath('A12' as never)).toBe('/?ask=A12');
  });
});
