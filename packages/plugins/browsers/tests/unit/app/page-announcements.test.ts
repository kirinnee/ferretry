import { describe, expect, test } from 'bun:test';
import type { PanelRevealEvent } from '@ferretry/app';
import { askOnOpen } from '../../../app/lib/ask-on-open.ts';
import { pageAnnouncements } from '../../../app/lib/page-announcements.ts';
import { noteSeen } from '../../../app/lib/unseen-pages.ts';

/** What the app says for each thing the daemon says, as the real listener decides it. Each test has a ferret of its own: the ledger lives for the app session. */
const heard = (ferretOf: string) => {
  let clock = 1_000;
  const said: PanelRevealEvent[] = [];
  const hear = pageAnnouncements(
    'd1',
    event => said.push(event),
    askOnOpen(() => clock),
  );
  const send = (change: string, page: string): void => hear({ ferret: ferretOf, page, change });
  return { said, send, later: (ms: number) => (clock += ms) };
};

describe('what the app says when a ferret’s page changes', () => {
  test('a page opened is quiet: nothing is switched, and the row is marked', () => {
    const { said, send } = heard('quiet-1');
    send('opened', 'p1');
    expect(said).toEqual([{ daemon: 'd1', ferret: 'quiet-1', panel: 'browsers.browser', page: 'p1', quiet: true }]);
  });

  test('opened then asked on that page: the page comes to the front (loud), as the question needs', () => {
    const { said, send } = heard('ask-1');
    send('opened', 'p1');
    send('asked', 'p1');
    expect(said.map(event => event.quiet === true)).toEqual([true, false]);
    expect(said[1]).toEqual({ daemon: 'd1', ferret: 'ask-1', panel: 'browsers.browser', page: 'p1' });
  });

  test('asked arriving BEFORE opened is loud too', () => {
    const { said, send } = heard('ask-2');
    send('asked', 'p1');
    send('opened', 'p1');
    expect(said).toEqual([{ daemon: 'd1', ferret: 'ask-2', panel: 'browsers.browser', page: 'p1' }]);
  });

  test('a question on an old page announces nothing, as before; another kind of change announces nothing', () => {
    const { said, send, later } = heard('ask-3');
    send('opened', 'p1');
    later(60_000);
    said.length = 0;
    send('asked', 'p1');
    send('driving', 'p1');
    send('updated', 'p1');
    expect(said).toEqual([]);
  });

  test('the last new page closing takes the mark back; a page that was not new says nothing', () => {
    const { said, send } = heard('gone-1');
    send('opened', 'p1');
    send('opened', 'p2');
    said.length = 0;
    send('closed', 'p1');
    expect(said, 'one is still waiting').toEqual([]);
    send('closed', 'p2');
    expect(said).toEqual([{ daemon: 'd1', ferret: 'gone-1', panel: 'browsers.browser', clear: true }]);
    said.length = 0;
    send('closed', 'p2');
    send('closed', 'never');
    expect(said).toEqual([]);
  });

  test('a late or repeated opened for a page the person already looked at announces nothing (the row is not marked for it)', () => {
    const { said, send } = heard('shown-1');
    noteSeen('d1', 'shown-1', 'p1');
    send('opened', 'p1');
    expect(said).toEqual([]);
  });

  test('a page already shown that is then asked about on open still comes to the front', () => {
    const { said, send } = heard('shown-2');
    noteSeen('d1', 'shown-2', 'p1');
    send('asked', 'p1');
    send('opened', 'p1');
    expect(said).toEqual([{ daemon: 'd1', ferret: 'shown-2', panel: 'browsers.browser', page: 'p1' }]);
  });
});
