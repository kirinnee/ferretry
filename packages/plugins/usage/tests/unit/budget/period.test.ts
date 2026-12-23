import { describe, it } from 'bun:test';
import should from 'should';
import {
  type Pause,
  budgetLevel,
  budgetResetWords,
  budgetStopReason,
  budgetSpan,
  parseBudgetStopReason,
  pausePhrase,
  periodPause,
  worseBudgetLevel,
} from '../../../contract/budget.ts';

const iso = (ms: number): string => new Date(ms).toISOString();

describe('budgetSpan', () => {
  it('should run a UTC day from midnight to midnight', () => {
    const span = budgetSpan('daily', Date.parse('2026-10-30T15:20:00Z'), 'UTC');
    should(iso(span.startMs)).equal('2026-10-30T00:00:00.000Z');
    should(iso(span.endMs)).equal('2026-10-31T00:00:00.000Z');
  });

  it("should run a day from the owner's local midnight, not the host's", () => {
    // 05:00 UTC on Friday is 22:00 on Thursday in Los Angeles (UTC-7 in October).
    const span = budgetSpan('daily', Date.parse('2026-10-30T05:00:00Z'), 'America/Los_Angeles');
    should(iso(span.startMs)).equal('2026-10-29T07:00:00.000Z');
    should(iso(span.endMs)).equal('2026-10-30T07:00:00.000Z');
    const singapore = budgetSpan('daily', Date.parse('2026-10-30T17:00:00Z'), 'Asia/Singapore');
    should(iso(singapore.startMs)).equal('2026-10-30T16:00:00.000Z');
  });

  it('should start a week on Monday 00:00 local, Sunday included in the week before', () => {
    // Friday 2026-10-30.
    const friday = budgetSpan('weekly', Date.parse('2026-10-30T12:00:00Z'), 'UTC');
    should(iso(friday.startMs)).equal('2026-10-26T00:00:00.000Z');
    should(iso(friday.endMs)).equal('2026-11-02T00:00:00.000Z');
    // Sunday 2026-11-01 late evening, and Monday 00:00 exactly.
    should(iso(budgetSpan('weekly', Date.parse('2026-11-01T23:59:59Z'), 'UTC').startMs)).equal(
      '2026-10-26T00:00:00.000Z',
    );
    should(iso(budgetSpan('weekly', Date.parse('2026-11-02T00:00:00Z'), 'UTC').startMs)).equal(
      '2026-11-02T00:00:00.000Z',
    );
  });

  it('should give a day a clock change shortens or lengthens its real length', () => {
    // New York springs forward on 2026-03-08 (23 hours) and falls back on 2026-11-01 (25 hours).
    const spring = budgetSpan('daily', Date.parse('2026-03-08T18:00:00Z'), 'America/New_York');
    should(iso(spring.startMs)).equal('2026-03-08T05:00:00.000Z');
    should((spring.endMs - spring.startMs) / 3_600_000).equal(23);
    const fall = budgetSpan('daily', Date.parse('2026-11-01T18:00:00Z'), 'America/New_York');
    should(iso(fall.startMs)).equal('2026-11-01T04:00:00.000Z');
    should((fall.endMs - fall.startMs) / 3_600_000).equal(25);
    // The week that holds the fall-back Sunday is 7 days and an hour.
    const week = budgetSpan('weekly', Date.parse('2026-10-28T12:00:00Z'), 'America/New_York');
    should((week.endMs - week.startMs) / 3_600_000).equal(7 * 24 + 1);
  });

  it('should start a day at its first instant where midnight itself is skipped', () => {
    // Chile springs forward at 24:00 on Saturday 2026-09-05: Sunday has no 00:00, it starts at 01:00 (UTC-3).
    const span = budgetSpan('daily', Date.parse('2026-09-06T15:00:00Z'), 'America/Santiago');
    should(iso(span.startMs)).equal('2026-09-06T04:00:00.000Z');
  });
});

