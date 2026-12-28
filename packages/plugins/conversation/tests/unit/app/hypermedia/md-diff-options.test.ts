/** D — the one set of options for Durian's diff viewer: closed for a stranger's text AND for a ferret's change, never without `components`. */
import { describe, expect, it } from 'bun:test';
import { diffOptions, viewOptions } from '../../../../app/hypermedia/md-diff-options.ts';

describe('the options of the rendered diff', () => {
  for (const trust of ['stranger', 'own'] as const) {
    it(`is closed for ${trust}: no parts, nothing fetched, our door, a still, our link`, async () => {
      const options = viewOptions({ trust, mode: 'split' });
      expect(options.components).toEqual({});
      expect(options.partStatic).toBe('1');
      expect(options.urlPolicy?.('https://example.com/p.png', 'image')).toBeNull();
      expect(options.urlPolicy?.('javascript:alert(1)', 'link')).toBeNull();
      expect(options.urlPolicy?.('https://example.com/', 'link')).toBe('https://example.com/');
      expect(options.slots?.Link).toBeDefined();
      const answer = await options.loadMedia?.({ url: 'https://example.com/v.mp4', kind: 'video' } as never);
      expect(answer).toHaveProperty('refused');
    });
  }

  it('is the same set for both, apart from the id prefix and the mode', () => {
    const { idPrefix: a, mode: m1, ...stranger } = viewOptions({ trust: 'stranger', mode: 'split' });
    const { idPrefix: b, mode: m2, ...own } = viewOptions({ trust: 'own', mode: 'unified' });
    expect(Object.keys(stranger).sort()).toEqual(Object.keys(own).sort());
    expect(a).not.toBe(b);
    expect([m1, m2]).toEqual(['split', 'unified']);
  });

  it('compares with the untrusted limits and our door at the parse', () => {
    const options = diffOptions();
    expect(options.limits).toBe('untrusted');
    expect(options.parse?.urlPolicy?.('https://example.com/p.png', 'image')).toBeNull();
  });
});
