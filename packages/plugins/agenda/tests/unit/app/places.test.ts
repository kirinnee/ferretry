/** THE THREE PLACES' RULES: which place an address names, that no Request is an Inbox row, what each Inbox filter holds, the in-place answer. */

import { describe, expect, it } from 'bun:test';
import {
  countLabel,
  doneOf,
  inboxCounts,
  inboxRows,
  inPlaceAnswer,
  olderNotices,
  opensInstead,
  OPEN_QUERY,
  CLOSED_QUERY,
  TOPICS_QUERY,
  parkedRequestsOf,
  REQUESTS_QUERY,
  requestsOf,
  PLACE_LABELS,
  placeFromSearch,
  placeHref,
} from '../../../app/lib/places.ts';
import { RAISERS_THAT_ACT } from '../../../app/lib/answer-acts.ts';
import { needsYouCount } from '../../../app/lib/group-asks.ts';
import type { AskRow } from '../../../contract/index.ts';
import { row } from '../../support/app/ask-world.ts';

const ids = (rows: readonly { readonly id: string }[]): string[] => rows.map(each => each.id);

describe('where a notice stands', () => {
  const notice = (n: number, noticeAs: 'counts' | 'told' | 'seen' | 'old', over = {}) =>
    row(n, { type: 'notice', noticeAs, version: 1, ...(noticeAs === 'told' ? { told: true as const } : {}), ...over });
  const rows = [notice(1, 'counts'), notice(2, 'told'), notice(3, 'seen'), notice(4, 'old'), row(5)];

  it('is Needs you when it counts, Updates when it only tells or is older, and Done once seen; the numbers say the same', () => {
    expect(ids(inboxRows(rows, 'needs'))).toEqual(['A5', 'A1']);
    expect(ids(inboxRows(rows, 'updates'))).toEqual(['A2', 'A4']);
    expect(ids(olderNotices(inboxRows(rows, 'updates')))).toEqual(['A4']);
    expect(inboxCounts(rows)).toEqual({ needs: 2, updates: 2, later: 0 });
    expect(ids(doneOf([row(9, { state: 'answered' })], rows))).toEqual(['A9', 'A3']);
    // Closed meanwhile and still open in the other list: once.
    expect(ids(doneOf([row(3, { state: 'answered', type: 'notice' })], rows))).toEqual(['A3']);
  });

  it('has a Got it when it counts or is older, and nothing to press when it only tells', () => {
    expect(inPlaceAnswer(notice(1, 'counts'))?.label).toBe('Got it');
    expect(inPlaceAnswer(notice(4, 'old'))?.label).toBe('Got it');
    expect(inPlaceAnswer(notice(2, 'told'))).toBeUndefined();
  });
});

describe('every item stands in one list, or is with a ferret that runs', () => {
  const states = ['open', 'answered', 'dismissed'] as const;
  const waits = ['owner', 'snoozed', 'ferret'] as const;
  const replies = [undefined, 'awaiting', 'working', 'stopped'] as const;
  const kinds: readonly Partial<AskRow>[] = [
    { type: 'agenda' },
    { type: 'choice', raisedBy: 'daemon', raiser: 'git-accounts' },
    { type: 'notice', noticeAs: 'counts' },
    { type: 'notice', noticeAs: 'told' },
    { type: 'permission', request: 'own' },
  ];
  const cases = kinds.flatMap(kind =>
    states.flatMap(state => waits.flatMap(waiting => replies.map(reply => ({ kind, state, waiting, reply })))),
  );

  it.each(cases)('$kind, $state, waiting: $waiting, reply: $reply', ({ kind, state, waiting, reply }) => {
    // What the machine never says: an answered item has a reply only while its ferret runs, and a question of its own goes to a ferret only by words.
    if (state !== 'open' && (waiting !== 'owner' || reply === 'stopped')) return;
    if (state === 'open' && waiting === 'owner' && reply !== undefined) return;
    if (waiting === 'ferret' && reply === undefined && kind.request !== undefined) return;
    const one = row(1, {
      ...kind,
      state,
      waiting,
      ...(waiting === 'snoozed' ? { snoozedUntil: '2026-12-20T10:00:00.000Z' } : {}),
      ...(reply === undefined ? {} : { reply: { ferret: 'ferret-1', state: reply, at: '2026-12-09T10:00:00.000Z' } }),
    });
    const open = state === 'open' ? [one] : [];
    const lists = {
      needs: [...inboxRows(open, 'needs'), ...requestsOf(open)],
      updates: inboxRows(open, 'updates'),
      later: [...inboxRows(open, 'later'), ...parkedRequestsOf(open)],
      done: doneOf(state === 'open' ? [] : [one], open),
    };
    const found = Object.entries(lists).flatMap(([name, rows]) => rows.map(() => name));
    if (waiting === 'snoozed') expect(found).toEqual(['later']);
    else if (reply === 'awaiting' || reply === 'working') expect(found).toEqual([]);
    else if (state !== 'open' || reply === 'stopped') expect(found).toEqual(['done']);
    else expect(found).toHaveLength(1);
  });
});

