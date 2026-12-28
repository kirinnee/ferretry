import { describe, expect, test } from 'bun:test';
import {
  costFloorReason,
  costFloorSentence,
  costGapSentence,
  costOfLoginWords,
  listPriceWorth,
  noListPriceGap,
  notCountedAgainLine,
  oldCountsOf,
} from '../../../contract/index.ts';

describe('a cost that is "at least"', () => {
  test('has one reason whichever mark says so, the price first, and none when it is exact', () => {
    expect(costFloorReason({ costFloor: 'long_prompt', atLeast: true })).toBe('long_prompt');
    expect(costFloorReason({})).toBeUndefined();
    expect(costFloorReason({ atLeast: false })).toBeUndefined();
    const counted = costFloorReason({ atLeast: true });
    expect(costFloorSentence(counted ?? '')).toBe('Part of it could not be counted exactly: at least this much');
  });
});

describe('a floor whose missing part is a model without a price', () => {
  test('names the model, and a price’s own reason still comes first', () => {
    const reason = costFloorReason({ atLeast: true, unpricedModel: 'mystery-1' });
    expect(costFloorSentence(reason ?? '')).toBe(
      'No list price for mystery-1, so its part is left out: at least this much',
    );
    expect(costFloorReason({ atLeast: true, unpricedModel: 'mystery-1', costFloor: 'long_prompt' })).toBe(
      'long_prompt',
    );
    // With no cost at all it is a gap, not a floor.
    expect(costFloorReason({ unpricedModel: 'mystery-1' })).toBeUndefined();
  });
});

describe('the line about sessions with an older count', () => {
  test('names how many wait and that the numbers move, then those that keep it for good, and is gone when there is neither', () => {
    expect(notCountedAgainLine({ waiting: 12, kept: 3 })).toBe(
      '12 sessions are not counted again yet, so these numbers will still change.',
    );
    expect(notCountedAgainLine({ waiting: 1, kept: 0 })).toBe(
      '1 session is not counted again yet, so these numbers will still change.',
    );
    expect(notCountedAgainLine({ waiting: 0, kept: 10 })).toBe(
      '10 sessions keep an older count: their conversations cannot be read any more, or their models have no price now.',
    );
    expect(notCountedAgainLine({ waiting: 0, kept: 1 })).toBe(
      '1 session keeps an older count: its conversation cannot be read any more, or its model has no price now.',
    );
    expect(notCountedAgainLine({ waiting: 0, kept: 0 })).toBeNull();
  });

  test('splits an answer into the two, and a daemon that does not say has none', () => {
    expect(oldCountsOf({ countedOldWay: 12, oldWayKept: 10 })).toEqual({ waiting: 2, kept: 10 });
    expect(oldCountsOf({ countedOldWay: 12 })).toEqual({ waiting: 12, kept: 0 });
    expect(oldCountsOf({})).toEqual({ waiting: 0, kept: 0 });
  });
});

describe('costGapSentence', () => {
  test('names the model a price is missing for', () => {
    expect(costGapSentence('unknown_pricing_model', { model: 'grok-9' })).toBe('No list price for grok-9');
    expect(costGapSentence('unknown_pricing_model')).toBe('No list price for its model');
  });

  test('says the maker own reason after the model, whole, even when the reason holds a bar', () => {
    const gap = noListPriceGap('gpt-oss:20b', 'Runs on your own computer: there is no price | per token.');
    expect(costGapSentence(gap)).toBe(
      'No list price for gpt-oss:20b. Runs on your own computer: there is no price | per token.',
    );
    // The model the gap names wins over the one the row says: the gap was made for that model.
    expect(costGapSentence(gap, { model: 'other' })).toContain('No list price for gpt-oss:20b.');
  });

  test('says what an agent tells only where it was measured, and never claims more', () => {
    expect(costGapSentence('no_usage_evidence', { harness: 'kiro' })).toContain(
      'Kiro tells no tokens in a terminal pane',
    );
    expect(costGapSentence('no_usage_evidence', { harness: 'antigravity' })).toContain('end of a turn');
    expect(costGapSentence('no_usage_evidence', { harness: 'claude' })).toBe('The transcript records no usage');
  });

  test('keeps an unknown reason readable, and never returns an empty sentence', () => {
    expect(costGapSentence('some_new_reason')).toBe('Some new reason');
    expect(costGapSentence('')).toBe('');
  });
});

describe('listPriceWorth', () => {
  test('is a value, not a bill; Copilot adds what it counts', () => {
    expect(listPriceWorth('$4.10')).toBe('worth $4.10 at list price');
    expect(listPriceWorth('$4.10', 'copilot')).toBe('worth $4.10 at list price. Copilot counts premium requests.');
  });
});

describe('costOfLoginWords', () => {
  test('a plan, a key and a login not known each get their own words', () => {
    expect(costOfLoginWords('$2.00', 'plan')).toBe('worth $2.00 at list price');
    expect(costOfLoginWords('$2.00', 'key')).toBe('$2.00');
    expect(costOfLoginWords('$2.00', undefined)).toBe('$2.00 at list price');
  });

  test('Copilot says what it counts, key or not', () => {
    expect(costOfLoginWords('$2.00', 'key', 'copilot')).toBe(
      'worth $2.00 at list price. Copilot counts premium requests.',
    );
  });
});
