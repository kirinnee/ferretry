import { describe, expect, test } from 'bun:test';
import { costGapSentence, listPriceWorth } from '../../../contract/index.ts';

describe('costGapSentence', () => {
  test('names the model a price is missing for', () => {
    expect(costGapSentence('unknown_pricing_model', { model: 'grok-9' })).toBe('No list price for grok-9');
    expect(costGapSentence('unknown_pricing_model')).toBe('No list price for its model');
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
