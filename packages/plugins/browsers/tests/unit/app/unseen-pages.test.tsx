import { afterEach, describe, expect, test } from 'bun:test';
import { render, run } from '@ferretry/app/testing';
import type { BrowserPageSummary } from '../../../contract/wire/browser.ts';
import {
  noteOpened,
  notePagesListed,
  noteSeen,
  resetUnseenPages,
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

afterEach(() => resetUnseenPages());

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
    const renderer = render(<Probe ferret="zoe" />);
    run(() => notePagesListed('d1', 'zoe', [page('old', 'agent')]));
    expect(shown(renderer), 'listed at the start: nobody could have looked yet').toBe('');
    run(() =>
      notePagesListed('d1', 'zoe', [page('old', 'agent'), page('mine', 'human'), page('p2', 'agent'), page('anon')]),
    );
    expect(shown(renderer)).toBe('p2');
  });

  test('a page that closed is forgotten, and a page the person looked at does not come back on the next list', () => {
    const renderer = render(<Probe ferret="zoe" />);
    run(() => notePagesListed('d1', 'zoe', []));
    run(() => notePagesListed('d1', 'zoe', [page('p2', 'agent'), page('p3', 'agent')]));
    expect(shown(renderer)).toBe('p2,p3');
    run(() => noteSeen('d1', 'zoe', 'p2'));
    run(() => notePagesListed('d1', 'zoe', [page('p2', 'agent'), page('p3', 'agent')]));
    expect(shown(renderer)).toBe('p3');
    run(() => notePagesListed('d1', 'zoe', [page('p2', 'agent')]));
    expect(shown(renderer)).toBe('');
  });
});
