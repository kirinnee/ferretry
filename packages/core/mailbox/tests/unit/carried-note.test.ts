import { describe, expect, test } from 'bun:test';
import {
  carriedNote,
  messageWithAttachments,
  parseMessageAttachments,
  withoutCarriedNotes,
} from '../../contract/index.ts';

describe('a note that went under a message', () => {
  const NOTE = carriedNote('Agenda is OFF for you.');

  test('comes off again, one or several, also inside Claude’s paste mark', () => {
    expect(NOTE).toBe('\n\nFrom Ferretry, not from the owner: Agenda is OFF for you.');
    expect(withoutCarriedNotes(`hello${NOTE}`)).toBe('hello');
    expect(withoutCarriedNotes(`two\n\nparts${NOTE}${carriedNote('More.')}\n`)).toBe('two\n\nparts\n');
    expect(withoutCarriedNotes(`<pasted_content id="a">\nhello${NOTE}\n</pasted_content>`)).toBe(
      '<pasted_content id="a">\nhello\n</pasted_content>',
    );
  });

  test('takes nothing from a text that has words after it, or none of it', () => {
    for (const text of ['hello', `${NOTE}\nand then my own words`, 'From Ferretry, not from the owner: hm'])
      expect(withoutCarriedNotes(text)).toBe(text);
  });

  test('stands under the files of a message, and the files are still read', () => {
    const files = [{ path: '/tmp/a.png', mime: 'image/png' }];
    expect(parseMessageAttachments(`${messageWithAttachments('look', files)}${NOTE}`)).toEqual({
      message: 'look',
      files,
    });
  });
});
