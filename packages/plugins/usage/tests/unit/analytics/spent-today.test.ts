/**
 * What the Board's scheduler asks Usage once: today's cost in some folders (`contract/spend.ts`). The folder match is by whole
 * path segment, in code, so every hostile name below is only a name.
 */
import { describe, it } from 'bun:test';
import should from 'should';
import {
  type AnalyticsRawSession,
  noListPriceGap,
  SPENT_TODAY_MAX_FOLDERS,
  SPENT_TODAY_MAX_NAMED,
  type SpentToday,
  SpentTodaySchema,
  type SpentTodayRequest,
} from '../../../contract/index.ts';
import { isUnderFolder, segmentsOf, spentToday } from '../../../daemon/lib/analytics/spent-today.ts';
import { storedSession } from '../../support/analytics-fixtures.ts';

const ZONE = 'America/Los_Angeles';
/** 2026-12-16 10:00 in Los Angeles. */
const NOW = '2026-12-16T18:00:00.000Z';

const session = (
  id: string,
  cwd: string | null,
  micros: number | null,
  createdAt: string | null = NOW,
): AnalyticsRawSession => ({
  ...storedSession().raw,
  id,
  cwd,
  day: '2026-12-16',
  createdAt,
  equivalentApiCostUsdMicros: micros,
});

const ask = (rows: readonly AnalyticsRawSession[], request: Partial<SpentTodayRequest> = {}): SpentToday =>
  spentToday(rows, { tz: ZONE, ...request }, NOW);

describe('the segments of a path', () => {
  it('should split an absolute path and refuse a relative one', () => {
    should(segmentsOf('/a/b/')).eql(['a', 'b']);
    should(segmentsOf('/')).eql([]);
    should(segmentsOf('a/b')).equal(null);
  });

  it('should hold a folder and what lies below it, and nothing that only shares a prefix', () => {
    should(isUnderFolder('/work/p', '/work/p')).equal(true);
    should(isUnderFolder('/work/p/', '/work/p')).equal(true);
    should(isUnderFolder('/work/p/.worktrees/w1', '/work/p/')).equal(true);
    should(isUnderFolder('/work/project2', '/work/p')).equal(false);
    should(isUnderFolder('/work', '/work/p')).equal(false);
    should(isUnderFolder('/anything', '/')).equal(true);
    should(isUnderFolder('relative/p', '/work/p')).equal(false);
    should(isUnderFolder('/work/p', 'work/p')).equal(false);
  });
});

