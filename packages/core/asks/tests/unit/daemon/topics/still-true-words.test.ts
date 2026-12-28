import { describe, expect, it } from 'bun:test';
import { inItemWords, toCompared } from '../../../../daemon/lib/topics/item.ts';

describe('still-true words in an item file', () => {
  it('reads the file’s own word for the recommendation as the compare’s', () => {
    expect(toCompared('recommended')).toBe('recommendation');
    expect(toCompared('recommendation')).toBe('recommendation');
    expect(toCompared('options')).toBe('options');
  });

  it('says the file’s word back: recommended, about, need', () => {
    expect(inItemWords('Not written: recommendation, premise are word for word what they were.')).toBe(
      'Not written: recommended, about are word for word what they were.',
    );
  });
});
