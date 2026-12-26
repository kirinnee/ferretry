import { describe, expect, it } from 'bun:test';
import { answeredLine, choiceSent, NOT_SURE, refusedLine, sentLine } from '../../../app/lib/answer-words.ts';
import { CHANGED_SINCE } from '../../../app/lib/ask-answers.ts';

describe('sentLine', () => {
  it('says "Answered." for a form, never "Answered: Answers"', () => {
    expect(sentLine({ sent: 'form' })).toBe('Answered.');
  });
  it('keeps the pressed answer for an ordinary one, and an option really called "form" is only an option', () => {
    expect(sentLine(choiceSent('Blue'))).toBe('Answered: Blue');
    expect(sentLine(choiceSent('form'))).toBe('Answered: form');
    expect(sentLine(choiceSent(''))).toBe('Answered.');
    expect(sentLine(undefined)).toBe('Answered.');
  });
  it('names the item where another one stands under it', () => {
    expect(answeredLine('Colour of the door', choiceSent('Blue'))).toBe('Answered “Colour of the door”: Blue');
    expect(answeredLine('Colour of the door', undefined)).toBe('Answered “Colour of the door”.');
    expect(answeredLine('', choiceSent('Blue'))).toBe('Answered: Blue');
  });
});

describe('an answer that did not count, away from its item', () => {
  it.each([
    ['Paint the lid', 'No.', 'Your answer to “Paint the lid” was not taken. No.'],
    [undefined, 'No.', 'Your answer to one item was not taken. No.'],
    ['Paint the lid', NOT_SURE, 'Not sure your answer to “Paint the lid” arrived. Look at it before you try again.'],
    [
      'Paint the lid',
      CHANGED_SINCE,
      'Your answer to “Paint the lid” did not count: this changed in the meantime. Look at it again.',
    ],
  ])('%s, %s', (title, message, line) => {
    expect(refusedLine(title, message)).toBe(line);
  });
});
