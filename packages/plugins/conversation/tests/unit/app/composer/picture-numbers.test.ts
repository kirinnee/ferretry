import { describe, expect, test } from 'bun:test';
import {
  insertMark,
  markFromHash,
  marksIn,
  numberFiles,
  numberOfName,
  plainName,
  withoutGoneMarks,
} from '../../../../app/composer/picture-numbers.ts';

const picture = (name: string) => new File(['x'], name, { type: 'image/png' });
const text = (name: string) => new File(['x'], name, { type: 'text/plain' });

describe('the number of a picture or file in a message box', () => {
  test('files are numbered from the highest number held plus one, a picture and a file in one row, an empty box from 1', () => {
    expect(numberFiles([picture('a.png'), text('b.txt')], []).map(file => file.name)).toEqual([
      'picture-1-a.png',
      'file-2-b.txt',
    ]);
    // 2 was taken out: the box holds 1 and 3, so the next is 4, never 2 again.
    expect(numberFiles([picture('c.png')], ['picture-1-a.png', 'file-3-b.txt']).map(file => file.name)).toEqual([
      'picture-4-c.png',
    ]);
    // A file that carries its number keeps it.
    expect(numberFiles([picture('picture-5-d.png')], ['picture-1-a.png']).map(file => file.name)).toEqual([
      'picture-5-d.png',
    ]);
    expect(numberFiles([picture('a.png')], [])[0]?.type).toBe('image/png');
  });

  test('a stored name says its number and kind, and the plain name is what a person knows it by', () => {
    expect(numberOfName('picture-2-shot.png')).toEqual({ kind: 'Picture', number: 2 });
    expect(numberOfName('file-12-notes.pdf')).toEqual({ kind: 'File', number: 12 });
    expect(numberOfName('shot.png')).toBeUndefined();
    expect(numberOfName('picture-0-x.png')).toBeUndefined();
    expect(plainName('picture-2-shot.png')).toBe('shot.png');
    expect(plainName('picture-2-')).toBe('picture-2-');
    expect(plainName('shot.png')).toBe('shot.png');
  });

  test('a mark goes in at the caret with a space kept either side, none doubled, none before a stop', () => {
    expect(insertMark('the button in', 13, 13, '[Picture 2]')).toEqual({
      text: 'the button in [Picture 2]',
      caret: 25,
    });
    expect(insertMark('a b', 1, 1, '[Picture 1]')).toEqual({ text: 'a [Picture 1] b', caret: 13 });
    expect(insertMark('is cut.', 6, 6, '[Picture 1]')).toEqual({ text: 'is cut [Picture 1].', caret: 18 });
    expect(insertMark('', 0, 0, '[File 3]')).toEqual({ text: '[File 3]', caret: 8 });
    expect(
      marksIn('see [Picture 2] and [File 10], not [Picture 0] or [picture 2]').map(found => [found.kind, found.number]),
    ).toEqual([
      ['Picture', 2],
      ['File', 10],
    ]);
  });

  test('the marks of numbers no longer held turn into plain words, the others stay', () => {
    const held = [{ kind: 'Picture', number: 2 }] as const;
    expect(withoutGoneMarks('[Picture 1] and [Picture 2], [Picture 1] again', held)).toEqual({
      text: 'Picture 1 (taken out) and [Picture 2], Picture 1 (taken out) again',
      gone: ['Picture 1'],
    });
    expect(withoutGoneMarks('nothing here', held).gone).toEqual([]);
  });

  test('"#2" before a space or a stop becomes the mark of file 2 only when one has that number and the hash starts a word', () => {
    const held = [{ kind: 'Picture', number: 2 }] as const;
    expect(markFromHash('see #2 ', 7, held)).toEqual({ text: 'see [Picture 2] ', caret: 16 });
    expect(markFromHash('see #2, ok', 7, held)).toEqual({ text: 'see [Picture 2], ok', caret: 16 });
    expect(markFromHash('see #2', 6, held)).toBeUndefined();
    expect(markFromHash('see #3 ', 7, held)).toBeUndefined();
    expect(markFromHash('issue#2 ', 8, held)).toBeUndefined();
    expect(markFromHash('see #T2 ', 8, held)).toBeUndefined();
    expect(markFromHash('see #23 ', 8, held)).toBeUndefined();
  });
});
