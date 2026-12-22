import { describe, expect, it } from 'bun:test';
import { applyStickyCtrl, controlCharacter } from '../../../../../../app/features/workspace/phone/terminal-keys.ts';

describe('controlCharacter', () => {
  it('maps the punctuation terminals give control forms', () => {
    expect(controlCharacter('@')).toBe('\x00');
    expect(controlCharacter('[')).toBe('\x1b');
    expect(controlCharacter('\\')).toBe('\x1c');
    expect(controlCharacter(']')).toBe('\x1d');
    expect(controlCharacter('^')).toBe('\x1e');
    expect(controlCharacter('_')).toBe('\x1f');
    expect(controlCharacter(' ')).toBe('\x00');
    expect(controlCharacter('?')).toBe('\x7f');
  });

  it('has no control form for digits, other punctuation or a longer chunk', () => {
    expect(controlCharacter('1')).toBeNull();
    expect(controlCharacter('!')).toBeNull();
    expect(controlCharacter('{')).toBeNull();
    expect(controlCharacter('ab')).toBeNull();
    expect(controlCharacter('')).toBeNull();
  });
});

describe('applyStickyCtrl', () => {
  it('sends a paste or a key without a control form as typed', () => {
    expect(applyStickyCtrl('hello', true)).toBe('hello');
    expect(applyStickyCtrl('1', true)).toBe('1');
  });
});
