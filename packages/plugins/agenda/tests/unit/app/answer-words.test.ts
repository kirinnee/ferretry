import { describe, expect, it } from 'bun:test';
import { choiceSent, sentLine } from '../../../app/lib/answer-words.ts';

describe('sentLine', () => {
  it('says "Sent to your ferret." for a form, never "With your ferret: Answers"', () => {
    expect(sentLine({ sent: 'form' })).toBe('Sent to your ferret.');
  });
  it('keeps the pressed answer for an ordinary one, and an option really called "form" is only an option', () => {
    expect(sentLine(choiceSent('Blue'))).toBe('With your ferret: Blue');
    expect(sentLine(choiceSent('form'))).toBe('With your ferret: form');
    expect(sentLine(choiceSent(''))).toBe('With your ferret');
    expect(sentLine(undefined)).toBe('With your ferret');
  });
});
