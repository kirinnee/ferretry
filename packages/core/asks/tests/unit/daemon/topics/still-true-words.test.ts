import { describe, expect, it } from 'bun:test';
import { inItemWords, toCompared } from '../../../../daemon/lib/topics/item.ts';

describe('still-true words in an item file', () => {
  it('reads the file’s own word for the recommendation as the compare’s', () => {
    expect(toCompared('recommended')).toBe('recommendation');
    expect(toCompared('recommendation')).toBe('recommendation');
    expect(toCompared('options')).toBe('options');
  });

  it('says the file’s word back: recommended, overview, now', () => {
    expect(inItemWords('Not written: recommendation, premise, whereWeAre are word for word what they were.')).toBe(
      'Not written: recommended, overview, now are word for word what they were.',
    );
  });
});
