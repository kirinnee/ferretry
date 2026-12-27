import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';

/** The text links of the Status page ("Sign in", "Add key", "Open Status") are a finger tall on a phone. */
describe('status-view.css', () => {
  it('gives a link of the page 44 px of touch height on a phone', () => {
    const css = readFileSync(new URL('../../../src/ui/status-view.css', import.meta.url), 'utf8');
    const phone = css.match(/@media \(max-width: 767px\), \(pointer: coarse\) \{([\s\S]*?)\n\}/u)?.[1] ?? '';
    expect(phone).toContain('.fy-status__link');
    expect(phone).toContain('min-height: 44px');
  });
});
