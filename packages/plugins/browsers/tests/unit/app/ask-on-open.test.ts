import { describe, expect, test } from 'bun:test';
import { askOnOpen } from '../../../app/lib/ask-on-open.ts';

/** The window the daemon's back-to-back `opened` and `asked` fit in. */
const WINDOW_MS = 10_000;

describe('a ferret that asks on the page it just opened', () => {
  test('opened then asked, for that ferret and that page only', () => {
    let clock = 1_000;
    const asks = askOnOpen(() => clock);
    expect(asks.opened('zoe', 'p1'), 'nothing asked yet').toBe(false);
    expect(asks.asked('zoe', 'p2')).toBe(false);
    expect(asks.asked('kai', 'p1')).toBe(false);
    clock += WINDOW_MS;
    expect(asks.asked('zoe', 'p1')).toBe(true);
  });

  test('asked then opened (the other order of arrival) is the same thing', () => {
    let clock = 1_000;
    const asks = askOnOpen(() => clock);
    expect(asks.asked('zoe', 'p1')).toBe(false);
    clock += 50;
    expect(asks.opened('zoe', 'p1')).toBe(true);
  });

  test('a question on a page opened long ago is not asked on open, in either order', () => {
    let clock = 1_000;
    const asks = askOnOpen(() => clock);
    asks.opened('zoe', 'p1');
    clock += WINDOW_MS + 1;
    expect(asks.asked('zoe', 'p1')).toBe(false);
    asks.asked('kai', 'p2');
    clock += WINDOW_MS + 1;
    expect(asks.opened('kai', 'p2')).toBe(false);
  });
});
