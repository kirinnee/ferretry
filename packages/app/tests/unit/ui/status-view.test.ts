import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { readAgoWords } from '../../../src/ui/status-view.tsx';

const css = readFileSync(new URL('../../../src/ui/status-view.css', import.meta.url), 'utf8');

/** The text links of the Status page ("Sign in", "Open Status") are a finger tall on a phone. */
describe('status-view.css', () => {
  it('gives a link of the page 44 px of touch height on a phone', () => {
    const phone = css.match(/@media \(max-width: 767px\), \(pointer: coarse\) \{([\s\S]*?)\n\}/u)?.[1] ?? '';
    expect(phone).toContain('.fy-status__link');
    expect(phone).toContain('min-height: 44px');
  });
  it('puts the makers in two columns only where the file’s own container is wide, one under the other otherwise', () => {
    expect(css).toMatch(/\.fy-status__makers \{[^}]*grid-template-columns: minmax\(0, 1fr\);/u);
    const wide = css.match(/@container fy-status \(min-width: 720px\) \{([\s\S]*?)\n\}\n/u)?.[1] ?? '';
    expect(wide).toContain('repeat(2, minmax(0, 1fr))');
    expect(css).not.toMatch(/@media \(min-width/u);
  });
  it('lets a block be as high as its own words, never stretched to the neighbour', () => {
    expect(css).toMatch(/\.fy-status__makers \{[^}]*align-items: start;/u);
  });
});

describe('readAgoWords', () => {
  it('says how long ago in the unit a person reads', () => {
    const now = 10 * 24 * 3_600_000;
    expect(readAgoWords(now, now)).toBe('Read just now');
    expect(readAgoWords(now - 2 * 60_000, now)).toBe('Read 2 min ago');
    expect(readAgoWords(now - 3 * 3_600_000, now)).toBe('Read 3 h ago');
    expect(readAgoWords(now - 24 * 3_600_000, now)).toBe('Read 1 day ago');
    expect(readAgoWords(now - 48 * 3_600_000, now)).toBe('Read 2 days ago');
  });
});
