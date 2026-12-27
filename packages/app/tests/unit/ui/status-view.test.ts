import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { refreshWords } from '../../../src/ui/status-view.tsx';

/** The text links of the Status page ("Sign in", "Add key", "Open Status") are a finger tall on a phone. */
describe('status-view.css', () => {
  it('gives a link of the page 44 px of touch height on a phone', () => {
    const css = readFileSync(new URL('../../../src/ui/status-view.css', import.meta.url), 'utf8');
    const phone = css.match(/@media \(max-width: 767px\), \(pointer: coarse\) \{([\s\S]*?)\n\}/u)?.[1] ?? '';
    expect(phone).toContain('.fy-status__link');
    expect(phone).toContain('min-height: 44px');
  });
});

describe('refreshWords: the one sentence of the next refresh', () => {
  const next = { when: 'Thu 3:00 PM', points: 19, logins: 1, after: 85 };
  it('says the time and the number after it', () => {
    expect(refreshWords({ percent: 66, next })).toBe('Next refresh: Thu 3:00 PM, then 66% becomes 85%');
  });
  it('says "not known yet" below 100% with no next step, "All full" at 100%, and the back line alone where it stands', () => {
    expect(refreshWords({ percent: 60 })).toBe('Next refresh: not known yet');
    expect(refreshWords({ percent: 100 })).toBe('All full, nothing to refresh.');
    expect(refreshWords({ percent: 71, back: { logins: 1, points: 15 } })).toBeUndefined();
    expect(refreshWords({})).toBeUndefined();
  });
});