describe('what was spent today in some folders', () => {
  it('should add the folder and 101 worktrees exactly, and leave out a sibling that shares the prefix', () => {
    const rows = [
      ...Array.from({ length: 101 }, (_, n) => session(`w${n}`, `/work/p/.worktrees/w${n}`, 10_000)),
      session('self', '/work/p', 20_000),
      session('sibling', '/work/project2', 9_000_000),
      session('dash', '/work/p-x/sub', 7_000_000),
    ];
    should(ask(rows, { folders: ['/work/p'] })).eql({ micros: 1_030_000, unpriced: 0 });
    should(ask(rows)).eql({ micros: 1_030_000 + 9_000_000 + 7_000_000, unpriced: 0 });
  });

  it('should count a folder whose own name holds * as itself, and not the sibling a glob would reach', () => {
    const rows = [
      session('real', '/work/q*/sub', 30_000),
      ...Array.from({ length: 100 }, (_, n) => session(`a${n}`, `/work/qa/w${n}`, 1_000)),
      session('other', '/work/qb', 5_000),
    ];
    should(ask(rows, { folders: ['/work/q*'] })).eql({ micros: 30_000, unpriced: 0 });
  });

  it('should count a folder whose name holds ? or a line break as itself', () => {
    const rows = [
      session('q', '/work/p?/x', 3_000),
      session('plain', '/work/pa/x', 100_000),
      session('nl', '/work/p/line\nbreak', 30_000),
      session('top', '/work/p', 1_000),
    ];
    should(ask(rows, { folders: ['/work/p?'] })).eql({ micros: 3_000, unpriced: 0 });
    should(ask(rows, { folders: ['/work/p'] })).eql({ micros: 31_000, unpriced: 0 });
  });

  it('should not let activity in a sibling folder change a project figure', () => {
    const rows = [
      session('mine', '/work/p/a', 40_000),
      ...Array.from({ length: 500 }, (_, n) => session(`s${n}`, `/work/s/w${n}`, 7)),
    ];
    should(ask(rows, { folders: ['/work/p'] })).eql({ micros: 40_000, unpriced: 0 });
  });

  it('should count a session once when several named folders hold it', () => {
    const rows = [session('a', '/work/p/a', 40_000), session('b', '/work/r', 2_000)];
    should(ask(rows, { folders: ['/work/p', '/work/p/a', '/work/r'] })).eql({ micros: 42_000, unpriced: 0 });
  });

  it('should read today in the zone asked for, not in UTC', () => {
    const late = session('late', '/w', 5, '2026-12-16T07:30:00.000Z');
    const early = session('early', '/w', 11, '2026-12-17T07:30:00.000Z');
    should(ask([late, early], { folders: ['/w'] })).eql({ micros: 11, unpriced: 0 });
    should(spentToday([late, early], { folders: ['/w'], tz: 'UTC' }, NOW)).eql({ micros: 5, unpriced: 0 });
  });

  it('should use the stored day of a session with no creation instant', () => {
    should(ask([session('old', '/w', 8, null)], { folders: ['/w'] })).eql({ micros: 8, unpriced: 0 });
  });

  it('should skip a session with no folder when folders were named, and count it for the machine', () => {
    const rows = [session('none', null, 9)];
    should(ask(rows, { folders: ['/w'] })).eql({ micros: 0, unpriced: 0 });
    should(ask(rows)).eql({ micros: 9, unpriced: 0 });
  });

  it('should say how many matched sessions have no cost, and add the rest as a lower bound', () => {
    const rows = [session('a', '/w', 12.4), session('b', '/w', null), session('c', '/elsewhere', null)];
    should(ask(rows, { folders: ['/w'] })).eql({
      micros: 12,
      unpriced: 1,
      noPrice: [{ session: 'b', model: 'claude-opus-5' }],
    });
  });

  /** The day with one exact ferret of 100 beside `over`; the most a ferret can have cost is `highest`. */
  const beside = (over: Partial<AnalyticsRawSession>, highest: number | null = 70): SpentToday =>
    spentToday([session('exact', '/w', 100), { ...session('odd', '/w', 40), ...over }], { tz: ZONE }, NOW, row =>
      row.id === 'odd' ? highest : 1_000_000,
    );

  it('should count a cost that is only "at least" at the most it can be, beside what is known', () => {
    const counted = { micros: 140, unpriced: 0, highestMicros: 170, uncertain: 1 };
    should(beside({ atLeast: true })).eql(counted);
    should(beside({ costFloor: 'long_prompt' })).eql(counted);
    should(beside({ costFloor: 'price_changed' })).eql(counted);
    // No cost at all, but its tokens and the price of its model are known.
    should(beside({ equivalentApiCostUsdMicros: null })).eql({ ...counted, micros: 100 });
  });

  it('should take an exact row as it is, also one that keeps the price it was counted at', () => {
    should(beside({})).eql({ micros: 140, unpriced: 0 });
    should(beside({ keepsOldPrice: true })).eql({ micros: 140, unpriced: 0 });
    should(beside({ atLeast: true }, 40)).eql({ micros: 140, unpriced: 0 });
  });

  it('should bound no ferret that may lack requests: the tokens it has at the dearest price are not the most it cost', () => {
    const asked = { micros: 140, unpriced: 1, noPrice: [{ session: 'odd', model: 'claude-opus-5' }] };
    should(beside({ atLeast: true, lacksTokens: true })).eql(asked);
    // The count of the old rules stopped at a size.
    should(beside({ countedOldWay: true })).eql(asked);
  });

  it('should name a ferret nobody can price: no bound, or a model with no price beside others', () => {
    const named = (model: string) => ({ micros: 140, unpriced: 1, noPrice: [{ session: 'odd', model }] });
    should(beside({ atLeast: true, unpricedModel: 'invented-1' })).eql({
      ...named('invented-1'),
      onlyPricesMissing: true,
    });
    should(beside({ atLeast: true, pricingModel: null, model: 'invented-2' }, null)).eql(named('invented-2'));
    should(beside({ atLeast: true, pricingModel: null, model: null }, null)).eql({
      ...named(''),
      noPrice: [{ session: 'odd' }],
    });
  });

  it('should never take a ferret with no figures as free, whatever the reason and however few prompts were counted', () => {
    // A prompt typed straight into the terminal is not counted, so "0 prompts" says nothing about what it cost.
    const silent = { equivalentApiCostUsdMicros: null, tokens: null, timeToFirstOutputMs: null };
    for (const costGap of [
      'transcript_unreadable',
      'transcript_unresolved',
      'no_usage_evidence',
      'ambiguous_token_accounting',
    ])
      for (const turns of [0, 1, null])
        should((beside({ ...silent, costGap, turns }, null) as { unpriced: number }).unpriced).equal(1);
  });

  describe('whether prices are all that is missing', () => {
    const only = (over: Partial<AnalyticsRawSession>): boolean =>
      'onlyPricesMissing' in SpentTodaySchema.parse(beside(over, null));
    const none = { equivalentApiCostUsdMicros: null };

    it('should say so for a model on no list, one whose maker states no price, and one two lists disagree on', () => {
      should(only({ ...none, costGap: 'unknown_pricing_model' })).equal(true);
      should(only({ ...none, costGap: noListPriceGap('invented-1', 'Runs on your own computer') })).equal(true);
      // The owner's own price stands before every list, so it settles two that disagree.
      should(only({ ...none, costGap: 'conflicting_list_prices' })).equal(true);
      should(only({ atLeast: true, unpricedModel: 'invented-1' })).equal(true);
    });

    it('should not for a ferret that tells no tokens (Kiro), one nobody wrote to, or one whose use could not be read', () => {
      const silent = { ...none, tokens: null };
      should(only({ ...silent, harness: 'kiro', costGap: 'no_usage_evidence' })).equal(false);
      should(only({ ...silent, turns: 0, costGap: 'transcript_unreadable' })).equal(false);
      should(only({ ...silent, costGap: null })).equal(false);
      should(only({ atLeast: true, unpricedModel: 'invented-1', lacksTokens: true })).equal(false);
      should(only({ ...none, costGap: 'unknown_pricing_model', countedOldWay: true })).equal(false);
      should(only({ atLeast: true, pricingModel: null })).equal(false);
    });

    it('should say so for an older count that stands only for a lost price, name that model, and not for one nobody can read', () => {
      const older = { countedOldWay: true, keepsOldPrice: true };
      const lost = { ...older, keptForPrice: 'invented-lost' };
      should(only(lost)).equal(true);
      should(only(older)).equal(false);
      should(only({ countedOldWay: true })).equal(false);
      should(only({ ...lost, atLeast: true, lacksTokens: true })).equal(false);
      const row = (id: string, over: Partial<AnalyticsRawSession>) => ({ ...session(id, '/w', 40), ...over });
      should(ask([row('lost', lost)])).eql({
        micros: 40,
        unpriced: 1,
        noPrice: [{ session: 'lost', model: 'invented-lost' }],
        onlyPricesMissing: true,
      });
      should(ask([row('lost', lost), row('gone', older)])).not.have.property('onlyPricesMissing');
    });

    it('should not when one of them lacks more, also one past the ferrets that are named, and say nothing when all are priced', () => {
      const missing = (id: string, costGap: string) => ({ ...session(id, '/w', null), costGap });
      const many = Array.from({ length: SPENT_TODAY_MAX_NAMED + 1 }, (_, n) =>
        missing(`n${n}`, 'unknown_pricing_model'),
      );
      should(ask(many)).have.property('onlyPricesMissing', true);
      should(ask([...many, missing('last', 'no_usage_evidence')])).not.have.property('onlyPricesMissing');
      // The order says nothing: the one that lacks more may come first.
      should(ask([missing('first', 'no_usage_evidence'), ...many])).not.have.property('onlyPricesMissing');
      should(ask([session('a', '/w', 1)])).eql({ micros: 1, unpriced: 0 });
    });
  });

  it('should name at most the bound and count them all', () => {
    const rows = Array.from({ length: SPENT_TODAY_MAX_NAMED + 3 }, (_, n) => session(`n${n}`, '/w', null));
    const answer = SpentTodaySchema.parse(ask(rows));
    should('unpriced' in answer && [answer.unpriced, answer.noPrice?.length]).eql([
      SPENT_TODAY_MAX_NAMED + 3,
      SPENT_TODAY_MAX_NAMED,
    ]);
  });
});

describe('what Usage cannot say is unknown, never zero', () => {
  const rows = [session('a', '/w', 1)];
  const unknown = (request: Partial<SpentTodayRequest>): string => {
    const answer = ask(rows, request);
    if (!('unknown' in answer)) throw new Error(`expected unknown, got ${JSON.stringify(answer)}`);
    return answer.unknown;
  };

  it('should refuse a zone that is no zone', () => {
    should(unknown({ tz: 'EST' })).containEql('EST');
  });

  it('should refuse no folder at all, a relative folder and too many folders', () => {
    should(unknown({ folders: [] })).containEql('no folder');
    should(unknown({ folders: ['/ok', 'rel/x'] })).containEql('rel/x');
    should(unknown({ folders: Array.from({ length: SPENT_TODAY_MAX_FOLDERS + 1 }, (_, n) => `/f${n}`) })).containEql(
      'more than',
    );
  });

  it('should refuse a clock that is no instant', () => {
    should(spentToday(rows, { tz: ZONE }, 'not-an-instant')).eql({
      unknown: 'the clock gave no instant to read today at',
    });
  });
});
