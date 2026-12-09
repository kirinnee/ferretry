import { describe, test } from 'bun:test';
import should from 'should';
import { latestSlotAtOrBefore, nextSlot, parseCron, slotKey } from '../../../daemon/runner/cron.ts';

const at = (iso: string): number => Date.parse(iso);
const spec = (text: string) => {
  const parsed = parseCron(text);
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.value;
};
const iso = (ms: number | undefined): string | undefined => (ms === undefined ? undefined : new Date(ms).toISOString());
const LA = 'America/Los_Angeles';
const BERLIN = 'Europe/Berlin';

describe('parseCron', () => {
  test('reads lists, ranges, steps, names and the question mark', () => {
    const parsed = spec('*/15 9-10,12 ? JAN,mar mon-fri');
    should([...parsed.minutes]).eql([0, 15, 30, 45]);
    should([...parsed.hours]).eql([9, 10, 12]);
    should([...parsed.months]).eql([1, 3]);
    should([...parsed.dow]).eql([1, 2, 3, 4, 5]);
    should(parsed.domStar).equal(true);
    should(parsed.dowStar).equal(false);
  });

  test('7 is Sunday and a step on a range works', () => {
    should([...spec('0 0 * * 7').dow]).eql([0]);
    should([...spec('0-20/10 0 * * *').minutes]).eql([0, 10, 20]);
    should([...spec('5/20 0 * * *').minutes]).eql([5, 25, 45]);
  });

  test('refuses what is not five fields or out of range', () => {
    for (const bad of [
      '',
      '* * * *',
      '* * * * * *',
      '60 * * * *',
      '* 24 * * *',
      '* * 0 * *',
      '* * * 13 *',
      '* * * * 8',
      'a * * * *',
      '5-1 * * * *',
      '*/0 * * * *',
      '*/x * * * *',
      '1-2-3 * * * *',
      ',1 * * * *',
    ])
      should(parseCron(bad).ok).equal(false);
  });
});

describe('nextSlot', () => {
  test('is strictly after the given instant', () => {
    const daily = spec('0 9 * * *');
    should(iso(nextSlot(daily, LA, at('2026-12-09T17:00:00Z')))).equal('2026-12-10T17:00:00.000Z');
    should(iso(nextSlot(daily, LA, at('2026-12-09T16:59:59Z')))).equal('2026-12-09T17:00:00.000Z');
  });

  test('weekdays only: Friday evening goes to Monday', () => {
    const weekdays = spec('0 9 * * 1-5');
    should(iso(nextSlot(weekdays, LA, at('2026-12-11T20:00:00Z')))).equal('2026-12-14T17:00:00.000Z');
  });

  test('dom and dow both restricted match either (cron semantics)', () => {
    const either = spec('0 0 13 * 5');
    should(iso(nextSlot(either, 'UTC', at('2026-12-01T00:00:00Z')))).equal('2026-12-04T00:00:00.000Z');
    should(iso(nextSlot(either, 'UTC', at('2026-12-12T00:00:00Z')))).equal('2026-12-13T00:00:00.000Z');
  });

  test('a rare date is found years ahead and an impossible one is undefined', () => {
    should(iso(nextSlot(spec('0 0 29 2 *'), 'UTC', at('2026-01-01T00:00:00Z')))).equal('2028-02-29T00:00:00.000Z');
    should(nextSlot(spec('0 0 31 2 *'), 'UTC', at('2026-01-01T00:00:00Z'))).equal(undefined);
  });

  test('spring forward: the slot that does not exist runs ONCE, at the first valid instant (Berlin and Los Angeles)', () => {
    const slot = spec('30 2 * * *');
    should(iso(nextSlot(slot, BERLIN, at('2026-03-28T01:30:00Z')))).equal('2026-03-29T01:00:00.000Z');
    should(iso(nextSlot(slot, BERLIN, at('2026-03-29T01:00:00Z')))).equal('2026-03-30T00:30:00.000Z');
    should(iso(nextSlot(slot, LA, at('2026-03-07T10:30:00Z')))).equal('2026-03-08T10:00:00.000Z');
    should(iso(nextSlot(slot, LA, at('2026-03-08T10:00:00Z')))).equal('2026-03-09T09:30:00.000Z');
  });

  test('fall back: the slot that happens twice runs ONCE, the first time', () => {
    const slot = spec('30 2 * * *');
    should(iso(nextSlot(slot, BERLIN, at('2026-10-24T01:30:00Z')))).equal('2026-10-25T00:30:00.000Z');
    should(iso(nextSlot(slot, BERLIN, at('2026-10-25T00:30:00Z')))).equal('2026-10-26T01:30:00.000Z');
    const la = spec('30 1 * * *');
    should(iso(nextSlot(la, LA, at('2026-10-31T08:30:00Z')))).equal('2026-11-01T08:30:00.000Z');
    should(iso(nextSlot(la, LA, at('2026-11-01T08:30:00Z')))).equal('2026-11-02T09:30:00.000Z');
  });

  test('two slots that collapse into the gap are one instant', () => {
    const both = spec('0,30 2 * * *');
    const first = nextSlot(both, BERLIN, at('2026-03-29T00:00:00Z'));
    should(iso(first)).equal('2026-03-29T01:00:00.000Z');
    should(iso(nextSlot(both, BERLIN, first ?? 0))).equal('2026-03-30T00:00:00.000Z');
  });
});

describe('slotKey', () => {
  test('is the local time and its offset', () => {
    should(slotKey(at('2026-12-09T17:00:00Z'), LA)).equal('2026-12-09T09:00-08:00');
    should(slotKey(at('2026-07-09T16:00:00Z'), LA)).equal('2026-07-09T09:00-07:00');
    should(slotKey(at('2026-12-09T17:00:00Z'), 'UTC')).equal('2026-12-09T17:00+00:00');
    should(slotKey(at('2026-12-09T14:30:00Z'), 'Asia/Kolkata')).equal('2026-12-09T20:00+05:30');
  });
});

describe('latestSlotAtOrBefore', () => {
  test('down across three slots: only the latest missed one', () => {
    const daily = spec('0 9 * * *');
    const last = at('2026-12-06T17:00:00Z');
    should(iso(latestSlotAtOrBefore(daily, LA, last, at('2026-12-09T20:00:00Z')))).equal('2026-12-09T17:00:00.000Z');
  });

  test('nothing missed is undefined', () => {
    const daily = spec('0 9 * * *');
    should(latestSlotAtOrBefore(daily, LA, at('2026-12-09T17:00:00Z'), at('2026-12-09T20:00:00Z'))).equal(undefined);
  });

  test('a dense cron down for weeks still answers (bounded scan)', () => {
    const everyMinute = spec('* * * * *');
    const answer = latestSlotAtOrBefore(everyMinute, 'UTC', at('2026-11-01T00:00:00Z'), at('2026-12-09T00:00:30Z'));
    should(iso(answer)).equal('2026-12-09T00:00:00.000Z');
  });
});
