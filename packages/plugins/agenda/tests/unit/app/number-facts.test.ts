import { describe, expect, it } from 'bun:test';
import { askNumberFacts } from '../../../app/lib/number-facts.ts';

const open = { state: 'open', type: 'agenda', waiting: 'owner' } as const;

describe('what the small card on an agenda item’s number says', () => {
  it('says "needs you" once, by that one sentence, for an item that waits on the owner', () => {
    expect(askNumberFacts(open)).toEqual({ needsYou: true });
  });

  it('says a notice that waits on its ferret is to read, and does not need the owner', () => {
    expect(askNumberFacts({ ...open, type: 'notice', waiting: 'ferret' })).toEqual({
      stands: 'To read',
      needsYou: false,
    });
  });

  it('says an answered item stands answered and needs nothing', () => {
    expect(askNumberFacts({ ...open, state: 'answered' })).toEqual({ stands: 'Answered', needsYou: false });
  });
});
