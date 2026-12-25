import { describe, expect, test } from 'bun:test';
import { APPROVAL_WORDS_MAX, APPROVAL_WORDS_TOO_LONG, approvalWords } from '../../src/approval-words.ts';

describe('the words a passkey window shows for one change', () => {
  test('lines are joined with a line break, in order', () => {
    expect(approvalWords(['Move runtime a from login x to login y', 'Running sessions keep the old setup.'])).toBe(
      'Move runtime a from login x to login y\nRunning sessions keep the old setup.',
    );
  });

  test('a line break, tab or control character inside a name stays inside its own line', () => {
    expect(approvalWords(['Name runtime a "Fake\nSecond line\tx\u0000y"'])).toBe('Name runtime a "Fake Second line x y"');
  });

  test('bidi and zero-width characters are taken out, so the order shown is the order written', () => {
    expect(approvalWords(['send the key to \u202eevil.test\u202c then \u200bhost\ufeff\u2066x\u2069'])).toBe(
      'send the key to evil.test then hostx',
    );
  });

  test('a line is NEVER cut: a 242-character host is shown whole or not at all', () => {
    const host = `api.known.example.test.${'a'.repeat(200)}.evil.test`;
    const line = `login "work" would send its key to ${host}`;
    expect(approvalWords([line], { max: 300 })).toBe(line);
    const words = approvalWords([line]) ?? '';
    expect(words).toBe(APPROVAL_WORDS_TOO_LONG);
    expect(words).not.toContain('api.known');
  });

  test('what is left out is said: the last line counts them, and the whole stays within 256', () => {
    const lines = Array.from({ length: 7 }, (_, index) => `line ${String(index)} ${'x'.repeat(70)}`);
    const words = approvalWords(lines) ?? '';
    expect(words.length).toBeLessThanOrEqual(APPROVAL_WORDS_MAX);
    const shown = words.split('\n');
    expect(shown.at(-1)).toBe(`and ${String(7 - (shown.length - 1))} more, listed on the page`);
    expect(shown.slice(0, -1)).toEqual(lines.slice(0, shown.length - 1));
  });

  test('exactly 256 characters is shown whole; one over leaves a line out and says so', () => {
    const first = 'a'.repeat(100);
    const second = 'b'.repeat(155);
    expect(`${first}\n${second}`.length).toBe(256);
    expect(approvalWords([first, second])).toBe(`${first}\n${second}`);
    const over = approvalWords([first, `${second}b`]) ?? '';
    expect(over).toBe(`${first}\nand 1 more, listed on the page`);
  });

  test('a prefix and a separator count toward the maximum', () => {
    expect(approvalWords(['one', 'two'], { prefix: 'put it: ', separator: ' ' })).toBe('put it: one two');
    expect((approvalWords(['x'.repeat(300)], { prefix: 'put it: ' }) ?? '').startsWith('put it: ')).toBe(true);
  });

  test('nothing to say gives nothing', () => {
    expect(approvalWords([undefined, ' \n '])).toBeUndefined();
  });
});
