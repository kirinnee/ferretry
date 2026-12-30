import { describe, expect, it } from 'bun:test';
import { isMenuRow, withEmptyBox } from '../../src/claude-box.ts';

const RULE = '─'.repeat(40);
const FOOT = '  ⏵⏵ bypass permissions on (shift+tab to cycle)';
/** Claude's screen at rest with these lines in its message box. */
const box = (draft: readonly string[], upper = RULE): string[] => [
  '● Done.',
  '',
  upper,
  ...draft.map((line, at) => (at === 0 ? `❯\u00a0${line}` : line === '' ? '' : `  ${line}`)),
  RULE,
  FOOT,
];
const FIRST = 3;

describe('a numbered row after a prompt sign', () => {
  it('should be the person’s own words where Claude’s box is drawn round it', () => {
    for (const draft of [
      ['1. Elm, 2. Pear'],
      ['1) yes'],
      ['2026. was good'],
      ['1. Elm', '2. Pear'],
      ['1. Elm', '', 'and more'],
    ])
      expect([draft, isMenuRow(box(draft), FIRST)]).toEqual([draft, false]);
    expect(isMenuRow(box(['1. Elm'], ' [2 messages, oldest first] ─────'), FIRST)).toBe(false);
  });

  it('should be a menu’s row as soon as one part of that is missing', () => {
    const whole = box(['1. Yes', '2. No']);
    const but = (at: number, ...rows: string[]) => whole.toSpliced(at, 1, ...rows);
    const menus: Readonly<Record<string, readonly string[]>> = {
      'a blank row under the upper rule': but(2, RULE, ''),
      'a question above it': but(2, RULE, 'Which wood?'),
      'the upper rule out of the picture': whole.slice(FIRST),
      'no rule below, as under "Chat about this"': but(5, 'Enter to select · Esc to cancel'),
      'words in the first column between the rules': but(4, 'Keep it as it is'),
      'the sign further in': but(FIRST, '  ❯ 1. Yes'),
      'the sign of Codex': but(FIRST, '› 1. Yes'),
    };
    for (const [why, lines] of Object.entries(menus)) {
      const at = lines.findIndex(line => /[❯›].1\. /u.test(line));
      expect([why, isMenuRow(lines, at)]).toEqual([why, true]);
    }
  });

  it('should never be a menu’s without a number, or outside the frame', () => {
    expect(isMenuRow(['❯ Yes', '  No'], 0)).toBe(false);
    expect(isMenuRow(['❯ 1. Yes'], 4)).toBe(false);
  });
});

describe('the frame with nothing in the message box', () => {
  it('should keep every other row, and the number of rows', () => {
    const lines = box(['do you want to', '1. Yes', '', '2. No']);
    expect(withEmptyBox(lines)).toEqual(['● Done.', '', RULE, '❯', '', '', '', RULE, FOOT]);
  });

  it('should be the frame itself where no box is proved', () => {
    const question = ['Do you want to proceed?', '❯ 1. Yes', '  2. No', '', RULE];
    expect(withEmptyBox(question)).toEqual(question);
  });
});
