import { describe, expect, it } from 'bun:test';
import { boxStandsLast, isMenuRow, withEmptyBox } from '../../src/claude-box.ts';

const RULE = '─'.repeat(40);
const FOOT = '  ⏵⏵ bypass permissions on (shift+tab to cycle)';
/** Claude's screen at rest with these lines in its message box. */
const box = (draft: readonly string[], upper = RULE, lower = RULE): string[] => [
  '● Done.',
  '',
  upper,
  ...draft.map((line, at) => (at === 0 ? `❯\u00a0${line}` : line === '' ? '' : `  ${line}`)),
  lower,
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
  });

  it('should be the person’s own under a rule that carries the session’s name, on a wide screen and a narrow one', () => {
    for (const width of [80, 45]) {
      const lower = '─'.repeat(width);
      const fills = `${' [2 messages, oldest first] The garden gate and its colour before spring comes'.slice(0, width - 3)}… ─`;
      for (const upper of [`${'─'.repeat(width - 9)} [Gate] ─`, fills.padStart(width)]) {
        expect([upper.length, isMenuRow(box(['1. Elm', '2. Pear'], upper, lower), FIRST)]).toEqual([width, false]);
      }
      // Signs of double width: the row has fewer characters than the rule, and is as wide.
      expect(isMenuRow(box(['1. Elm'], ` ${'庭'.repeat(10)}… ${'─'.repeat(width - 23)}`, lower), FIRST)).toBe(false);
      // A row of words that only happens to end so is not as wide as the rule.
      expect(isMenuRow(box(['1. Yes', '2. No'], ' which wood shall it be ─', lower), FIRST)).toBe(true);
      // Nor is the line of dashes a question may end in.
      expect(isMenuRow(box(['1. Yes', '2. No'], '─'.repeat(12), lower), FIRST)).toBe(true);
    }
  });

  it('should be a menu’s row as soon as one part of that is missing', () => {
    const whole = box(['1. Yes', '2. No']);
    const but = (at: number, ...rows: string[]) => whole.toSpliced(at, 1, ...rows);
    const menus: Readonly<Record<string, readonly string[]>> = {
      'a blank row under the upper rule': but(2, RULE, ''),
      'a question above it': but(2, RULE, 'Which wood?'),
      'the upper rule out of the picture': whole.slice(FIRST),
      'no rule below, as under "Chat about this"': but(5, 'Enter to select · Esc to cancel'),
      'the lower rule out of the picture': whole.slice(0, FIRST + 2),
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

describe('the message box as the last thing on the screen', () => {
  const question = ['● Would you like to paint it?', '  1. Yes', '  2. No'];
  it('should stand last under any conversation, empty or written in, with its status rows below', () => {
    for (const draft of [[''], ['elm'], ['1. Elm', '2. Pear']])
      expect([draft, boxStandsLast([...question, ...box(draft)])]).toEqual([draft, true]);
    expect(boxStandsLast([...box(['']), '  12% until auto-compact · esc to interrupt'])).toBe(true);
  });

  it('should not where a question may stand under it, or where no box is proved', () => {
    const rows = ['❯ 1. Yes', '  2. No', ' Enter to confirm · Esc to cancel', ' Esc to cancel · Tab to amend', RULE];
    for (const row of rows) expect([row, boxStandsLast([...box(['elm']), row])]).toEqual([row, false]);
    expect(boxStandsLast(question)).toBe(false);
    expect(boxStandsLast([])).toBe(false);
  });
});

describe('the frame with nothing in the message box', () => {
  it('should keep every other row, and the number of rows', () => {
    const lines = box(['do you want to', '1. Yes', '', '2. No']);
    expect(withEmptyBox(lines)).toEqual(['● Done.', '', RULE, '❯', '', '', '', RULE, FOOT]);
  });

  it('should never empty the chosen row of a menu away, though an older message under a rule stands over it', () => {
    const lines = box(['paint the gate', 'Do you want to proceed?', '❯ 1. Yes', '  2. No']);
    expect(withEmptyBox(lines)).toEqual(lines);
    // What a person quotes is no menu's row.
    expect(withEmptyBox(box(['1. Elm', '> 2. Pear']))[FIRST]).toBe('❯');
  });

  it('should be the frame itself where no box is proved', () => {
    const question = ['Do you want to proceed?', '❯ 1. Yes', '  2. No', '', RULE];
    expect(withEmptyBox(question)).toEqual(question);
  });
});
