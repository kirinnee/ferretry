/** Throwaway scene: the item page over a scripted machine, made-up words only. */
import { useEffect, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { ShellContext } from '../../../../../../app/src/shell/context.tsx';
import { AGENDA_CONVERSATION_SLOT } from '../../../../contract/slots.ts';
import { RouterProvider } from '@ferretry/app/testing/router';
import { PageLines } from '../../../../../../app/src/ui/page-lines.tsx';
import { MemoryAgendaOutboxBackend } from '../../../../app/features/outbox/agenda-outbox.ts';
import type { AgendaRuntime } from '../../../../app/lib/agenda-runtime.ts';
import { AgendaAnswers } from '../../../../app/lib/ask-answers.ts';
import { AskStore } from '../../../../app/lib/ask-store.ts';
import { FerretNames } from '../../../../app/lib/ferret-names.ts';
import { daemonConnection } from '../../../../app/lib/machine.ts';
import { useRouter } from '../../../../app/shell.ts';
import { createAgendaAskScreen } from '../../../../app/views/agenda-ask-screen.tsx';
import { createAgendaScreen } from '../../../../app/views/agenda-screen.tsx';

const params = new URLSearchParams(window.location.search);
const mode = params.get('mode') ?? 'light';
document.documentElement.dataset.theme = `watercolour-${mode}`;
document.documentElement.dataset.style = 'paint';
document.documentElement.dataset.palette = 'watercolour';
document.documentElement.dataset.mode = mode;
const D = 'fy_daemon_scene';
const TITLES = [
  'Which colour for the garden shed?',
  'When may the pond be drained this spring, before or after the frogs?',
  'Who waters the tomatoes?',
  'Where does the ladder live?',
  'How many chairs for the party?',
  'Which roses stay?',
  'May the old fence go?',
  'Which day is market day?',
];
const row = (n: number) => ({
  id: `A${n}`, ref: `^A${n}`, type: 'choice', state: 'open', title: TITLES[n - 1], urgency: 1, waiting: 'owner',
  about: { kind: 'machine' }, from: n % 3 === 0 ? 'ferret-2' : 'ferret-1', raisedBy: 'agent',
  at: new Date(Date.now() - n * 60_000).toISOString(),
});
const full = (n: number) => ({
  ...row(n), version: 1, why: 'The paint is bought on Saturday, so the answer is needed by Friday evening.\n\nThe wall by the pond gets the most sun, and the old paint has come off there in two summers.',
  howToResolve: 'Pick one. The shed is painted in that colour.',
  options: [{ label: 'Moss green' }, { label: 'Plum' }, { label: 'Leave it as it is' }],
});
const pageOf = (rows: unknown[]) => ({ v: 1, entity: 'ask', rows, next: null, version: 1, indexedAt: new Date().toISOString() });
const answerFor = (route: string, query?: Record<string, string>, id?: string): unknown => {
  if (route === 'GET /v1/ferrets') return [{ id: 'ferret-1', name: 'willow' }, { id: 'ferret-2', name: 'mira' }];
  if (route === 'GET /v1/agenda/asks/:ask') return full(Number(id?.slice(1)));
  if (route === 'GET /v1/agenda/asks/:ask/:child') return pageOf([]);
  if (route.startsWith('POST ')) return { ok: true };
  if (query?.requests === 'only' || query?.type === 'topic' || query?.state !== 'open') return pageOf([]);
  return pageOf(TITLES.map((_, i) => row(i + 1)));
};
const client = {
  call: async (route: string, init?: { query?: Record<string, string>; params?: Record<string, string> }) =>
    answerFor(route, init?.query, init?.params?.ask ?? init?.params?.id),
  conditional: async (route: string, _p: unknown, init?: { query?: Record<string, string> }) => ({
    status: 200, etag: `"${JSON.stringify(init?.query ?? {})}"`, body: answerFor(route, init?.query),
  }),
  subscribe: () => () => undefined,
};
const store = new AskStore();
const runtime = {
  client, store, names: new FerretNames(),
  answers: new AgendaAnswers(store, () => client as never, () => undefined, { backend: new MemoryAgendaOutboxBackend() }),
  connection: daemonConnection({ daemonId: D }), name: 'This machine', clearPort: { clientFor: () => undefined },
  refresh: () => undefined,
} as unknown as AgendaRuntime;
const Ask = createAgendaAskScreen(runtime);
const List = createAgendaScreen(runtime);
window.history.replaceState(null, '', `/d/${D}/agenda${params.get('list') === '1' ? '' : '/ferret-1/A2'}`);
const Pages = () => {
  useRouter();
  const [, ferret, ask] = /\/agenda\/([^/]+)\/([^/]+)$/u.exec(window.location.pathname) ?? [];
  return (
    <div className="fy-main" style={{ height: '100vh' }}>
      {ask === undefined ? <List {...({ params: {} } as never)} /> : <Ask {...({ params: { ferret, ask } } as never)} />}
    </div>
  );
};
const panel = { plugin: 'conversation', id: 'agenda-conversation', order: 1 };
const Box = (props: Record<string, unknown>) => {
  const { onUsable } = props as { onUsable: (now: boolean) => void };
  useEffect(() => onUsable(true), [onUsable]);
  return (
    <div style={{ height: 96, margin: 4, border: '1.5px solid var(--border-strong)', borderRadius: 16, background: 'var(--surface)', padding: 12, color: 'var(--fg-muted)' }}>
      Reply to willow…
    </div>
  );
};
const shell = {
  runtime: {
    surfaces: [{ id: 'conversation', manifest: { ui: { renderers: [] } } }], uiHidden: () => false, appHook: () => undefined, subscribe: () => () => undefined, version: () => 0, titleOf: (plugin: string) => plugin,
    blockedLine: () => undefined, pluginOff: () => false, waiting: () => false, connection: () => ({ kind: 'connected' }), reach: () => ({}),
    place: () => null, half: () => ({ kind: 'ready', panels: { 'agenda-conversation': Box } }),
  },
  views: { screens: new Map() },
  routes: { href: () => undefined },
  plan: { panels: (slot: string) => (slot === AGENDA_CONVERSATION_SLOT ? [panel] : []), named: () => undefined },
} as never;
const Shell = ({ children }: { readonly children: ReactNode }) =>
  params.get('box') === '1' ? <ShellContext.Provider value={shell}>{children}</ShellContext.Provider> : <>{children}</>;
createRoot(document.getElementById('root') as HTMLElement).render(
  <Shell>
    <RouterProvider>
      <Pages />
      <PageLines />
    </RouterProvider>
  </Shell>,
);
