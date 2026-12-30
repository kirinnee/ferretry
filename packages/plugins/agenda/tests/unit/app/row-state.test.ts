import { describe, expect, it } from 'bun:test';
import { viewerMoment } from '@ferretry/app';
import { tomorrowNine } from '../../../app/lib/later-times.ts';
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
    expect(words({ type: 'agenda', waiting: 'ferret', gotIt: 'first' }, 'Zoe')).toBe('New answer');
    expect(words({ type: 'agenda', waiting: 'ferret' }, 'Zoe'), 'he asked back, and it is on it').toBe(
      'You asked, Zoe is on it',
    );
    expect(words({ type: 'agenda', waiting: 'ferret' })).toBe('You asked, the ferret is on it');
    expect(words({ waiting: 'snoozed', snoozedUntil: until })).toBe(`Later, until ${viewerMoment(until)}`);
    expect(words({ waiting: 'snoozed' })).toBe('Later');
    expect(words({ type: 'notice' })).toBe('To read');
    expect(words({ type: 'notice', noticeAs: 'counts' })).toBe('Needs you');
    expect(words({ type: 'notice', noticeAs: 'counts', waiting: 'ferret' }, 'Zoe'), 'finished work').toBe('To read');
    expect(words({ type: 'notice', noticeAs: 'seen' })).toBe('Seen');
    expect(words({ type: 'notice', told: true, state: 'answered' })).toBe('Seen');
    expect(words({ type: 'topic', waiting: 'ferret' }, 'Zoe'), 'a topic waits on nobody').toBe('Topic');
    expect(words({ state: 'answered', waiting: 'ferret' })).toBe('Answered');
    expect(words({ state: 'dismissed' })).toBe('Not needed');
    expect(words({ state: 'archived' })).toBe('Archived');
  });
});

describe('a Later', () => {
  it('reads back as it was picked: 9 AM tomorrow is 9 AM on the same clock, wherever the device is', () => {
    const picked = tomorrowNine(new Date(2026, 11, 29, 20, 0));
    const words = rowState(row(1, { waiting: 'snoozed', snoozedUntil: picked.toISOString() }), undefined).words;
    expect(words.replaceAll('\u202f', ' ')).toContain('Dec 30, 9:00 AM');
  });
});

describe('what a row’s menu may offer', () => {
  it('is nothing for a closed item, a topic, a notice, a new answer, or a card its plugin answers', () => {
    const none = { later: false, back: false, notNeeded: false, putAway: false };
    for (const over of [
      { state: 'answered' },
      { type: 'topic' },
      { type: 'notice' },
      { type: 'agenda', waiting: 'ferret', gotIt: 'first' },
      { raiser: 'accounts' },
      { raiser: 'loops' },
    ] as const)
      expect(rowActs(row(1, over)), JSON.stringify(over)).toEqual(none);
  });

  it('is Later on the owner’s turn, Bring back for one put off, and Not needed for either', () => {
    expect(rowActs(row(1))).toEqual({ later: true, back: false, notNeeded: true, putAway: false });
    expect(rowActs(row(1, { waiting: 'snoozed' }))).toEqual({
      later: true,
      back: true,
      notNeeded: true,
      putAway: false,
    });
    expect(rowActs(row(1, { waiting: 'ferret', raiser: 'board' }))).toEqual({
      later: false,
      back: false,
      notNeeded: true,
      putAway: false,
    });
  });

  it('is nothing at all on a device that may not answer', () => {
    const none = { later: false, back: false, notNeeded: false, putAway: false };
    for (const over of [
      {},
      { waiting: 'snoozed' },
      { type: 'notice', raiser: 'accounts', request: 'own', putAway: true },
    ] as const)
      expect(rowActs(row(1, over), false), JSON.stringify(over)).toEqual(none);
  });

  it('is Later and Bring back for what Loops asks about a task; its card has its own Not needed', () => {
    const watch = { raiser: 'loops', about: { kind: 'task', ref: 'F12' }, from: undefined } as const;
    const acts = { later: true, back: false, notNeeded: false, putAway: false };
    expect(rowActs(row(1, watch))).toEqual(acts);
    expect(rowActs(row(1, { ...watch, waiting: 'snoozed' }))).toEqual({ ...acts, back: true });
    expect(rowActs(row(1, { ...watch, from: 'nova' })), 'a ferret’s own').toEqual({ ...acts, later: false });
  });

  it('is Later, Bring back and, where the machine says so, Put away for a Request of any kind; never Not needed', () => {
    const asked = { type: 'notice', raiser: 'accounts', request: 'own' } as const;
    const acts = { later: true, back: false, notNeeded: false, putAway: false };
    expect(rowActs(row(1, asked))).toEqual(acts);
    expect(rowActs(row(1, { ...asked, putAway: true }))).toEqual({ ...acts, putAway: true });
    expect(rowActs(row(1, { ...asked, waiting: 'snoozed' }))).toEqual({ ...acts, back: true });
    expect(rowActs(row(1, { ...asked, state: 'answered' }))).toEqual({ ...acts, later: false });
  });
});
