/** The JOINED closed page: What should change + the form's words + the left words, on a round answered elsewhere. Made-up words. */
import { AskPage } from '../../../../app/features/agenda/ask-page.tsx';
import { wordsOf } from '../../../../app/features/agenda/item/item-sections.tsx';
import type { AgendaRuntime } from '../../../../app/lib/agenda-runtime.ts';
import { AskStore } from '../../../../app/lib/ask-store.ts';
import { FerretNames } from '../../../../app/lib/ferret-names.ts';
import { keepForm } from '../../../../app/lib/form-values.ts';
import { daemonConnection } from '../../../../app/lib/machine.ts';
import { KEPT_STORAGE_KEY } from '../../../../app/hooks/use-kept.ts';
import { ShellContext } from '../../../../../../app/src/shell/context.tsx';
import { RouterProvider } from '@ferretry/app/testing/router';
import { WithRegisteredSurfaces } from '@ferretry/app/testing/settings-shell';
import { createRoot } from 'react-dom/client';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const DAEMON = 'fy_daemon_scene';
const kind = params.get('kind') === 'long' ? 'long' : 'short';
const SHORT_OLD = [
  { id: 'region', type: 'one', label: 'Which region?', options: [{ label: 'EU' }, { label: 'US' }] },
  { id: 'restart', type: 'yesno', label: 'Restart at night?' },
];
const SHORT_NOW = [SHORT_OLD[0], { id: 'restart', type: 'yesno', label: 'Keep it running all night?' }];
const SECTIONS = [
  { id: 'colour', title: 'The colour', body: 'Pick a colour for the gate.' },
  { id: 'note', title: 'A note', body: 'Anything to add about the latch?' },
];
const LONG_OLD = [
  { id: 'colour', type: 'one', label: 'The colour', options: [{ label: 'Red' }, { label: 'Blue' }] },
  { id: 'note', type: 'text', label: 'A note' },
];
const LONG_NOW = [{ ...LONG_OLD[0], label: 'Which colour for the gate?' }, LONG_OLD[1]];
const FIELDS = kind === 'long' ? LONG_NOW : SHORT_NOW;
localStorage.setItem(
  KEPT_STORAGE_KEY,
  JSON.stringify({
    format: 1,
    kept: {
      [`${DAEMON}/A9/change-words`]: { text: 'Make the gate lower and add a latch.', at: Date.now() },
      [`${DAEMON}/A9/form/1`]: {
        text: keepForm(SHORT_NOW as never, { region: 'EU' }, [{ id: 'restart', question: 'Restart at night?', answer: 'Yes' }]),
        at: Date.now(),
      },
    },
  }),
);
const agenda = () => ({
  id: 'A9', etag: 'etag-2', state: 'answered', waiting: 'owner', topic: 'A7',
  agenda: {
    title: 'The gate', topic: 'A7', premise: 'A few questions about the gate.', context: '', whereWeAre: 'Waiting for your thoughts.',
    links: { tasks: [], artifacts: [] },
    rounds: [{ action: { type: 'form', fields: FIELDS }, reply: { at: '2026-12-24T01:00:00.000Z', by: 'owner', answer: { effect: 'answer', values: { region: 'US' } } } }],
  },
  action: { type: 'form', fields: FIELDS },
  ...(kind === 'long'
    ? { page: { type: 'long-form', need: 'Answer what you like.', leftOut: [], tabs: [], sections: SECTIONS, ticks: { round: 1, done: {} } } }
    : {}),
});
const ask = () => ({ id: 'A9', ref: '^A9', type: 'agenda', state: 'answered', title: 'The gate', urgency: 1, waiting: 'owner', about: { kind: 'machine' }, raisedBy: 'agent', raiser: 'board', at: '2026-12-09T10:09:00.000Z', why: 'Why 9', version: 2 });
const empty = { v: 1, entity: 'ask', rows: [], next: null, version: 1, indexedAt: '2026-12-09T10:00:00.000Z' };
const answerFor = (route: string): unknown => {
  if (route === 'GET /v1/agenda/asks/:ask') return ask();
  if (route === 'GET /v1/agenda/asks/:ask/:child') return empty;
  if (route === 'GET /v1/agendas/:id') return agenda();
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
  client, store: new AskStore(), names: new FerretNames(), answers: { give: async () => 'sent' },
  connection: daemonConnection({ daemonId: DAEMON }), name: 'This machine', clearPort: { clientFor: () => undefined },
} as unknown as AgendaRuntime;
const shell = {
  runtime: {
    surfaces: [], appHook: (): unknown => undefined, deviceSync: (): undefined => undefined, subscribe: () => () => undefined,
    version: () => 0, titleOf: (plugin: string) => plugin, blockedLine: () => undefined, waiting: () => false,
    connection: () => ({ kind: 'connected' }), reach: () => ({}), place: () => null, half: () => ({ kind: 'ready', panels: {} }),
  },
  views: { screens: new Map() }, routes: { href: () => undefined }, plan: { named: () => undefined, panels: () => [] },
} as never;
createRoot(document.getElementById('root') as HTMLElement).render(
  <WithRegisteredSurfaces>
    <ShellContext.Provider value={shell}>
      <RouterProvider>
        <main className="fy-main" data-scene-ready="" style={{ boxSizing: 'border-box', display: 'flex', flexDirection: 'column', height: '100vh', overflowY: 'auto', padding: 16 }}>
          <AskPage ask="A9" onBack={() => undefined} runtime={runtime} />
        </main>
      </RouterProvider>
    </ShellContext.Provider>
  </WithRegisteredSurfaces>,
);
