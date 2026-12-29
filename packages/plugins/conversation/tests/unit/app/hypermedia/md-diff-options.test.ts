/** D — the one set of options for Durian's diff viewer: closed for a stranger's text AND for a ferret's change, never without `components`; every view has its own names. */
import { describe, expect, it } from 'bun:test';
import { diffDocuments } from 'durian-markdown/diff';
import {
  diffOptions,
  MAX_DIFF_CHARACTERS,
  namesOf,
  overCharacters,
  viewOptions,
} from '../../../../app/hypermedia/md-diff-options.ts';

describe('the options of the rendered diff', () => {
  for (const trust of ['stranger', 'own'] as const) {
    it(`is closed for ${trust}: no parts, nothing fetched, our door, a still, our link`, async () => {
      const options = viewOptions({ trust, mode: 'split' }, 'n');
      expect(options.components).toEqual({});
      expect(options.partStatic).toBe('1');
      expect(options.modeToggle).toBe(false);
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
  }

  it('is the same set for both, apart from the mode', () => {
    // The same options by name and kind: a function is a new closure each call, so it is compared by being one.
    const shape = (options: object): string[] =>
      Object.entries(options).map(
        ([key, value]) => `${key}:${typeof value === 'function' ? 'function' : JSON.stringify(value)}`,
      );
    const { mode: m1, ...stranger } = viewOptions({ trust: 'stranger', mode: 'split' }, 'n');
    const { mode: m2, ...own } = viewOptions({ trust: 'own', mode: 'unified' }, 'n');
    expect(shape(stranger)).toEqual(shape(own));
    expect([m1, m2]).toEqual(['split', 'unified']);
  });

  it('compares with the untrusted limits and our door at the parse', () => {
    const options = diffOptions('n');
    expect(options.limits).toBe('untrusted');
    expect(options.parse?.urlPolicy?.('https://example.com/p.png', 'image')).toBeNull();
  });

  it('gives two views on one page no id in common', () => {
    const one = JSON.stringify(diffDocuments('# A\n\ntext\n', '# A\n\ntext two\n', diffOptions(namesOf(':r1:'))).docs);
    const two = JSON.stringify(diffDocuments('# A\n\ntext\n', '# A\n\ntext two\n', diffOptions(namesOf(':r2:'))).docs);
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
    expect(overCharacters('a'.repeat(MAX_DIFF_CHARACTERS - 10), 'b'.repeat(10))).toBeUndefined();
    expect(overCharacters('a'.repeat(MAX_DIFF_CHARACTERS - 10), 'b'.repeat(11))).toBe('more than 300,000 characters');
    expect(overCharacters(undefined, undefined)).toBeUndefined();
  });

  it('counts a file of one long line, which the line limits never see', () => {
    expect(overCharacters(`x ${'[a](https://example.com/a) '.repeat(12_000)}`, 'x')).toBeDefined();
  });
});
