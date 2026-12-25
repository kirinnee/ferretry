/**
 * The REAL `AskPage` of an ANSWERED ask whose answer waits (or arrived), over a scripted machine. Made-up words only.
 *
 *   ?theme=<family>-<mode>
 *   ?line=waits|arrived|gone|lost|none   which delivery line the full ask carries
 *   ?title=long                          a title that takes two lines on a phone
 */
import { RouterProvider } from '@ferretry/app/testing/router';
import { WithRegisteredSurfaces } from '@ferretry/app/testing/settings-shell';
import { createRoot } from 'react-dom/client';
import { ShellContext } from '../../../../../../app/src/shell/context.tsx';
import { AskPage } from '../../../../app/features/agenda/ask-page.tsx';
import type { AgendaRuntime } from '../../../../app/lib/agenda-runtime.ts';
import { AskStore } from '../../../../app/lib/ask-store.ts';
import { FerretNames } from '../../../../app/lib/ferret-names.ts';
import { daemonConnection } from '../../../../app/lib/machine.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const LINES: Record<string, string | undefined> = {
  waits: 'wren is stopped, so your answer waits. Start it and your answer arrives.',
  arrived: 'wren has your answer now.',
  gone: 'wren is gone, so your answer did not arrive.',
  lost: 'wren may not have your answer: it was typed, but not confirmed. Look in its chat.',
  none: undefined,
};
const delivery = LINES[params.get('line') ?? 'waits'];
const TITLE =
  params.get('title') === 'long'
    ? 'Allow the kettle build to read the shelf folder, then say which colour of lid goes with it'
    : 'Allow the kettle build to read the shelf folder';

const ask = {
  id: 'A9',
  ref: '^A9',
  type: 'permission',
  state: 'answered',
  title: TITLE,
  urgency: 1,
  waiting: 'owner',
  about: { kind: 'machine' },
  from: 'ferret-1',
  raisedBy: 'agent',
  at: '2026-12-09T10:09:00.000Z',
  why: 'The build needs to read one folder to finish the kettle.',
  version: 1,
  answeredBy: 'host',
  ...(delivery === undefined ? {} : { delivery }),
};
const empty = { v: 1, entity: 'ask', rows: [], next: null, version: 1, indexedAt: '2026-12-09T10:00:00.000Z' };
const answerFor = (route: string): unknown => {
  if (route === 'GET /v1/agenda/asks/:ask') return ask;
  if (route === 'GET /v1/agenda/asks/:ask/:child') return empty;
  if (route === 'GET /v1/ferrets') return [];
  throw Object.assign(new Error(`not served here: ${route}`), { status: 404 });
};
const client = {
  call: async (route: string) => answerFor(route),
  conditional: async (route: string) => ({ status: 200, etag: '"x"', body: route === 'GET /v1/agenda/asks' ? empty : answerFor(route) }),
  subscribe: () => () => undefined,
  keeps: () => true,
};
const runtime = {
  client,
  store: new AskStore(),
  names: new FerretNames(),
  answers: { give: async () => 'sent' },
  connection: daemonConnection({ daemonId: 'fy_daemon_scene' }),
  name: 'This machine',
  clearPort: { clientFor: () => undefined },
} as unknown as AgendaRuntime;

const shell = {
  runtime: {
    surfaces: [],
    appHook: (): unknown => undefined,
    deviceSync: (): undefined => undefined,
    subscribe: () => () => undefined,
    version: () => 0,
    titleOf: (plugin: string) => plugin,
    blockedLine: () => undefined,
    waiting: () => false,
    connection: () => ({ kind: 'connected' }),
    reach: () => ({}),
    place: () => null,
    half: () => ({ kind: 'ready', panels: {} }),
  },
  views: { screens: new Map() },
  routes: { href: () => undefined },
  plan: { named: () => undefined, panels: () => [] },
} as never;

createRoot(document.getElementById('root') as HTMLElement).render(
  <WithRegisteredSurfaces>
    <ShellContext.Provider value={shell}>
      <RouterProvider>
        <main
          className="fy-main"
          data-scene-ready=""
          style={{ boxSizing: 'border-box', display: 'flex', flexDirection: 'column', height: '100vh', overflowY: 'auto', padding: 16 }}
        >
          <AskPage ask="A9" onBack={() => undefined} runtime={runtime} />
        </main>
      </RouterProvider>
    </ShellContext.Provider>
  </WithRegisteredSurfaces>,
);
