import { describe, it } from 'bun:test';
import should from 'should';
import { rowsOf, tallTailEndsPayload } from '../../../../daemon/lib/tmux/tall-box.ts';

/**
 * A row filled EXACTLY to the edge passes the space after its last word to the next row, which then holds one letter less. Measured
 * on a real Claude Code 2.1.353 (fullscreen display, 50 columns): a first row of 45 letters leaves the next row 46, a first row of
 * exactly 46 leaves it 45. The model did not know, so a paragraph with one such row (and an indented list) was never proved and the
 * message stayed unsent. The screens below are real ones, with made-up words.
 */
const COLUMNS = 50;
const rule = (label: string): string => `${'─'.repeat(3)} ${label} `.padEnd(COLUMNS, '─');
const folded = (hidden: number, shown: readonly string[]): string =>
  [
    '✻ Crunched for 0s · done 12:39 PM',
    '',
    rule(`↑ ${hidden} more`),
    ...shown.map(row => `  ${row}`),
    '─'.repeat(COLUMNS),
    '  ⏵⏵ bypass permissions on (shift+tab to cycle)',
  ].join('\n');

// Paragraph B: one row filled exactly to the edge ("…is so auto merge commit it" is 46 letters at 50 columns).
const PARAGRAPH_B =
  'tag1 to and moved armed not has merge is ask is it moved the round only linked only of the status is auto the it has moved built has while auto it this armed moved task now exact auto round this exact the is has and the so is ask is ask auto is so auto merge commit it armed only your no lead auto your about again your is of this round armed of about status ask ask of linked round merge of no built request commit commit again live or is auto is not merge round the endtag1';
const PARAGRAPH_B_SHOWN = [
  'auto round this exact the is has and the so',
  'is ask is ask auto is so auto merge commit it',
  'armed only your no lead auto your about again',
  'your is of this round armed of about status',
  'ask ask of linked round merge of no built',
  'request commit commit again live or is auto is',
  'not merge round the endtag1',
];

// The same with an indented list: two lines of 4 spaces and "- ".
const LIST =
  'tag2 the list:\n    - first point status of the round is moved to built and the task has no live pull request linked while auto merge is not armed so merge only this exact commit status of the round is moved to built and the\n    - second point status of the round is moved to built and the task has no live pull request linked while auto merge is not armed so merge only this exact commit status of the round is moved to built and the endtag2';
const LIST_SHOWN = [
  'so merge only this exact commit status of the',
  'round is moved to built and the',
  '    - second point status of the round is',
  'moved to built and the task has no live pull',
  'request linked while auto merge is not armed',
  'so merge only this exact commit status of the',
  'round is moved to built and the endtag2',
];

describe('a row filled exactly to the edge', () => {
  it('should leave the next row one letter less: 46 then 45, but 45 then 46', () => {
    const word = (letters: number, mark: string): string => mark.repeat(letters);
    // 40 + 1 + 5 = 46: the row is full; the next word starts a row that already holds the carried space.
    const full = `${word(40, 'a')} ${word(5, 'b')} ${word(45, 'c')} ${word(2, 'd')}`;
    should(rowsOf(full, COLUMNS)).eql([`${word(40, 'a')} ${word(5, 'b')}`, ` ${word(45, 'c')}`, word(2, 'd')]);
    // 40 + 1 + 4 = 45: the space fits on the first row, so the next row holds a full 46.
    const short = `${word(40, 'a')} ${word(4, 'b')} ${word(46, 'c')} ${word(2, 'd')}`;
    should(rowsOf(short, COLUMNS)).eql([`${word(40, 'a')} ${word(4, 'b')}`, word(46, 'c'), word(2, 'd')]);
  });

  it('should still count a line that ends exactly at the edge as one row', () => {
    should(rowsOf(`${'a'.repeat(40)} ${'b'.repeat(5)}`, COLUMNS)).have.length(1);
    should(rowsOf(`${'a'.repeat(40)} ${'b'.repeat(5)}\nnext`, COLUMNS)).have.length(2);
  });

  it('should prove paragraph B: the 11 rows real Claude drew, 4 folded away and 7 shown', () => {
    should(rowsOf(PARAGRAPH_B, COLUMNS)).have.length(11);
    should(tallTailEndsPayload(folded(4, PARAGRAPH_B_SHOWN), PARAGRAPH_B)).equal(true);
  });

  it('should prove the indented list: the 11 rows real Claude drew, 4 folded away and 7 shown', () => {
    should(rowsOf(LIST, COLUMNS)).have.length(11);
    should(tallTailEndsPayload(folded(4, LIST_SHOWN), LIST)).equal(true);
  });

  it('should still refuse a box that shows a different tail, or hides the wrong number of rows', () => {
    should(tallTailEndsPayload(folded(3, PARAGRAPH_B_SHOWN), PARAGRAPH_B)).equal(false);
    should(tallTailEndsPayload(folded(5, PARAGRAPH_B_SHOWN), PARAGRAPH_B)).equal(false);
    should(
      tallTailEndsPayload(folded(4, [...PARAGRAPH_B_SHOWN.slice(0, 6), 'not merge round the end']), PARAGRAPH_B),
    ).equal(false);
  });
});
