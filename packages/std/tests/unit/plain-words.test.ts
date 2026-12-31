import { describe, expect, it } from 'bun:test';
import { plainWords } from '../../src/plain-words.ts';

describe('plainWords: one line of Markdown as its words', () => {
  const SHOWN: Readonly<Record<string, string>> = {
    '**Ship** the `relay` now': 'Ship the relay now',
    '# The plan': 'The plan',
    'Read [the plan](docs/plan.md), then _say_ yes': 'Read the plan, then say yes',
    '~~Old~~ New __strong__ *soft* words': 'Old New strong soft words',
    '**Fix `a*b*c`**': 'Fix a*b*c',
    '***Both***': 'Both',
  };
  for (const [written, shown] of Object.entries(SHOWN))
    it(`${written} is shown as ${shown}`, () => {
      expect(plainWords(written)).toBe(shown);
    });

  it('leaves alone what is no mark', () => {
    for (const text of [
      'A plain title',
      '2*3*4 is 24',
      'my_long_file_name.ts',
      '__init__.py is empty',
      'rm *.log and *.tmp',
      'Issue #12 [draft]',
      'a ** b',
      '``',
      '',
    ])
      expect(plainWords(text)).toBe(text);
  });

  it('gives a line that is only marks as it is written', () => {
    expect(plainWords('# ')).toBe('# ');
  });

  it('leaves a line of marks that never close as it is', () => {
    const text = `${'*a '.repeat(50)}${'[x]('.repeat(50)}\``;
    expect(plainWords(text)).toBe(text);
  });
});
