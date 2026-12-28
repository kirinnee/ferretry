/** Throwaway scene: the item page over a scripted machine, made-up words only. */
import { createRoot } from 'react-dom/client';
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
import { specGate } from '../../../../../board/app/views/spec-gate.tsx';
import { itemWork } from '../../../../../board/app/views/item-work.tsx';
import { DaemonBoardStore } from '../../../../../board/app/lib/board-store.ts';
import { THIS_MACHINE } from '../../../../../board/app/lib/machine.ts';
import { ferretNamer } from '../../../../../board/app/lib/board-present.ts';
import { specBytes } from '../../../../../board/contract/index.ts';
import { boardAnswer, fakePort, PROJECT, servedBoard } from '../../../../../board/tests/unit/app/board-support.ts';
import { specState, specTask } from '../../../../../board/tests/unit/app/work-detail-support.ts';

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
const PLAN = `# The garden shed

## Goal

The shed is green, dry and has room for two bicycles by the first of May.

## Done when

- The four walls have two coats of moss green.
- The roof holds a night of rain with a dry floor.
- Two bicycles stand inside and the door closes.

## What will be done

1. Scrape off the old paint, starting with the wall by the pond.
2. Put new felt on the roof, and a gutter at the back.
3. Move the shelf to the short wall, so the bicycles fit beside it.

## Decisions

- The door stays where it is.
- The old window is kept and gets new putty.

## Hard to undo

- The ivy at the back wall is cut down to the ground.
`;
const PLAN2 = PLAN.replace('moss green', 'plum').replace('The door stays where it is.', 'The door moves to the long side.');
const plan = () => (window as unknown as { planVersion?: number }).planVersion ?? 1;
const taskNow = () => specTask({ id: 'F12', title: 'The garden shed', lastTouchedAt: `2026-08-01T09:0${plan()}:00.000Z` }, { spec: { version: plan(), bytes: specBytes(plan() === 1 ? PLAN : PLAN2), markdown: plan() === 1 ? PLAN : PLAN2 } });
const board = new DaemonBoardStore(
  fakePort({
    projects: async () => [{ id: PROJECT, name: 'garden', path: '/x' }] as never,
    card: async () => (params.get('silent') === '1' ? await new Promise(() => undefined) : { card: taskNow() }) as never,
    specState: async () => (params.get('silent') === '1' ? await new Promise(() => undefined) : specState({ task: { id: 'F12' }, version: plan(), agenda: 'A2' })) as never,
    ...servedBoard(async () => boardAnswer([taskNow()], { projectId: PROJECT })),
  }),
  { now: () => Date.now(), setTimeout: (run: () => void, ms: number) => window.setTimeout(run, ms), clearTimeout: (id: unknown) => window.clearTimeout(id as number), visible: () => true, onVisible: () => () => undefined } as never,
);
(window as unknown as { rewrite: () => void }).rewrite = () => {
  (window as unknown as { planVersion: number }).planVersion = 2;
  board.noteEvent(THIS_MACHINE.daemonId, { projectId: PROJECT, taskIds: ['F12'] } as never);
};
const names = ferretNamer(new Map());
const panel = itemWork({ store: board } as never, () => names);
const shell = {
  runtime: {
    surfaces: [], appHook: (): unknown => undefined, subscribe: () => () => undefined, version: () => 0, titleOf: (p: string) => p,
    blockedLine: () => undefined, pluginOff: () => false, waiting: () => false, connection: () => ({ kind: 'connected' }), reach: () => ({}),
    place: () => null, half: () => ({ kind: 'ready', panels: { 'item-work': panel } }),
  },
  views: { screens: new Map() },
  routes: { href: () => undefined },
  plan: { named: () => undefined, panels: (slot: string) => (slot === 'agenda.item-work' && params.get('copy') !== '1' ? [{ plugin: 'board', id: 'item-work', order: 1 }] : []) },
} as never;
const PLAN_OPTIONS = [
  { id: 'approve', label: 'Approve', detail: 'Work starts. When it is built, another ferret checks it.' },
  { id: 'change', label: params.get('old') === '1' ? 'Change' : 'Change it', detail: 'Say what should be different.' },
  { id: 'not-now', label: 'Not now', detail: 'Nothing happens until you ask for it again.' },
];
const PLAN_ACTION = { type: 'choice', options: PLAN_OPTIONS, recommended: 'approve', why: 'Approve only if what will be done is what you want.' };
const round = () => ({
  id: 'A2', etag: 'e1', state: 'open', waiting: 'owner', action: PLAN_ACTION,
  agenda: {
    title: 'Approve the plan: The garden shed',
    premise: 'Goal: The shed is green, dry and has room for two bicycles by the first of May.',
    context: 'New decisions: the ivy at the back wall is cut down.',
    whereWeAre: 'Done when: the walls have two coats, the roof holds a night of rain, two bicycles fit.',
    links: { tasks: ['F12'], artifacts: [] },
    rounds: [{ action: PLAN_ACTION, after: 'If you press Change it, its ferret writes a new plan and asks you again.' }],
  },
  page: { v: 1, type: 'choice', need: 'Say whether this is what you want.', leftOut: [], tabs: params.get('copy') === '1'
    ? [{ id: 'plan', title: 'Plan', body: PLAN.slice(0, PLAN.indexOf('## Decisions')) }, { id: 'plan-2', title: 'Plan, part 2', body: PLAN.slice(PLAN.indexOf('## Decisions')) }]
    : [{ id: 'plan', title: 'Plan', body: PLAN }, ...(params.get('silent') === '1' ? [{ id: 'cost', title: 'Cost', body: 'Two pots of paint and a roll of felt: about 60 dollars.' }] : [])], ticks: { round: 1, done: {} } },
});
const row = (n: number) => ({
  id: `A${n}`, ref: `^A${n}`, type: 'choice', state: 'open', title: TITLES[n - 1], urgency: 1, waiting: 'owner',
  about: { kind: 'machine' }, ...(n === 2 || (n === 3 && plan() === 2) ? { type: 'agenda', title: 'Approve the plan: The garden shed', raisedBy: 'daemon', raiser: 'board' } : { from: n % 3 === 0 ? 'ferret-2' : 'ferret-1', raisedBy: 'agent' }),
  at: new Date(Date.now() - n * 60_000).toISOString(),
});
const full = (n: number) => ({
  ...row(n), version: 1, why: 'The paint is bought on Saturday, so the answer is needed by Friday evening.\n\nThe wall by the pond gets the most sun, and the old paint has come off there in two summers.',
  howToResolve: 'Pick one. The shed is painted in that colour.',
  ...(n === 2 ? { raiseKey: 'board.spec:F12:v1' } : n === 3 && plan() === 2 ? { raiseKey: 'board.spec:F12:v2' } : { options: [{ label: 'Moss green' }, { label: 'Plum' }, { label: 'Leave it as it is' }] }),
});
const pageOf = (rows: unknown[]) => ({ v: 1, entity: 'ask', rows, next: null, version: 1, indexedAt: new Date().toISOString() });
const answerFor = (route: string, query?: Record<string, string>, id?: string): unknown => {
  if (route === 'GET /v1/ferrets') return [{ id: 'ferret-1', name: 'willow' }, { id: 'ferret-2', name: 'mira' }];
  if (route === 'GET /v1/agendas/:id') return round();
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
window.history.replaceState(null, '', `/d/${D}/agenda${params.get('list') === '1' ? '' : '/machine/A2'}`);
const Pages = () => {
  useRouter();
  const [, ferret, ask] = /\/agenda\/([^/]+)\/([^/]+)$/u.exec(window.location.pathname) ?? [];
  return (
    <div className="fy-main" style={{ height: '100vh' }}>
      {ask === undefined ? <List {...({ params: {} } as never)} /> : <Ask {...({ params: { ferret, ask } } as never)} />}
    </div>
  );
};
const Gate = specGate({ store: board } as never);
const GateRow = () => (
  <div className="fy-main" style={{ padding: 16 }}>
    <div className="kt-card" style={{ padding: 16, display: 'grid', gap: 8, maxWidth: 560 }}>
      <strong>Approve the plan: The garden shed</strong>
      <Gate {...({ subject: 'A2', agenda: 'A2', topic: 'A1', tasks: ['F12'], stamp: 's', claim: () => undefined, onDone: () => undefined, outcome: () => undefined } as never)} />
    </div>
  </div>
);
createRoot(document.getElementById('root') as HTMLElement).render(
  <RouterProvider shell={shell}>
    {params.get('gate') === '1' ? <GateRow /> : <Pages />}
    <PageLines />
  </RouterProvider>,
);