describe('the place an address names', () => {
  it('reads ?place=, and anything else is the Inbox', () => {
    // An old link to the Requests place is the Inbox: they are its first group.
    expect(placeFromSearch('?place=requests')).toBe('inbox');
    expect(placeFromSearch('?place=topics')).toBe('topics');
    expect(placeFromSearch('?place=log')).toBe('log');
    expect(placeFromSearch('?place=inbox')).toBe('inbox');
    expect(placeFromSearch('?place=nope')).toBe('inbox');
    expect(placeFromSearch('')).toBe('inbox');
  });

  it('spells a place as an address; the Inbox is the bare page', () => {
    expect(placeHref('/d/x/agenda', 'inbox')).toBe('/d/x/agenda');
    expect(placeHref('/d/x/agenda', 'log')).toBe('/d/x/agenda?place=log');
    expect(Object.values(PLACE_LABELS)).toEqual(['Inbox', 'Topics', 'Log']);
  });
});

describe('A Request is not an agenda item', () => {
  it('is left out of every open read of the items, and has a read of its own; one that is over stands in Done', () => {
    for (const query of [OPEN_QUERY, TOPICS_QUERY]) expect(query.requests).toBe('none');
    expect([REQUESTS_QUERY.requests, REQUESTS_QUERY.sort]).toEqual(['only', 'at']);
    expect(CLOSED_QUERY.requests).toBeUndefined();
    const over = [row(1, { state: 'answered', request: 'own', requestKey: 'a' })];
    expect(ids(doneOf(over))).toEqual(['A1']);
  });

  it('is what the machine marked, each once: the ones that wait as one queue, the oldest first whatever their urgency, the parked ones by when they come back', () => {
    const at = (hour: number) => `2026-12-09T${String(hour)}:00:00.000Z`;
    const own = { request: 'own' } as const;
    const rows = [
      row(1, { ...own, urgency: 2, at: at(12) }),
      row(2, { ...own, urgency: 2, at: at(11) }),
      row(3, { ...own, urgency: 3, at: at(13), requestKey: 'k' }),
      row(5, { ...own, waiting: 'snoozed', snoozedUntil: at(20) }),
      row(6, { ...own, waiting: 'snoozed', snoozedUntil: at(18) }),
      row(7, { ...own, waiting: 'ferret' }),
      row(8, { ...own, state: 'answered' }),
      row(9, { type: 'permission', urgency: 3 }),
    ];
    expect(ids(requestsOf(rows))).toEqual(['A2', 'A1', 'A3']);
    expect(ids(parkedRequestsOf(rows))).toEqual(['A6', 'A5']);
  });

  it('is never an Inbox row, even in a page that was held before the change', () => {
    const own = row(1, { type: 'input', request: 'own', requestKey: 'a'.repeat(16) });
    for (const filter of ['needs', 'updates', 'later'] as const) expect(ids(inboxRows([own], filter))).toEqual([]);
    expect(inboxCounts([own])).toEqual({ needs: 0, updates: 0, later: 0 });
  });
});

describe('the words on a count badge', () => {
  it('is the exact number for a read that reached its end, a floor “n+” for a cut one, and “99+” past 99 either way', () => {
    expect(countLabel(3, false)).toBe('3');
    expect(countLabel(99, false)).toBe('99');
    expect(countLabel(3, true)).toBe('3+');
    expect(countLabel(100, false)).toBe('99+');
    expect(countLabel(120, true)).toBe('99+');
  });
});

