import { describe, expect, test } from 'bun:test';
import { render, run } from '@ferretry/app/testing';
import type { BrowserPageSummary } from '../../../contract/wire/browser.ts';
import { noteOpened, notePagesListed, noteSeen, useUnseenPages } from '../../../app/lib/unseen-pages.ts';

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

describe('pages a ferret opened that nobody has looked at', () => {
  test("the agent tool's page is new until its tab is selected, for its own ferret only", () => {
    const renderer = render(
      <>
        <Probe ferret="zoe" />
      </>,
    );
    expect(shown(renderer)).toBe('');
    run(() => noteOpened('d1', 'zoe', 'p1'));
    expect(shown(renderer)).toBe('p1');
    run(() => noteOpened('d1', 'kai', 'p9'));
    expect(shown(renderer), 'another ferret has its own').toBe('p1');
    run(() => noteSeen('d1', 'zoe', 'p1'));
    expect(shown(renderer)).toBe('');
  });

  test("the first list is the baseline; a page a ferret opens after it is new; a person's page never is", () => {
    const renderer = render(<Probe ferret="base" />);
    run(() => notePagesListed('d1', 'base', [page('old', 'agent')]));
    expect(shown(renderer), 'listed at the start: nobody could have looked yet').toBe('');
    run(() =>
      notePagesListed('d1', 'base', [page('old', 'agent'), page('mine', 'human'), page('p2', 'agent'), page('anon')]),
    );
    expect(shown(renderer)).toBe('p2');
  });

  test('a page that closed is forgotten, and a page the person looked at does not come back on the next list', () => {
    const renderer = render(<Probe ferret="list" />);
    run(() => notePagesListed('d1', 'list', []));
    run(() => notePagesListed('d1', 'list', [page('p2', 'agent'), page('p3', 'agent')]));
    expect(shown(renderer)).toBe('p2,p3');
    run(() => noteSeen('d1', 'list', 'p2'));
    run(() => notePagesListed('d1', 'list', [page('p2', 'agent'), page('p3', 'agent')]));
    expect(shown(renderer)).toBe('p3');
    run(() => notePagesListed('d1', 'list', [page('p2', 'agent')]));
    expect(shown(renderer)).toBe('');
  });
});

describe('a page that closed before anybody looked', () => {
  test('is no longer new; the last one to go says the ferret has nothing left to look at', () => {
    const ferret = 'gone';
    run(() => {
      noteOpened('d1', ferret, 'p1');
      noteOpened('d1', ferret, 'p2');
    });
    expect(noteGone('d1', ferret, 'p1'), 'one still waits').toBe(false);
    expect(noteGone('d1', ferret, 'p2'), 'the last new page went').toBe(true);
    expect(noteGone('d1', ferret, 'p2'), 'a page that was not new says nothing').toBe(false);
    expect(noteGone('d1', 'nobody', 'p9')).toBe(false);
  });
});

describe('whichever of the event and the list comes first', () => {
  test('a page the ferret opened before the panel ever read the list is new after the first list (the event is its witness)', () => {
    const renderer = render(<Probe ferret="early" />);
    run(() => noteOpened('d1', 'early', 'p1'));
    run(() => notePagesListed('d1', 'early', [page('p1', 'agent'), page('old', 'agent')]));
    expect(shown(renderer), 'p1 stays new; the page nobody told the app about is the baseline').toBe('p1');
  });

  test('the list first, then the event for the same page: one mark, not two', () => {
    const renderer = render(<Probe ferret="late" />);
    run(() => notePagesListed('d1', 'late', []));
    run(() => notePagesListed('d1', 'late', [page('p1', 'agent')]));
    run(() => noteOpened('d1', 'late', 'p1'));
    expect(shown(renderer)).toBe('p1');
    run(() => noteSeen('d1', 'late', 'p1'));
    expect(shown(renderer)).toBe('');
  });
});
