import { afterEach, describe, expect, jest, test } from 'bun:test';
import {
  EXTRAS_PAUSE_MAX_MS,
  EXTRAS_PAUSE_MS,
  FIRST_ASK_MS,
  PLACE_WAIT_MS,
  Places,
  READS_PAUSE_MS,
  REFUSAL_STANDS_MS,
} from '../../../src/session/places.ts';

/** The order of one page's sessions when the relay has too few places, on a clock the test turns. */

const live: Places[] = [];
function page(unasked: readonly string[] = []) {
  jest.useFakeTimers();
  let now = 1_000_000;
  const places = new Places(unasked, () => now);
  live.push(places);
  const log: string[] = [];
  return {
    places,
    log,
    /** The time goes on, and no timer has run yet. */
    turn: (ms: number) => {
      now += ms;
    },
    pass: (ms: number) => {
      for (let gone = 0; gone < ms; gone += 500) {
        now += 500;
        jest.advanceTimersByTime(500);
      }
    },
    extra: (name: string, ask = false) =>
      places.extra({
        run: () => log.push(`${name} dials`),
        give: () => log.push(`${name} gives`),
        ...(ask ? { deny: () => log.push(`${name} denied`) } : {}),
      }),
  };
}
afterEach(() => {
  for (const places of live.splice(0)) places.stop();
  jest.useRealTimers();
});

describe('the places of one page', () => {
  test('an extra is dialled at once when nothing essential is missing, and else after it', () => {
    const { places, log, extra } = page();
    extra('text');
    expect(log).toEqual(['text dials']);
    places.want('requests');
    places.want('rows');
    extra('later');
    extra('box', true);
    places.settled('requests');
    expect(log).toEqual(['text dials', 'box denied']);
    places.settled('rows');
    expect(log).toEqual(['text dials', 'box denied', 'later dials']);
  });

  test('the first extra of a page that just loaded waits for the rows nobody has asked for yet, 3 s at most', () => {
    const quick = page(['rows']);
    quick.extra('text');
    expect(quick.log).toEqual([]);
    quick.places.want('rows');
    quick.places.settled('rows');
    expect(quick.log).toEqual(['text dials']);
    quick.extra('box', true);
    expect(quick.log).toEqual(['text dials', 'box dials']);
    const never = page(['rows']);
    never.extra('text');
    never.pass(FIRST_ASK_MS - 1_000);
    expect(never.log).toEqual([]);
    never.pass(2_000);
    expect(never.log).toEqual(['text dials']);
  });

  test('an essential session nobody dials again holds the extras up for a while, never for good', () => {
    const { places, log, extra, pass } = page();
    places.want('news');
    extra('text');
    pass(PLACE_WAIT_MS - 1_000);
    expect(log).toEqual([]);
    pass(2_000);
    expect(log).toEqual(['text dials']);
  });

  test('an essential one without a place takes the place of the oldest extra, and one that ended has none to give', () => {
    const { places, log, extra } = page();
    const text = extra('text');
    extra('box');
    text.done();
    expect(places.refused('rows')).toBe(true);
    expect(log).toEqual(['text dials', 'box dials', 'box gives']);
    expect(places.refused('rows')).toBe(false);
  });

  test('a refused extra keeps every extra away for 30 s, then one asks at a time, then after 60 s', () => {
    const { log, extra, pass } = page();
    const first = extra('text');
    const second = extra('box');
    first.refused();
    second.refused();
    log.length = 0;
    const again = extra('text');
    extra('other');
    extra('box', true);
    pass(EXTRAS_PAUSE_MS - 1_000);
    expect(log).toEqual(['box denied']);
    pass(2_000);
    expect(log).toEqual(['box denied', 'text dials']);
    again.refused();
    extra('text');
    pass(EXTRAS_PAUSE_MAX_MS - 1_000);
    expect(log).toEqual(['box denied', 'text dials']);
    pass(2_000);
    expect(log).toEqual(['box denied', 'text dials', 'other dials']);
  });

  test('after a pause the one that waits goes first, and one that may not wait is told so, before the clock looks again', () => {
    const { log, extra, turn } = page();
    extra('text').refused();
    extra('text');
    turn(EXTRAS_PAUSE_MS);
    extra('box', true);
    expect(log).toEqual(['text dials', 'text dials', 'box denied']);
  });

  test('a machine that went away is not a page without a place, whichever session noticed it', () => {
    const { places, pass } = page();
    places.refused('rows');
    places.refused('news');
    expect(places.crowded).toBe(true);
    places.dropped('news');
    expect(places.crowded).toBe(false);
    pass(5_000);
    places.want('rows');
    expect(places.crowded).toBe(false);
  });

  test('a place found again ends the pause for all', () => {
    const { log, extra, pass } = page();
    extra('text').refused();
    const again = extra('text');
    extra('other');
    pass(EXTRAS_PAUSE_MS + 1_000);
    expect(log).toEqual(['text dials', 'text dials']);
    again.opened();
    expect(log).toEqual(['text dials', 'text dials', 'other dials']);
  });

  test('a page without a place for its rows says so at the first refusal, and stops saying it when they are there', () => {
    const { places, pass } = page();
    let told = 0;
    places.onCrowded(() => (told += 1));
    places.want('rows');
    expect(places.refused('rows')).toBe(false);
    expect(places.crowded).toBe(true);
    // Its owner keeps asking: the word stays.
    places.want('rows');
    pass(PLACE_WAIT_MS + 5_000);
    expect(places.crowded).toBe(true);
    places.refused('rows');
    expect(places.crowded).toBe(true);
    places.settled('rows');
    expect(places.crowded).toBe(false);
    expect(told).toBe(2);
    // One nobody asks for again does not stand for ever.
    places.refused('rows');
    pass(REFUSAL_STANDS_MS + 1_000);
    expect(places.crowded).toBe(false);
  });

  test('the news steps back while the rows have no place, and only then', () => {
    const { places, pass } = page();
    expect(places.stepsBack('news', 'rows')).toBe(false);
    places.refused('rows');
    expect(places.stepsBack('news', 'rows')).toBe(true);
    // It is without a place too: with the rows there, that is what the page lacks.
    places.settled('rows');
    expect(places.without('news')).toBe(true);
    expect(places.stepsBack('news', 'rows')).toBe(false);
    places.settled('news');
    expect(places.crowded).toBe(false);
    // It steps back for as long as the rows are asked for, and not much longer: nobody may want them any more.
    places.refused('rows');
    pass(PLACE_WAIT_MS - 1_000);
    places.want('rows');
    pass(PLACE_WAIT_MS - 1_000);
    expect(places.stepsBack('news', 'rows')).toBe(true);
    pass(2_000);
    expect(places.stepsBack('news', 'rows')).toBe(false);
  });

  test('who asks what is missing is told when that changes, not only when it begins and ends', () => {
    const { places } = page();
    const said: string[] = [];
    places.onCrowded(() => said.push(['rows', 'news'].filter(key => places.without(key)).join(' ')));
    places.refused('rows');
    places.refused('news');
    places.refused('rows');
    places.settled('rows');
    places.settled('news');
    expect(said).toEqual(['rows', 'rows news', 'news', '']);
  });

  test('a read is not asked again for 10 s after the requests found no place', () => {
    const { places, pass } = page();
    expect(places.justRefused('request')).toBe(false);
    places.refused('request');
    expect(places.justRefused('request')).toBe(true);
    expect(places.justRefused('rows')).toBe(false);
    pass(READS_PAUSE_MS);
    expect(places.justRefused('request')).toBe(false);
  });
});
