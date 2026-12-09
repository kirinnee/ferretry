import { describe, test } from 'bun:test';
import should from 'should';
import {
  BREAKER_BASE_HOLD_MS,
  BREAKER_MAX_HOLD_MS,
  BREAKER_WINDOW_MS,
  breakerVerdict,
} from '../../../daemon/runner/breaker.ts';

const NOW = Date.parse('2026-12-09T17:00:00Z');
const boots = (count: number, spacing = 30_000) =>
  Array.from({ length: count }, (_, index) => NOW - (count - 1 - index) * spacing);

describe('the crash-loop breaker (§14 rule 7)', () => {
  test('four boots in ten minutes hold nothing; five hold and raise one ask', () => {
    should(breakerVerdict(boots(4), NOW)).eql({ holding: false });
    const five = breakerVerdict(boots(5), NOW);
    should(five.holding).equal(true);
    if (five.holding) {
      should(five.until).equal(NOW + BREAKER_BASE_HOLD_MS);
      should(five.raiseKey).equal(`runner:crash-loop:${String(NOW - 4 * 30_000)}`);
      should(five.text).containEql('restarted 5 times in 10 minutes');
    }
  });

  test('each boot past the fifth doubles the hold, up to the cap', () => {
    const six = breakerVerdict(boots(6), NOW);
    const seven = breakerVerdict(boots(7), NOW);
    const many = breakerVerdict(boots(12), NOW);
    should(six.holding && six.until).equal(NOW + 2 * BREAKER_BASE_HOLD_MS);
    should(seven.holding && seven.until).equal(NOW + 4 * BREAKER_BASE_HOLD_MS);
    should(many.holding && many.until).equal(NOW + BREAKER_MAX_HOLD_MS);
  });

  test('boots older than the window do not count, and no boots is nothing', () => {
    const old = Array.from({ length: 5 }, (_, index) => NOW - BREAKER_WINDOW_MS - index);
    should(breakerVerdict(old, NOW)).eql({ holding: false });
    should(breakerVerdict([], NOW)).eql({ holding: false });
  });

  test('one streak keeps one raise key however many boots follow', () => {
    const six = breakerVerdict(boots(6, 10_000), NOW);
    const five = breakerVerdict(
      boots(5, 10_000).map(at => at - 10_000),
      NOW - 10_000,
    );
    should(six.holding && six.raiseKey).equal(five.holding && five.raiseKey);
  });
});
