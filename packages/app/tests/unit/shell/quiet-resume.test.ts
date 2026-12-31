/**
 * TIME THE PAGE WAS AWAY IS NO SILENCE (`quiet.ts`): a page hidden, frozen or asleep has not been listening, so when it is in sight again it
 * assumes every computer answers and the grace of a silence in progress begins from then. A computer that is back inside the grace was never
 * seen to be gone; one that stays silent is said so only after the whole grace.
 */
import { describe, expect, test } from 'bun:test';
import { QuietBook } from '../../../src/shell/quiet.ts';

const MIN = 60_000;

describe('a page that was away', () => {
  test('does not count the time away: not long when it returns, long only after the grace from then', () => {
    let now = 1_000_000;
    const book = new QuietBook(() => now, 8_000);
    book.note('d1', false);
    now += 5 * MIN; // hidden for five minutes, the link dropped meanwhile
    expect(book.of('d1')?.long, 'without the rule the page would come back with the bar already there').toBe(true);
    book.resume();
    expect(book.of('d1')?.long).toBe(false);
    expect(book.graceLeft('d1')).toBe(8_000);
    now += 3_000;
    book.note('d1', true); // the connection is back within the grace
    expect(book.of('d1'), 'never seen to have gone').toBeUndefined();
    book.note('d1', false);
    now += 5 * MIN;
    book.resume();
    now += 7_999;
    expect(book.of('d1')?.long).toBe(false);
    now += 1;
    expect(book.of('d1')?.long, 'dead for good: the line after the grace').toBe(true);
  });

  test('keeps the silence\'s own beginning for the words ("since 5:41 PM")', () => {
    let now = 5_000;
    const book = new QuietBook(() => now, 8_000);
    book.note('d1', false);
    now += 10 * MIN;
    book.resume();
    expect(book.of('d1')?.since).toBe(5_000);
  });
});
