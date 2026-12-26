import { describe, expect, it } from 'bun:test';
import { choiceSent, sentLine } from '../../../app/lib/answer-words.ts';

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
});
