import { describe, expect, it } from 'bun:test';
import { sameTypedText } from '../../src/drawn-text.ts';

describe('sameTypedText: the typed text, wrapped, never edited', () => {
  it('should match the text as typed, and as a TUI wraps it at a space or inside a long word', () => {
    expect(sameTypedText('Please compare item 123456', 'Please compare item 123456')).toBe(true);
    expect(sameTypedText('Please compare\nitem 123456', 'Please compare item 123456')).toBe(true);
    expect(sameTypedText('Please compare item 123\n456', 'Please compare item 123456')).toBe(true);
    expect(
      sameTypedText('Read the file /a/b/\n  turns/turn-007.md now', 'Read the file /a/b/turns/turn-007.md now'),
    ).toBe(true);
    expect(sameTypedText('one\n\ntwo', 'one\n\n  two')).toBe(true);
  });

  it('should refuse a draft that differs only by whitespace (review of PR 3357: a person’s draft was submitted)', () => {
    expect(sameTypedText('Please compare item 123 456', 'Please compare item 123456')).toBe(false);
    expect(sameTypedText('Please compare item 123456', 'Please compare item 123 456')).toBe(false);
    expect(sameTypedText('Please  compare item 123456', 'Please compare item 123456')).toBe(false);
    expect(sameTypedText('one\ntwo', 'one\n\ntwo')).toBe(false);
    expect(sameTypedText('one\n\ntwo', 'one two')).toBe(false);
  });

  it('should refuse any other edit, a clip and an empty box', () => {
    expect(sameTypedText('Please compare item 123456.', 'Please compare item 123456')).toBe(false);
    expect(sameTypedText('Please compare item 1234…', 'Please compare item 123456')).toBe(false);
    expect(sameTypedText('', 'Please compare item 123456')).toBe(false);
    expect(sameTypedText('   ', '')).toBe(false);
  });
});
