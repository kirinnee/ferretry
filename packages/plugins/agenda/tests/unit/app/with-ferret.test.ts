/** What is with its ferret since a reply: in no list and no number of the Inbox, in the ferret's own list, and in which words. Made-up content. */
import { describe, expect, it } from 'bun:test';
import type { AskRow } from '../../../contract/index.ts';
import { chipCount, needsBadge } from '../../../app/lib/chip-count.ts';
import { groupAsks, hasNewAnswer, needsYouCount } from '../../../app/lib/group-asks.ts';
import { doneOf, inboxCounts, inboxRows, requestsOf } from '../../../app/lib/places.ts';
import { rowState } from '../../../app/lib/row-state.ts';
import { ferretReads, withRows, repliedWords } from '../../../app/lib/with-ferret.ts';
import { row } from '../../support/app/ask-world.ts';

type Reply = NonNullable<AskRow['reply']>;
const reply: Reply = { ferret: 'ferret-1', state: 'awaiting', at: '2026-12-25T10:00:00.000Z' };
const working: Reply = { ...reply, state: 'working' };

describe('an item he replied to', () => {
  const rows = [
    row(1, { type: 'agenda' }),
    // Words on a plan: its Approve is still there.
    row(2, { type: 'agenda', waiting: 'ferret', reply }),
    // The ferret has begun.
    row(3, { type: 'agenda', waiting: 'ferret', reply: working }),
    row(4, { type: 'agenda', waiting: 'ferret' }),
    // A row an older read left behind: the reply decides, whatever else it says.
    row(5, { type: 'agenda', waiting: 'owner', reply }),
  ];
  const answered = [
    row(6, { type: 'agenda', state: 'answered', waiting: 'ferret', reply: working }),
    row(7, { state: 'answered' }),
  ];

  it('stands in none of the Inbox’s lists, and in none of its numbers', () => {
    expect(inboxRows(rows, 'needs').map(each => each.id as string)).toEqual(['A1']);
    expect(inboxRows(rows, 'updates').map(each => each.id as string)).toEqual(['A4']);
    expect(inboxRows(rows, 'later')).toEqual([]);
    expect(
      doneOf(answered).map(each => each.id as string),
      'answered, and not done',
    ).toEqual(['A7']);
    expect(inboxCounts(rows)).toEqual({ needs: 1, updates: 1, later: 0 });
    expect(needsYouCount(rows)).toBe(1);
    expect(requestsOf([row(8, { type: 'permission', request: 'own', reply })])).toEqual([]);
  });

  it('is found under Done while its ferret stands stopped, open as it is, and in no number', () => {
    const stopped = row(8, { type: 'agenda', waiting: 'ferret', reply: { ...reply, state: 'stopped' } });
    expect(doneOf(answered, [...rows, stopped]).map(each => each.id as string)).toEqual(['A8', 'A7']);
    for (const filter of ['needs', 'updates', 'later'] as const) expect(inboxRows([stopped], filter)).toEqual([]);
    expect(inboxCounts([stopped])).toEqual({ needs: 0, updates: 0, later: 0 });
    expect(repliedWords({ state: 'stopped' }, 'Mira')).toBe('Mira was stopped before it finished');
    expect(repliedWords({ state: 'stopped', waits: true }, 'Mira')).toBe('Mira is stopped, so your answer waits');
    expect(repliedWords({ state: 'stopped' }, undefined)).toBe('Your ferret was stopped before it finished');
  });

  it('stands in the list of its ferret, where it is no number and no new answer', () => {
    const groups = groupAsks([...rows, ...answered]);
    expect(groups.map(({ id, rows: of }) => [id, of.map(each => each.id as string)])).toEqual([
      ['needs-you', ['A1']],
      ['answers', ['A4']],
      ['waiting', ['A2', 'A3', 'A5', 'A6']],
    ]);
    expect(rows.filter(hasNewAnswer).map(each => each.id as string)).toEqual(['A4']);
    const alone = groupAsks([rows[1] as never]);
    expect(needsBadge(alone, false)).toBeUndefined();
    expect(chipCount(alone, false).tone).toBe('quiet');
  });

  it('says who has it, and whether it has begun', () => {
    expect(repliedWords(reply, 'Mira')).toBe('Awaiting Mira');
    expect(repliedWords(working, 'Mira')).toBe('Mira is working on it');
    expect(repliedWords(working, undefined)).toBe('Your ferret is working on it');
    expect(rowState(answered[0] as never, 'Mira').words).toBe('Mira is working on it');
  });
});

describe('what this device has just sent', () => {
  const mine = { ...row(2), reply: { ...reply, at: '2026-12-25T11:00:00.000Z' } };
  const known3: AskRow = { ...row(3), reply };
  it('stands in front of the machine’s rows until the machine’s own list has been read after it', () => {
    const ids = (landed: number | undefined, readAt: number | undefined, known = [known3]) =>
      withRows(known, readAt, [{ row: mine, landed }]).map(each => each.id as string);
    expect(ids(undefined, 500), 'on its way').toEqual(['A2', 'A3']);
    expect(ids(600, 500), 'taken after the last read').toEqual(['A2', 'A3']);
    expect(ids(600, undefined), 'nothing read yet').toEqual(['A2', 'A3']);
    expect(ids(600, 700), 'read since, and the list does not name it').toEqual(['A3']);
    expect(
      ids(undefined, 500, [{ ...known3, reply: { ...reply, at: '2026-12-25T12:00:00.000Z' } }]),
      'the last reply first',
    ).toEqual(['A3', 'A2']);
    expect(ids(undefined, 500, [mine, known3]), 'once').toEqual(['A2', 'A3']);
  });
});

describe('whether a ferret reads words on an item', () => {
  it('reads them on every item but the ones it stands still in', () => {
    expect(ferretReads({ type: 'agenda' })).toBe(true);
    expect(ferretReads({ type: 'permission', raiseKey: 'merge-press:1' }), 'a merge').toBe(true);
    expect(ferretReads({ type: 'permission', harnessPrompt: true }), 'a tool permission').toBe(false);
    for (const raiser of ['logins', 'accounts', 'vault', 'mcp', 'warden', 'a-new-one', undefined])
      expect(ferretReads({ type: 'notice', raisedBy: 'daemon', raiser }), String(raiser)).toBe(false);
    expect(ferretReads({ type: 'permission', raisedBy: 'daemon', raiser: 'git-accounts' })).toBe(true);
    expect(ferretReads({ type: 'input' })).toBe(false);
    expect(ferretReads({ type: 'topic' })).toBe(false);
  });
});
