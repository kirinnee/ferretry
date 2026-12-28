import { describe, expect, it } from 'bun:test';
import { askNumberFacts } from '../../../app/lib/number-facts.ts';

const open = { state: 'open', type: 'agenda', waiting: 'owner' } as const;

describe('what the small card on an agenda item’s number says', () => {
  it('says "needs you" once, by that one sentence, for an item that waits on the owner', () => {
    expect(askNumberFacts(open)).toEqual({ needsYou: true });
  });

  it('names where an item still being talked through stands, and says it does not need the owner', () => {
    expect(askNumberFacts({ ...open, type: 'task', waiting: 'ferret' }, 'nova')).toEqual({
      stands: 'With nova',
      needsYou: false,
    });
  });

  it('says an answered item stands answered and needs nothing', () => {
    expect(askNumberFacts({ ...open, state: 'answered' })).toEqual({ stands: 'Answered', needsYou: false });
  });
});