describe('the Inbox filters', () => {
  const rows = [
    row(1, { type: 'permission' }),
    row(2, { type: 'notice', urgency: 0 }),
    row(3, { waiting: 'ferret' }),
    row(4, { waiting: 'snoozed', snoozedUntil: '2026-12-20T10:00:00.000Z' }),
    row(5, { type: 'input', request: 'own' }),
    row(6, { type: 'topic' }),
    row(7, { urgency: 3 }),
    row(8, { state: 'answered' }),
    row(9),
  ];

  it('count Needs you by the ONE rule the nav badge and the chip above the message box use, over a mix of every kind of row', () => {
    const mix = [
      row(1, { urgency: 3, request: 'own' }), // a Request
      row(2, { type: 'input', request: 'own' }), // a Request
      row(3, { type: 'choice' }), // a question
      row(4, { type: 'agenda', gotIt: 'first' }), // a Got it
      row(5, { type: 'notice' }), // a notice: updates, never needs you
      row(6, { type: 'topic' }), // a topic asks nothing
      row(7, { waiting: 'snoozed' }), // put off
      row(8, { waiting: 'ferret' }), // resting with the ferret
      row(9, { state: 'answered' }), // closed
    ];
    expect(inboxCounts(mix, requestsOf(mix)).needs).toBe(needsYouCount(mix));
    expect(needsYouCount(mix)).toBe(4);
  });

  it('put the Got its after the questions under Needs you, and count them', () => {
    const mixed = [row(1, { gotIt: 'first' }), row(2), row(3, { gotIt: 'again' })];
    expect(ids(inboxRows(mixed, 'needs'))).toEqual(['A2', 'A1', 'A3']);
    expect(inboxCounts(mixed).needs).toBe(3);
  });

  it('sort every open row that is not a Request or a topic into one filter', () => {
    // An urgent item is still an item.
    expect(ids(inboxRows(rows, 'needs'))).toEqual(['A1', 'A7', 'A9']);
    expect(ids(inboxRows(rows, 'updates'))).toEqual(['A2', 'A3']);
    expect(ids(inboxRows(rows, 'later'))).toEqual(['A4']);
    // Needs you counts the items under it AND the Requests above it, which come from their own list.
    expect(inboxCounts(rows, requestsOf(rows))).toEqual({ needs: 4, updates: 2, later: 1 });
    // A Request put off stands under Later only, so Later's number counts it and Needs you does not.
    const parked = row(21, { type: 'notice', request: 'own', waiting: 'snoozed' });
    expect(inboxCounts(rows, requestsOf(rows), [parked])).toEqual({ needs: 4, updates: 2, later: 2 });
    // The chip on the Inbox and the chip above the message box count one mix alike.
    expect(inboxCounts(rows, requestsOf(rows)).needs).toBe(needsYouCount(rows));
    // An ended login is a notice, and a Request: it waits on him and counts.
    const ended = row(20, { type: 'notice', request: 'own' });
    expect(inboxCounts([], requestsOf([ended])).needs).toBe(1);
  });

  it('read Done from closed rows, newest first, and never a topic', () => {
    const closed = [
      row(1, { state: 'answered', at: '2026-12-09T10:00:00.000Z' }),
      row(2, { state: 'dismissed', at: '2026-12-09T11:00:00.000Z' }),
      row(3, { state: 'archived', type: 'topic', at: '2026-12-09T12:00:00.000Z' }),
      row(4),
    ];
    expect(ids(doneOf(closed))).toEqual(['A2', 'A1']);
  });
});

