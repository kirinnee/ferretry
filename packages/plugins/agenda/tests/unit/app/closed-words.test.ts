import { describe, expect, it } from 'bun:test';
import { closedLine, closedWord } from '../../../app/lib/closed-words.ts';

describe('closedWord', () => {
  it('says Acknowledged for a notice the owner read, Answered for everything else he answered', () => {
    expect(closedWord({ state: 'answered', type: 'notice' })).toBe('Acknowledged');
    expect(closedWord({ state: 'answered', type: 'notice', told: true }), 'it only told').toBe('Seen');
    expect(closedWord({ state: 'answered', type: 'choice' })).toBe('Answered');
    expect(closedWord({ state: 'answered' })).toBe('Answered');
  });

  it('says Approved for a writer’s yes, never Dismissed', () => {
    expect(closedWord({ state: 'dismissed', closeReason: 'approved' })).toBe('Approved');
    expect(closedWord({ state: 'dismissed', closeReason: 'refused' })).toBe('Refused');
  });
  it('says Dismissed only for the owner’s own clear', () => {
    expect(closedWord({ state: 'dismissed', closeReason: 'dismissed' })).toBe('Dismissed');
  });
  it('says Closed for a withdrawn or unknown one, and Answered for an answer', () => {
    expect(closedWord({ state: 'dismissed', closeReason: 'withdrawn' })).toBe('Closed');
    expect(closedWord({ state: 'answered' })).toBe('Answered');
    expect(closedWord({ state: 'dismissed' })).toBe('Closed');
  });
});

describe('closedLine', () => {
  it('says the closer’s own sentence when it wrote one, else the word for the reason as before', () => {
    const closed = { state: 'dismissed', closeReason: 'superseded' } as const;
    expect(closedLine({ ...closed, closeNote: '  This watch changed, so a new item asks.  ' })).toBe(
      'This watch changed, so a new item asks.',
    );
    expect(closedLine(closed)).toBe('Closed');
    expect(closedLine({ ...closed, closeNote: '   ' })).toBe('Closed');
    expect(closedLine({ state: 'dismissed', closeReason: 'approved', closeNote: 'Shipped.' })).toBe('Shipped.');
  });
});
