import { describe, expect, it } from 'bun:test';
import { pacificMoment } from '../../../app/lib/ask-time.ts';
import { rowActs } from '../../../app/lib/row-acts.ts';
import { rowState } from '../../../app/lib/row-state.ts';
import { row } from '../../support/app/ask-world.ts';

describe('where a row stands, in words', () => {
  it('says it for every standing an item can have', () => {
    const until = '2026-12-10T17:00:00.000Z';
    const words = (over: Parameters<typeof row>[1], from?: string) => rowState(row(1, over), from).words;
    expect(words({})).toBe('Needs you');
    expect(words({ waiting: 'ferret' }, 'Zoe')).toBe('With Zoe');
    expect(words({ waiting: 'ferret' })).toBe('With the ferret');
    expect(words({ type: 'agenda', waiting: 'ferret' }, 'Zoe')).toBe('New answer');
    expect(words({ waiting: 'snoozed', snoozedUntil: until })).toBe(`Later, until ${pacificMoment(until)}`);
    expect(words({ waiting: 'snoozed' })).toBe('Later');
    expect(words({ type: 'notice' })).toBe('To read');
    expect(words({ type: 'topic', waiting: 'ferret' }, 'Zoe'), 'a topic waits on nobody').toBe('Topic');
    expect(words({ state: 'answered', waiting: 'ferret' })).toBe('Answered');
    expect(words({ state: 'dismissed' })).toBe('Not needed');
    expect(words({ state: 'archived' })).toBe('Archived');
  });
});

describe('what a row’s menu may offer', () => {
  it('is nothing for a closed item, a topic, a notice, a new answer, or a card its plugin answers', () => {
    const none = { later: false, back: false, notNeeded: false };
    for (const over of [
      { state: 'answered' },
      { type: 'topic' },
      { type: 'notice' },
      { type: 'agenda', waiting: 'ferret' },
      { raiser: 'accounts' },
      { raiser: 'loops' },
    ] as const)
      expect(rowActs(row(1, over)), JSON.stringify(over)).toEqual(none);
  });

  it('is Later on the owner’s turn, Bring back for one put off, and Not needed for either', () => {
    expect(rowActs(row(1))).toEqual({ later: true, back: false, notNeeded: true });
    expect(rowActs(row(1, { waiting: 'snoozed' }))).toEqual({ later: true, back: true, notNeeded: true });
    expect(rowActs(row(1, { waiting: 'ferret', raiser: 'board' }))).toEqual({
      later: false,
      back: false,
      notNeeded: true,
    });
  });
});
