import { describe, expect, it } from 'bun:test';
import { titleCutAtWord } from '../../../app/features/agenda/ask-head.tsx';

describe('titleCutAtWord', () => {
  it('leaves a short title whole', () => {
    expect(titleCutAtWord('Pick a colour for the invented door')).toBe('Pick a colour for the invented door');
  });
  it('cuts a long one at a space, never inside a word', () => {
    const long = Array.from({ length: 60 }, (_, at) => `word${String(at)}`).join(' ');
    const cut = titleCutAtWord(long);
    expect(cut.endsWith('…')).toBe(true);
    expect(long.startsWith(cut.slice(0, -1))).toBe(true);
    expect(long.charAt(cut.length - 1)).toBe(' ');
  });
});
