import { describe, expect, test } from 'bun:test';
import { joinSlice, joinSlices, trimGuess } from '../../../daemon/lib/google/seams.ts';

/** The cases are the seams the 30-clip comparison showed (the clip's slices, as Google settled them). */
describe('joining the slices Google settles', () => {
  test('a slice that opens with the end of the one before says it once', () => {
    expect(joinSlice('the sea unbroken all round', 'round, no land in sight')).toBe(
      'the sea unbroken all round no land in sight',
    );
    expect(joinSlice('turnips and carrots and bruised', 'bruised potatoes and fat')).toBe(
      'turnips and carrots and bruised potatoes and fat',
    );
  });

  test('a repeat of several words is dropped whole, whatever the case and punctuation', () => {
    expect(joinSlice('titian, Holbein, Turner, and', 'and Tintaret in almost the same terms')).toBe(
      'titian, Holbein, Turner, and Tintaret in almost the same terms',
    );
    expect(joinSlice('the hunter or the savage', 'The HUNTER, or the savage is ever known')).toBe(
      'the hunter or the savage is ever known',
    );
  });

  test('a word said again but spelled a little differently is the same word', () => {
    expect(joinSlice('Turner, and Tincaret', 'and Tintaret in almost')).toBe('Turner, and Tincaret in almost');
  });

  test('one extra word before the repeat is dropped with it (two words or more repeat)', () => {
    expect(joinSlice('bruised potatoes and fat', 'fruits and fat mutton pieces')).toBe(
      'bruised potatoes and fat mutton pieces',
    );
  });

  test('a window that begins on a word it already settled does not say it twice', () => {
    expect(joinSlice('settlements, Though none but', 'Though the hunter or the savage')).toBe(
      'settlements, Though none but the hunter or the savage',
    );
    expect(joinSlice('the emergence of', 'emergence the lady')).toBe('the emergence of the lady');
  });

  test('words that people really double are not merged across a seam', () => {
    expect(joinSlice('I said that', 'that he was late')).toBe('I said that that he was late');
    expect(joinSlice('he had', 'had enough')).toBe('he had had enough');
    expect(joinSlice('it was very', 'very good')).toBe('it was very very good');
  });

  test('different words are never merged, and a short word is not a repeat from further back', () => {
    expect(joinSlice('the cat and the', 'dog sat down')).toBe('the cat and the dog sat down');
    expect(joinSlice('the cat and', 'the dog sat down')).toBe('the cat and the dog sat down');
    expect(joinSlice('he went to', 'to the shops')).toBe('he went to the shops');
  });

  test("inside a slice nothing is touched: a repeat there is the person's", () => {
    expect(joinSlices(['no no no', 'I will not'])).toBe('no no no I will not');
    expect(joinSlices(['bye bye now', 'see you'])).toBe('bye bye now see you');
  });

  test('empty slices and the first slice join cleanly', () => {
    expect(joinSlices([])).toBe('');
    expect(joinSlices(['hello there'])).toBe('hello there');
    expect(joinSlice('', 'hello')).toBe('hello');
    expect(joinSlice('hello', '')).toBe('hello');
  });

  test('distinct numbers that are a digit apart are two numbers, not one heard twice', () => {
    expect(joinSlices(['Open port 100001.', '100002 must stay closed.'])).toBe(
      'Open port 100001. 100002 must stay closed.',
    );
    expect(joinSlice('call 5550101', '5550102 now')).toBe('call 5550101 5550102 now');
    expect(joinSlice('port 8080', '8080 is open')).toBe('port 8080 is open'); // the same number across a seam is the repeat it looks like
  });

  test('a new slice that is only the repeat adds nothing', () => {
    expect(joinSlice('the sea unbroken', 'unbroken')).toBe('the sea unbroken');
  });
});

describe('the words guessed after the person stopped', () => {
  test('a trailing comma and one or two small words are cut, and the sentence is closed', () => {
    expect(trimGuess('all round, no land in sight, no')).toBe('all round, no land in sight.');
    expect(trimGuess('to work out in a more or less elaborate system, and the')).toBe(
      'to work out in a more or less elaborate system.',
    );
    expect(trimGuess('was a temporary exhibit, and')).toBe('was a temporary exhibit.');
  });

  test('words the person said and the model closed with a full stop are theirs, never a guess', () => {
    expect(trimGuess('My answer is, no.')).toBe('My answer is, no.');
    expect(trimGuess('Is it open, and?')).toBe('Is it open, and?');
  });

  test('anything else is left as it was', () => {
    expect(trimGuess('so I told him, and he laughed')).toBe('so I told him, and he laughed');
    expect(trimGuess('yes, and then we left, and')).toBe('yes, and then we left.');
    expect(trimGuess('no comma and the')).toBe('no comma and the');
    expect(trimGuess('it is done.')).toBe('it is done.');
    expect(trimGuess('')).toBe('');
  });
});