describe('the answer a row gives in place', () => {
  it('is Approve for a permission, Got it for a notice and Done for a task, from the agenda’s own answer path', () => {
    const approve = inPlaceAnswer(row(1, { type: 'permission' }));
    expect(approve?.label).toBe('Approve');
    expect(approve?.body('')).toMatchObject({ action: 'resolve', id: 'A1' });
    expect(inPlaceAnswer(row(2, { type: 'notice' }))?.label).toBe('Got it');
    expect(inPlaceAnswer(row(3, { type: 'task' }))?.label).toBe('Done');
  });

  it('is nothing for the approval of a repository’s commands: its row says Review and opens the page that shows them', () => {
    const asked = row(1, { type: 'permission', raiser: 'mcp', raisedBy: 'daemon' });
    expect(inPlaceAnswer(asked)).toBeUndefined();
    expect(opensInstead(asked)).toBe('Review');
    expect(opensInstead({ ...asked, state: 'answered' })).toBeUndefined();
    // A notice keeps Got it from anybody; MCP's own task says Open (Done changed nothing); a ferret's own ask answers in place.
    expect(inPlaceAnswer(row(3, { type: 'notice', raiser: 'mcp', raisedBy: 'daemon' }))?.label).toBe('Got it');
    expect(opensInstead(row(2, { type: 'task', raiser: 'mcp', raisedBy: 'daemon' }))).toBe('Open');
    expect(inPlaceAnswer(row(4, { type: 'permission', raiser: 'ferret-1', raisedBy: 'agent' }))?.label).toBe('Approve');
  });

  it('allows by raiser AND type: warden’s machine-pressure task says Open, its move proposal answers', () => {
    expect(opensInstead(row(1, { type: 'task', raiser: 'warden', raisedBy: 'daemon' }))).toBe('Open');
    expect(inPlaceAnswer(row(2, { type: 'permission', raiser: 'warden', raisedBy: 'daemon' }))?.label).toBe('Approve');
    expect(inPlaceAnswer(row(3, { type: 'notice', raiser: 'warden', raisedBy: 'daemon' }))?.label).toBe('Got it');
  });

  describe('over every raiser of an ask (an allow list: a raiser nobody thought of says Open)', () => {
    // Plugin ids that raise asks today (rg "asks.raise" under packages/plugins and core), each with the proof it acts or not.
    const ACTING = ['tools', 'warden', 'board', 'conversation', 'git-accounts', 'create'];
    const NOT_ACTING = ['accounts', 'mcp', 'plugin-host', 'loops', 'browsers', 'access', 'vault', 'a-new-plugin'];

    it('answers in place for a raiser that acts on that kind of ask, with the proof named, and says Open for a kind it does not', () => {
      for (const raiser of ACTING) {
        const acts = RAISERS_THAT_ACT[raiser];
        expect(acts?.proof).toMatch(/\.ts:\d+/u);
        if (acts?.types.includes('permission') === true) {
          expect(inPlaceAnswer(row(1, { type: 'permission', raiser, raisedBy: 'daemon' }))?.label).toBe('Approve');
          expect(opensInstead(row(1, { type: 'permission', raiser, raisedBy: 'daemon' }))).toBeUndefined();
        }
        // No acting raiser acts on a bare task (a "Done" that records nothing).
        expect(opensInstead(row(2, { type: 'task', raiser, raisedBy: 'daemon' }))).toBe('Open');
      }
    });

    it('says Review for an approval and Open for a task from every other raiser, never Approve or Done', () => {
      for (const raiser of NOT_ACTING) {
        expect(Object.keys(RAISERS_THAT_ACT)).not.toContain(raiser);
        expect(inPlaceAnswer(row(1, { type: 'permission', raiser, raisedBy: 'daemon' }))).toBeUndefined();
        expect(opensInstead(row(1, { type: 'permission', raiser, raisedBy: 'daemon' }))).toBe('Review');
        expect(inPlaceAnswer(row(2, { type: 'task', raiser, raisedBy: 'daemon' }))).toBeUndefined();
        expect(opensInstead(row(2, { type: 'task', raiser, raisedBy: 'daemon' }))).toBe('Open');
        expect(inPlaceAnswer(row(3, { type: 'notice', raiser, raisedBy: 'daemon' }))?.label).toBe('Got it');
      }
    });

    it('says Open for conversation’s terminal question (its task kind) though its questions act', () => {
      expect(opensInstead(row(1, { type: 'task', raiser: 'conversation', raisedBy: 'daemon' }))).toBe('Open');
    });

    it('says Review for a held change, even where its round has a recommended default', () => {
      const held = row(1, { type: 'agenda', raiser: 'kernel', raisedBy: 'daemon' });
      expect(opensInstead(held, true)).toBe('Review');
      expect(opensInstead(held, false)).toBeUndefined();
    });
  });

  it('says the word of a round that is read on its page first, only while it is open; a held change stays Review', () => {
    const item = row(1, { type: 'agenda' });
    expect(opensInstead(item, true, 'Open')).toBe('Open');
    expect(opensInstead(item, true, 'Review')).toBe('Review');
    expect(opensInstead({ ...item, state: 'answered' }, true, 'Open')).toBeUndefined();
    expect(opensInstead(row(2, { type: 'agenda', raiser: 'kernel', raisedBy: 'daemon' }), true, 'Open')).toBe('Review');
  });

  it('is nothing for a kind that needs the owner’s words, a closed row or a secure entry', () => {
    expect(inPlaceAnswer(row(1, { type: 'review' }))).toBeUndefined();
    expect(inPlaceAnswer(row(2, { type: 'choice' }))).toBeUndefined();
    expect(inPlaceAnswer(row(3, { type: 'input' }))).toBeUndefined();
    expect(inPlaceAnswer(row(4, { type: 'permission', state: 'answered' }))).toBeUndefined();
  });
});
