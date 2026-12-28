/** D — the speed half of the rendered diff's hidden-part scan: a hostile text must not hold the page. */
import { describe, expect, it } from 'bun:test';
import { hiddenOf } from '../../../../app/hypermedia/md-diff-unseen.ts';

describe('hiddenOf, speed', () => {
  it('does not scan a million unclosed comments by a pattern that never ends', () => {
    const hostile = '<!--'.repeat(20_000);
    const started = performance.now();
    hiddenOf(hostile);
    expect(performance.now() - started).toBeLessThan(2000);
  });
});
