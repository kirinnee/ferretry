import { describe, expect, test } from 'bun:test';
import { render, run } from '@ferretry/app/testing';
import type { BrowserPageSummary } from '../../../contract/wire/browser.ts';
import {
  eventsHeard,
  noteGone,
  noteOpened,
  notePagesListed,
  noteSeen,
  useUnseenPages,
} from '../../../app/lib/unseen-pages.ts';

const page = (id: string, by?: 'agent' | 'human'): BrowserPageSummary => ({
  id,
  url: 'https://example.test/a',
  title: id,
  ...(by === 'agent'
    ? { openedBy: { by, sessionId: 'S1' } }
    : by === 'human'
      ? { openedBy: { by, deviceId: 'D1' } }
      : {}),
});

function Probe({ ferret }: { readonly ferret: string }) {
  return <p data-testid="unseen">{[...useUnseenPages('d1', ferret)].sort().join(',')}</p>;
}
const shown = (renderer: ReturnType<typeof render>): string =>
  (renderer.root.findByProps({ 'data-testid': 'unseen' }).children as string[]).join('');

/** A read that starts now and lists these pages: stamped with what the app had heard when it started. */
const read = (ferret: string, ...pages: BrowserPageSummary[]): boolean =>
  notePagesListed('d1', ferret, pages, eventsHeard('d1', ferret));

/** Each test has a ferret of its own: the ledger lives for the app session. */
describe('pages a ferret opened that this screen has not shown', () => {
  test('the first list is what was open before this page load: seen; a ferret page that shows up in a later list is new; a person’s never is', () => {
    const renderer = render(<Probe ferret="base" />);
    run(() => read('base', page('old', 'agent')));
    expect(shown(renderer), 'listed at the start: nothing is new after a reload').toBe('');
    run(() => read('base', page('old', 'agent'), page('mine', 'human'), page('p2', 'agent'), page('anon')));
    expect(shown(renderer)).toBe('p2');
  });

  test('looking at a page (its tab) takes its mark; the next list does not bring it back; a page that left the list is forgotten', () => {
    const renderer = render(<Probe ferret="look" />);
    run(() => read('look'));
    run(() => read('look', page('p2', 'agent'), page('p3', 'agent')));
    expect(shown(renderer)).toBe('p2,p3');
    run(() => noteSeen('d1', 'look', 'p2'));
    run(() => read('look', page('p2', 'agent'), page('p3', 'agent')));
    expect(shown(renderer)).toBe('p3');
    run(() => read('look', page('p2', 'agent')));
    expect(shown(renderer)).toBe('');
  });
});

describe('the event is a wake-up that a list asked for after it settles', () => {
  test('told before the panel ever read a list: new on the first list, not baselined away', () => {
    const renderer = render(<Probe ferret="early" />);
    run(() => noteOpened('d1', 'early', 'p1'));
    expect(shown(renderer), 'no list yet: the event carries the mark').toBe('p1');
    run(() => read('early', page('p1', 'agent'), page('old', 'agent')));
    expect(shown(renderer), 'p1 stays new; the page nobody told the app about is the baseline').toBe('p1');
  });

  test('told, then an OLDER list (asked before the event) that lacks the page: the mark stays; closed then takes it and says it was the last', () => {
    const renderer = render(<Probe ferret="older" />);
    const askedBefore = eventsHeard('d1', 'older');
    run(() => noteOpened('d1', 'older', 'p1'));
    run(() => notePagesListed('d1', 'older', [], askedBefore));
    expect(shown(renderer), 'an answer from before the page existed does not know it').toBe('p1');
    let last = false;
    run(() => {
      last = noteGone('d1', 'older', 'p1');
    });
    expect(shown(renderer)).toBe('');
    expect(last, 'the row’s mark has nothing left to point at').toBe(true);
  });

  test('told, then a list asked for AFTER it that lacks the page (it closed quickly): the list decides, no mark is left, and the caller is told it was the last', () => {
    const renderer = render(<Probe ferret="quick" />);
    run(() => noteOpened('d1', 'quick', 'p1'));
    let last = false;
    run(() => {
      last = read('quick');
    });
    expect(shown(renderer)).toBe('');
    expect(last).toBe(true);
    expect(noteGone('d1', 'quick', 'p1'), 'the close event finds nothing more to clear').toBe(false);
  });

  test('listed and new, then gone from a list asked for after: the last new page leaving says so, and the later close says nothing', () => {
    const renderer = render(<Probe ferret="gone" />);
    run(() => read('gone'));
    run(() => read('gone', page('p1', 'agent')));
    expect(shown(renderer)).toBe('p1');
    let last = false;
    run(() => {
      last = read('gone');
    });
    expect(last).toBe(true);
    expect(noteGone('d1', 'gone', 'p1')).toBe(false);
  });

  test('the list first, then the event for the same page: one mark; an event for a page already shown changes nothing', () => {
    const renderer = render(<Probe ferret="late" />);
    run(() => read('late'));
    run(() => read('late', page('p1', 'agent')));
    run(() => noteOpened('d1', 'late', 'p1'));
    expect(shown(renderer)).toBe('p1');
    run(() => noteSeen('d1', 'late', 'p1'));
    expect(shown(renderer)).toBe('');
    run(() => noteOpened('d1', 'late', 'p1'));
    expect(shown(renderer), 'it was looked at: a late repeat does not mark it again').toBe('');
  });

  test('one of two new pages closing is not the last', () => {
    run(() => {
      noteOpened('d1', 'two', 'p1');
      noteOpened('d1', 'two', 'p2');
    });
    expect(noteGone('d1', 'two', 'p1')).toBe(false);
    expect(noteGone('d1', 'two', 'p2')).toBe(true);
    expect(noteGone('d1', 'nobody', 'p9')).toBe(false);
  });
});
