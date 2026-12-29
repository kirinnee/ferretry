import { describe, expect, it } from 'bun:test';
import { askNumberFacts, openNumberFacts, requestNumberFacts } from '../../../app/lib/number-facts.ts';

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

  it('says on its page what the program closed an item for, and Not needed only for the owner’s own', () => {
    const closed = { ...open, state: 'dismissed' } as const;
    const stands = (closeReason?: string) => openNumberFacts({ ...closed, closeReason }).stands;
    expect(stands('approved')).toBe('Approved');
    expect(stands('refused')).toBe('Refused');
    expect(stands('withdrawn')).toBe('Closed');
    expect(stands('dismissed')).toBe('Not needed');
    expect(stands()).toBe('Not needed');
  });

  it('says a Request that waits on the owner needs them, whatever its kind', () => {
    expect(requestNumberFacts({ ...open, type: 'input' })).toEqual({ needsYou: true });
    // A notice-kind Request would read "To read" as an ordinary row; under Requests it waits.
    expect(requestNumberFacts({ ...open, type: 'notice', noticeAs: 'told' })).toEqual({ needsYou: true });
    expect(askNumberFacts({ ...open, type: 'notice', noticeAs: 'told' })).toEqual({
      stands: 'To read',
      needsYou: false,
    });
  });

  it('says a Request the owner put off stands later and does not need them now', () => {
    expect(requestNumberFacts({ ...open, type: 'input', waiting: 'snoozed' })).toEqual({
      stands: 'Later',
      needsYou: false,
    });
  });

  it('reads an open Request the same on its own page as in the list, and any other item as an item', () => {
    const request = { ...open, type: 'notice', noticeAs: 'told', request: 'own' } as const;
    expect(openNumberFacts(request)).toEqual({ needsYou: true });
    expect(openNumberFacts({ ...open, type: 'notice', noticeAs: 'told' })).toEqual({
      stands: 'To read',
      needsYou: false,
    });
  });
});
