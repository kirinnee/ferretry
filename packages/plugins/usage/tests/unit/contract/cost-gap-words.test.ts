import { describe, expect, test } from 'bun:test';
import {
  costFloorReason,
  costFloorSentence,
  costGapSentence,
  costOfLoginWords,
  listPriceWorth,
  noListPriceGap,
  notCountedAgainLine,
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

describe('the line about sessions not counted again yet', () => {
  test('names how many and that the numbers move, and is gone at 0', () => {
    expect(notCountedAgainLine(12)).toBe('12 sessions are not counted again yet, so these numbers will still change.');
    expect(notCountedAgainLine(1)).toBe('1 session is not counted again yet, so these numbers will still change.');
    expect(notCountedAgainLine(0)).toBeNull();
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
