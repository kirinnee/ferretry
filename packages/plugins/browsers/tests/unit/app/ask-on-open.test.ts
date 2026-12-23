import { describe, expect, test } from 'bun:test';
import { askOnOpen } from '../../../app/lib/ask-on-open.ts';

/** The window the daemon's back-to-back `opened` and `asked` fit in. */
const ASK_AFTER_OPEN_MS = 10_000;

describe('a ferret that asks on the page it just opened', () => {
  test('the page is asked on open for a moment after it opened, for that ferret and that page only', () => {
    let clock = 1_000;
    const asks = askOnOpen(() => clock);
    asks.opened('zoe', 'p1');
    expect(asks.askedOnOpen('zoe', 'p1')).toBe(true);
    expect(asks.askedOnOpen('zoe', 'p2')).toBe(false);
    expect(asks.askedOnOpen('kai', 'p1')).toBe(false);
    clock += ASK_AFTER_OPEN_MS;
    expect(asks.askedOnOpen('zoe', 'p1')).toBe(true);
  });

  test('a question on a page opened long ago is not asked on open', () => {
    let clock = 1_000;
    const asks = askOnOpen(() => clock);
    asks.opened('zoe', 'p1');
    clock += ASK_AFTER_OPEN_MS + 1;
    expect(asks.askedOnOpen('zoe', 'p1')).toBe(false);
  });

  test('a page nobody saw open is not asked on open', () => {
    expect(askOnOpen().askedOnOpen('zoe', 'never')).toBe(false);
  });
});
