import { describe, expect, it } from 'bun:test';
import { FORM_SENT_LABEL, sentLine } from '../../../app/lib/answer-words.ts';

describe('sentLine', () => {
  it('says "Sent to your ferret." for a form, never "With your ferret: Answers"', () => {
    expect(sentLine(FORM_SENT_LABEL)).toBe('Sent to your ferret.');
  });
  it('keeps the pressed answer for an ordinary one', () => {
    expect(sentLine('Blue')).toBe('With your ferret: Blue');
    expect(sentLine(undefined)).toBe('With your ferret');
  });
});
