import { describe, expect, test } from 'bun:test';
import {
  insertMark,
  markFromHash,
  marksIn,
  numberFiles,
  numberOfName,
  plainName,
  settleNumbers,
  withMarksMoved,
  withoutMarksOf,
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

  test('a name too long for the wire loses its middle and keeps its ending, never half an emoji', () => {
    const long = `${'x'.repeat(246)}.png`;
    const [done] = numberFiles([picture(long)], []);
    expect(done?.name.length).toBeLessThanOrEqual(255);
    expect(done?.name.startsWith('picture-1-xxx')).toBe(true);
    expect(done?.name.endsWith('xxxxxxxxxxxxxxxxxxx.png')).toBe(true);
    expect(done?.name).toContain('~');
    // An emoji (two signs) is never cut in two halves, at either cut.
    for (let at = 0; at < 4; at += 1) {
      const fancy = `${'x'.repeat(212 + at)}${'😀'.repeat(20)}.png`;
      const [cut] = numberFiles([picture(fancy)], []);
      expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(cut?.name ?? '')).toBe(
        false,
      );
      expect((cut?.name ?? '').length).toBeLessThanOrEqual(255);
    }
    // A name that fits is left whole.
    expect(numberFiles([picture('short.png')], [])[0]?.name).toBe('picture-1-short.png');
  });

  test('a carried number is kept only while it is free: a downloaded picture-1-shot.png added beside a held Picture 1 gets the next number', () => {
    expect(numberFiles([picture('picture-1-shot.png')], ['picture-1-shot.png']).map(file => file.name)).toEqual([
      'picture-2-shot.png',
    ]);
    // Inside one press: a numbered file first and a new one behind it never share a number.
    expect(numberFiles([picture('picture-1-a.png'), picture('b.png')], []).map(file => file.name)).toEqual([
      'picture-1-a.png',
      'picture-2-b.png',
    ]);
    // A carried number with no room for the next (999) is not kept: four digits are no number.
    expect(numberFiles([picture('picture-999-x.png'), picture('b.png')], []).map(file => file.name)).toEqual([
      'picture-1-x.png',
      'picture-2-b.png',
    ]);
    // Two carrying the same number in one press: the second moves on.
    expect(
      numberFiles([picture('picture-3-a.png'), picture('picture-3-b.png')], ['file-1-x.txt']).map(file => file.name),
    ).toEqual(['picture-3-a.png', 'picture-4-b.png']);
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

  test('two files of one number (two devices at once) are settled by the order: the first keeps it, a later one takes the next free number', () => {
    expect(settleNumbers(['picture-1-shed.jpg', 'picture-1-gate.jpg', 'file-2-notes.txt', 'plain.png'])).toEqual({
      names: ['picture-1-shed.jpg', 'picture-3-gate.jpg', 'file-2-notes.txt', 'plain.png'],
      moved: [{ index: 1, kind: 'Picture', from: 1, to: 3 }],
    });
    // The same input settles the same way on every device.
    expect(settleNumbers(['picture-1-a.png', 'picture-1-b.png']).names).toEqual(['picture-1-a.png', 'picture-2-b.png']);
    expect(withMarksMoved('see [Picture 1] and [File 1] and [Picture 2]', 'Picture', 1, 3)).toBe(
      'see [Picture 3] and [File 1] and [Picture 2]',
    );
  });

  test('the marks of the ONE number taken out turn into plain words, every other mark stays', () => {
    expect(withoutMarksOf('[Picture 1] and [Picture 2], [Picture 1] again, [File 1]', 'Picture', 1)).toBe(
      'Picture 1 (taken out) and [Picture 2], Picture 1 (taken out) again, [File 1]',
    );
    expect(withoutMarksOf('nothing here', 'Picture', 1)).toBe('nothing here');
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
