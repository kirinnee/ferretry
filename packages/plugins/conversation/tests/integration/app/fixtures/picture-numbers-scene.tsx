/**
 * The browser entry for the PICTURE NUMBERS in the MESSAGE BOX OF A FIRST MESSAGE: the REAL Ferrets New ferret screen and the REAL Conversation panel in its
 * `ferrets.message-box` slot, both built as the shell builds them, over a daemon that answers from memory. The runtime field is a plain box.
 * Every call lands on `window.__calls`. The start is answered honestly about what it was given.
 *
 *   ?theme=<family>-<mode>
 *   ?refuse=1   the first start is refused with a sentence (the second goes through)
 */
import { NEW_FERRET_ACCOUNT_SLOT, MESSAGE_BOX_SLOT } from '@ferretry/core-ferrets/contract';
import { writeMdComposePref } from '@ferretry/app';
import { RouterProvider } from '@ferretry/app/testing/router';
import {
  noteClientDaemon,
  registeredPanel,
  registeredScreen,
  WithSlotPanels,
} from '@ferretry/app/testing/settings-shell';
import { useEffect } from 'react';
import { createRoot } from 'react-dom/client';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
// A look of its own: `&style=paint&palette=watercolour&mode=dark` (the Paint style), as the app sets them on the page.
for (const key of ['style', 'palette', 'mode'] as const) {
  const value = params.get(key);
  if (value !== null) document.documentElement.dataset[key] = value;
}
const refuse = params.get('refuse') === '1';
writeMdComposePref('off');

interface Recorded {
  route: string;
  headers: Record<string, string> | undefined;
  body: unknown;
}
const calls: Recorded[] = [];
(window as unknown as { __calls: Recorded[] }).__calls = calls;
let starts = 0;

const client = {
  call: async <Answer,>(
    route: string,
    init?: { headers?: Record<string, string>; body?: unknown },
  ): Promise<Answer> => {
    calls.push({ route, headers: init?.headers, body: init?.body });
    if (route === 'GET /v1/ferrets') return [] as Answer;
    if (route === 'POST /v1/ferrets') {
      starts += 1;
      if (refuse && starts === 1)
        throw Object.assign(new Error('That folder cannot hold a ferret.'), { status: 400, code: 'folder' });
      return { id: 'fresh-1' } as Answer;
    }
    throw new Error(`no route ${route}`);
  },
  subscribe: () => () => undefined,
};
noteClientDaemon(client, 'fake');

const runtimeBox = (props: Record<string, unknown>) => {
  useEffect(() => (props.onSettled as (() => void) | undefined)?.(), [props.onSettled]);
  return (
    <input
      className="kt-input w-full font-mono"
      id={props.fallbackId as string}
      onChange={event => (props.onValueChange as (value: string) => void)(event.target.value)}
      value={props.value as string}
    />
  );
};

const NEW_FERRET = { plugin: 'ferrets', id: 'new-ferret', path: 'new', label: 'New ferret' };
const NewFerret = registeredScreen('ferrets', 'new-ferret', client);
window.history.pushState(null, '', `/d/fake/new${window.location.search}`);

createRoot(document.getElementById('root') as HTMLElement).render(
  <div data-scene-ready="">
    <WithSlotPanels
      slots={{
        [MESSAGE_BOX_SLOT]: [registeredPanel('conversation', 'message-box', client)],
        [NEW_FERRET_ACCOUNT_SLOT]: [{ plugin: 'runtimes', id: 'new-ferret-account', view: runtimeBox }],
      }}
    >
      <RouterProvider screens={[NEW_FERRET]}>
        <NewFerret />
      </RouterProvider>
    </WithSlotPanels>
  </div>,
);
