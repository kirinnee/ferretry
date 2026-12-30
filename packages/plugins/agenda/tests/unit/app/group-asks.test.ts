import { describe, expect, it } from 'bun:test';
import { openDeck } from '../../../app/features/deck/deck-order.ts';
import { groupAsks, groupOf, needsYouCount } from '../../../app/lib/group-asks.ts';
import { row } from '../../support/app/ask-world.ts';

describe('the groups', () => {
  it('puts an ask on the owner in Needs you, one on its ferret in Waiting, one put off in Later, and a notice in For your information', () => {
    expect(groupOf(row(1))).toBe('needs-you');
    expect(groupOf(row(2, { waiting: 'ferret' }))).toBe('waiting');
    expect(groupOf(row(3, { waiting: 'snoozed', snoozedUntil: '2026-12-10T00:00:00.000Z' }))).toBe('later');
    expect(
      groupOf(row(6, { type: 'agenda', waiting: 'ferret', gotIt: 'first' })),
      'answered, and the ferret wrote a result since',
    ).toBe('answers');
    expect(
      groupOf(row(7, { type: 'agenda', waiting: 'ferret' })),
      'one that still asks and waits on its ferret is no result: he wrote to it, nobody answered',
    ).toBe('waiting');
    expect(groupOf(row(4, { type: 'notice' }))).toBe('info');
    expect(groupOf(row(5, { type: 'notice', waiting: 'ferret' }))).toBe('info');
  });

  it('keeps the screen order and leaves out the empty groups and every closed ask', () => {
    const groups = groupAsks([
      row(1, { type: 'notice' }),
      row(2, { waiting: 'ferret' }),
      row(3),
      row(4, { state: 'answered' }),
      row(5, { waiting: 'snoozed' }),
    ]);
    expect(groups.map(group => [group.id, group.title, group.rows.map(each => String(each.id))])).toEqual([
      ['needs-you', 'Needs you', ['A3']],
      ['waiting', 'Waiting on a ferret', ['A2']],
      ['later', 'Later', ['A5']],
      ['info', 'For your information', ['A1']],
    ]);
    expect(groupAsks([])).toEqual([]);
  });

  it('keeps the page order inside a group', () => {
    const groups = groupAsks([row(9, { urgency: 3 }), row(2), row(5)]);
    expect(groups[0]?.rows.map(each => String(each.id))).toEqual(['A9', 'A2', 'A5']);
  });

  it('counts a Got it like a question, and puts it after the questions under Needs you only', () => {
    const rows = [row(1, { gotIt: 'again', urgency: 3 }), row(2, { gotIt: 'first' }), row(3), row(4)];
    expect(needsYouCount(rows)).toBe(4);
    expect(groupAsks(rows)[0]?.rows.map(each => String(each.id))).toEqual(['A3', 'A4', 'A1', 'A2']);
    const asleep = [
      row(5, { type: 'agenda', waiting: 'ferret', gotIt: 'again' }),
      row(6, { type: 'agenda', waiting: 'ferret', gotIt: 'first' }),
    ];
    expect(needsYouCount(asleep)).toBe(0);
    expect(groupAsks(asleep)[0]?.rows.map(each => String(each.id))).toEqual(['A5', 'A6']);
  });

  it('has a notice need you when the machine says that it counts, after the questions; told and old are to read, a seen one is in no list', () => {
    const notice = (n: number, noticeAs: 'counts' | 'told' | 'seen' | 'old') =>
      row(n, { type: 'notice', noticeAs, urgency: 3 });
    const rows = [notice(1, 'counts'), notice(2, 'told'), notice(3, 'seen'), notice(4, 'old'), row(5)];
    expect(groupAsks(rows).map(group => [group.id, group.rows.map(each => String(each.id))])).toEqual([
      ['needs-you', ['A5', 'A1']],
      ['info', ['A2', 'A4']],
    ]);
    expect(needsYouCount(rows)).toBe(2);
    expect(groupOf(row(6, { type: 'notice', noticeAs: 'counts', waiting: 'snoozed' }))).toBe('later');
    const result = row(7, { type: 'notice', noticeAs: 'counts', waiting: 'ferret' });
    expect(groupOf(result), 'the result of an item he had answered waits on nobody').toBe('info');
    expect(needsYouCount([result])).toBe(0);
  });

  it('has the deck take Requests as one queue, the oldest first whatever their urgency', () => {
    const own = (id: number, hour: number, urgency: 1 | 2 | 3) =>
      row(id, { request: 'own', urgency, at: `2026-12-09T${String(hour)}:00:00.000Z` });
    expect(openDeck([own(1, 13, 3), own(2, 11, 1), own(3, 12, 2)]).map(String)).toEqual(['A2', 'A3', 'A1']);
  });

  it('has the deck take the questions first too, however urgent a Got it is', () => {
    expect(openDeck([row(1, { gotIt: 'again', urgency: 3 }), row(2), row(3, { urgency: 2 })]).map(String)).toEqual([
      'A3',
      'A2',
      'A1',
    ]);
  });

  it('has no group for a topic, whoever it waits on: it asks for nothing, so it is in no list and in no number', () => {
    for (const waiting of ['ferret', 'owner', 'snoozed'] as const) {
      const topic = row(7, { type: 'topic', waiting });
      expect(groupAsks([topic]), waiting).toEqual([]);
      expect(needsYouCount([topic]), waiting).toBe(0);
    }
    expect(groupAsks([row(7, { type: 'topic', waiting: 'ferret' }), row(1)]).map(group => group.id)).toEqual([
      'needs-you',
    ]);
  });

  it('counts only what needs the owner', () => {
    expect(
      needsYouCount([
        row(1),
        row(2, { type: 'notice' }),
        row(3, { waiting: 'ferret' }),
        row(4, { state: 'dismissed' }),
      ]),
    ).toBe(1);
  });
});
