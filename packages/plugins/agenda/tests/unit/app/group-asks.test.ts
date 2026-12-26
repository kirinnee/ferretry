import { describe, expect, it } from 'bun:test';
import { groupAsks, groupOf, needsYouCount } from '../../../app/lib/group-asks.ts';
import { row } from '../../support/app/ask-world.ts';

describe('the groups', () => {
  it('puts an ask on the owner in Needs you, one on its ferret in Waiting, one put off in Later, and a notice in For your information', () => {
    expect(groupOf(row(1))).toBe('needs-you');
    expect(groupOf(row(2, { waiting: 'ferret' }))).toBe('waiting');
    expect(groupOf(row(3, { waiting: 'snoozed', snoozedUntil: '2026-12-10T00:00:00.000Z' }))).toBe('later');
    expect(groupOf(row(6, { type: 'agenda', waiting: 'ferret' })), 'answered, and the ferret wrote since').toBe(
      'answers',
    );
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
