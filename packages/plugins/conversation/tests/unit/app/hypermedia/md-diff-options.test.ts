/** D — what Durian's diff viewer is asked for: nothing about its look, and what keeps a stranger's text safe; every view has its own names. */
import { describe, expect, it } from 'bun:test';
import { UNTRUSTED_LIMITS } from 'durian-markdown';
import { diffDocuments } from 'durian-markdown/diff';
import {
  diffOptions,
  isLongDiff,
  LONG_DIFF_CHARACTERS,
  MAX_DIFF_CHARACTERS,
  MAX_DIFF_LINE,
  namesOf,
  overCharacters,
  viewOptions,
} from '../../../../app/hypermedia/md-diff-options.ts';

describe('the options of the rendered diff', () => {
  it('fetches nothing and lets no address through but a link, which is ours', async () => {
    const options = viewOptions({ mode: undefined, theme: 'light' }, 'n');
    expect(options.urlPolicy?.('https://example.com/p.png', 'image')).toBeNull();
    expect(options.urlPolicy?.('javascript:alert(1)', 'link')).toBeNull();
    expect(options.urlPolicy?.('https://example.com/', 'link')).toBe('https://example.com/');
    expect(options.slots?.Link).toBeDefined();
    const answer = await options.loadMedia?.({
      url: 'https://example.com/v.mp4',
      kind: 'video',
      part: 'video',
      maxBytes: 1,
    });
    expect(answer).toHaveProperty('refused');
  });

  it('takes no part, no control and no view of the package away, and runs no author code', () => {
    const asked = Object.keys(viewOptions({ mode: 'unified', theme: 'dark' }, 'n')).sort();
    expect(asked).toEqual(['history', 'idPrefix', 'loadMedia', 'mode', 'slots', 'theme', 'urlPolicy']);
  });

  it('leaves the layout to the package until somebody chose one', () => {
    expect(viewOptions({ mode: undefined, theme: 'light' }, 'n')).not.toHaveProperty('mode');
    expect(viewOptions({ mode: 'unified', theme: 'light' }, 'n').mode).toBe('unified');
  });

  it('compares with the untrusted limits and our door at the parse', () => {
    const options = diffOptions('n', UNTRUSTED_LIMITS);
    expect(options.limits).toBe('untrusted');
    expect(options.parse?.urlPolicy?.('https://example.com/p.png', 'image')).toBeNull();
    // The parse of each side keeps the caps for untrusted text; only the length is the daemon's.
    expect(options.parse?.limits).toEqual({ ...UNTRUSTED_LIMITS, maxInputBytes: 1_048_576 });
    expect(UNTRUSTED_LIMITS.maxInputBytes).toBeLessThan(1_048_576);
  });

  it('gives two views on one page no id in common', () => {
    const one = JSON.stringify(
      diffDocuments('# A\n\ntext\n', '# A\n\ntext two\n', diffOptions(namesOf(':r1:'), UNTRUSTED_LIMITS)).docs,
    );
    const two = JSON.stringify(
      diffDocuments('# A\n\ntext\n', '# A\n\ntext two\n', diffOptions(namesOf(':r2:'), UNTRUSTED_LIMITS)).docs,
    );
    expect(one).toContain('dh-r1-o-');
    expect(one).not.toContain('dh-r2-');
    expect(two).toContain('dh-r2-n-');
    expect(two).not.toContain('dh-r1-');
  });

  it('makes a useId safe for an id', () => {
    expect(namesOf(':r1a:')).toBe('r1a');
    expect(namesOf('«x»')).toBe('x');
  });
});

describe('the characters the diff viewer may be handed', () => {
  it('says nothing for two sides together at the limit, and says why one character over', () => {
    const text = (length: number): string => 'a bed of beans\n'.repeat(Math.ceil(length / 15)).slice(0, length);
    expect(overCharacters(text(MAX_DIFF_CHARACTERS - 10), 'b'.repeat(10))).toBeUndefined();
    expect(overCharacters(text(MAX_DIFF_CHARACTERS - 10), 'b'.repeat(11))).toBe('more than 800,000 characters');
    expect(overCharacters(undefined, undefined)).toBeUndefined();
  });

  it('says so for one long line, which the line limits of the package never see, wherever it stands', () => {
    const rest = 'a bed\n'.repeat(40_000);
    const reason = 'a line of more than 100,000 characters';
    expect(overCharacters(`x ${'[a](https://example.com/a) '.repeat(12_000)}`, 'x')).toBe(reason);
    const line = 'x'.repeat(MAX_DIFF_LINE);
    for (const [before, after] of [
      ['', rest],
      [rest, ''],
    ] as const) {
      expect(overCharacters(rest, `${before}${line}\n${after}`)).toBeUndefined();
      expect(overCharacters(`${before}${line}x\n${after}`, rest)).toBe(reason);
      expect(overCharacters(rest, `${before}${line}x${after === '' ? '' : `\n${after}`}`)).toBe(reason);
    }
  });

  it('compares a file of today’s length as before, its long line too, and calls one over it long', () => {
    const half = 'x'.repeat(LONG_DIFF_CHARACTERS / 2);
    expect([overCharacters(half, half), isLongDiff(half, half)]).toEqual([undefined, false]);
    expect(isLongDiff(half, `${half}x`)).toBe(true);
  });
});