describe('budget levels and pauses', () => {
  const span = { startMs: Date.parse('2026-10-30T00:00:00Z'), endMs: Date.parse('2026-10-31T00:00:00Z') };

  it('should count reaching a limit exactly as being over it', () => {
    should(budgetLevel({ trigger: 40, hard: 60 }, 39.99)).equal('ok');
    should(budgetLevel({ trigger: 40, hard: 60 }, 40)).equal('over_trigger');
    should(budgetLevel({ trigger: 40, hard: 60 }, 60)).equal('over_hard');
    should(budgetLevel({ hard: 60 }, 59)).equal('ok');
    should(budgetLevel({ trigger: 40 }, 1_000)).equal('over_trigger');
    should(worseBudgetLevel('ok', 'over_trigger')).equal('over_trigger');
    should(worseBudgetLevel('over_hard', 'over_trigger')).equal('over_hard');
  });

  it('should pause with the limit reached and the reset, and carry no running amount', () => {
    should(periodPause('daily', { trigger: 40, hard: 60 }, 12, span, 'UTC')).be.undefined();
    const pause = periodPause('daily', { trigger: 40, hard: 60 }, 41.2, span, 'UTC') as Pause;
    should(pause).eql({
      period: 'daily',
      level: 'over_trigger',
      limitUsd: 40,
      resetsAtMs: span.endMs,
      timeZone: 'UTC',
    });
    should(pausePhrase(pause)).equal(
      'over its daily budget on this machine (its $40.00 trigger) until Sat 12:00 AM UTC',
    );
    const hard = periodPause('daily', { trigger: 40, hard: 60 }, 75, span, 'UTC') as Pause;
    should(pausePhrase(hard)).match(/its \$60\.00 hard limit/u);
  });

  it('should word the end in the zone it is told to, and in the budget zone when told none', () => {
    const pause = periodPause('daily', { hard: 60 }, 75, span, 'UTC') as Pause;
    should(pausePhrase(pause, 'America/Los_Angeles')).equal(
      'over its daily budget on this machine (its $60.00 hard limit) until Fri 5:00 PM PDT',
    );
    should(pausePhrase(pause, undefined)).equal(pausePhrase(pause));
  });
});

describe('budgetResetWords: the end, in one zone, with the zone named', () => {
  it('should say the weekday, the clock and the short zone name, never an ISO time', () => {
    const words = budgetResetWords(Date.parse('2026-12-24T00:00:00Z'), 'America/Los_Angeles');
    should(words).equal('Wed 4:00 PM PST');
    should(words).not.match(/\dT\d|Z$/u);
  });

  it('should name UTC, Los Angeles and Singapore each by their own clock', () => {
    const end = Date.parse('2026-12-24T00:00:00Z');
    should(budgetResetWords(end, 'UTC')).equal('Thu 12:00 AM UTC');
    should(budgetResetWords(end, 'America/Los_Angeles')).equal('Wed 4:00 PM PST');
    should(budgetResetWords(end, 'Asia/Singapore')).equal('Thu 8:00 AM GMT+8');
  });

  it('should name the date of a WEEKLY end, so a week that ends on a Monday does not read as today', () => {
    const end = Date.parse('2026-12-28T08:00:00Z');
    should(budgetResetWords(end, 'America/Los_Angeles', 'weekly')).equal('Mon, Dec 28, 12:00 AM PST');
    should(budgetResetWords(end, 'UTC', 'weekly')).equal('Mon, Dec 28, 8:00 AM UTC');
    should(budgetResetWords(end, 'Asia/Singapore', 'weekly')).equal('Mon, Dec 28, 4:00 PM GMT+8');
    // The date is in the WORDING zone: this instant is already Tuesday in Singapore's next day.
    should(budgetResetWords(Date.parse('2026-12-28T20:00:00Z'), 'Asia/Singapore', 'weekly')).equal(
      'Tue, Dec 29, 4:00 AM GMT+8',
    );
    // A daily end stays short, and says so when asked for it by name.
    should(budgetResetWords(end, 'America/Los_Angeles')).equal('Mon 12:00 AM PST');
    should(budgetResetWords(end, 'America/Los_Angeles', 'daily')).equal('Mon 12:00 AM PST');
  });

  it('should name the zone as it is AT that instant across a daylight-saving change', () => {
    // Los Angeles falls back on Sun 2026-11-01: a day that ends before it is PDT, the one that ends after is PST.
    should(budgetResetWords(Date.parse('2026-11-01T07:00:00Z'), 'America/Los_Angeles')).equal('Sun 12:00 AM PDT');
    should(budgetResetWords(Date.parse('2026-11-02T08:00:00Z'), 'America/Los_Angeles')).equal('Mon 12:00 AM PST');
    // And it springs forward on Sun 2026-03-08.
    should(budgetResetWords(Date.parse('2026-03-09T07:00:00Z'), 'America/Los_Angeles')).equal('Mon 12:00 AM PDT');
  });
});

describe('the stop reason a budget gives a ferret', () => {
  it('should be built and read back by one pair of functions, and carry no spent amount', () => {
    const reason = budgetStopReason('bud', 0.1, 'daily');
    should(reason).equal('login spend limit: "bud" is past its hard limit of $0.10 this day on this machine');
    should(parseBudgetStopReason(reason)).eql({ login: 'bud', hardUsd: 0.1, period: 'daily' });
    should(parseBudgetStopReason(budgetStopReason('work', 200, 'weekly'))).eql({
      login: 'work',
      hardUsd: 200,
      period: 'weekly',
    });
  });

  it('should read nothing from any other reason', () => {
    should(parseBudgetStopReason('no reason was given')).be.undefined();
    should(
      parseBudgetStopReason('login spend limit: "x" is past its hard limit of $1.00 this year on this machine'),
    ).be.undefined();
    should(parseBudgetStopReason('stopped for lunch')).be.undefined();
  });
});
