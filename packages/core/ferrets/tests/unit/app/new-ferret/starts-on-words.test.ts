import { describe, expect, it } from 'bun:test';
import { startsOnWords } from '../../../../app/features/new-ferret/starts-on-words.ts';

describe('what a blank model box starts on', () => {
  it('names the default the picker shows, the same words for every agent', () => {
    expect(startsOnWords({ defaultModel: 'model-a' })).toBe('Starts on model-a unless you pick another.');
  });
  it("says the tool's own default when none is named and the tool says so", () => {
    expect(startsOnWords({ defaultModel: null, ownDefault: true })).toBe(
      "Starts on the tool's own default unless you pick another.",
    );
  });
  it('promises nothing it cannot name otherwise', () => {
    expect(startsOnWords({ defaultModel: null })).toBe('Used unless you pick another.');
  });
});
