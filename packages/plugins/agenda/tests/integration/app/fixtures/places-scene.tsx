/**
 * The browser entry for the four places: the REAL `PlacesPage` under the REAL `ask-list.css` and `places.css` and the
 * design system, over a scripted machine (fake rows only). The scene is a layout check, not the render check on a real daemon.
 *
 *   ?place=requests|inbox|topics|log   which place (default inbox)
 *   ?empty=1                           the machine holds nothing (the "All done" screen)
 *   ?cut=1                             the open read has more behind it (the tab counts say "n+")
 *   ?stale=1                           an agenda's round changes after its row was drawn (a tap is refused: "This changed.")
 *   ?theme=studio-light|studio-dark
 */
import { useState } from 'react';
import type { MoneyRecovery } from '@ferretry/plugin-loops/contract';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { RouterProvider } from '@ferretry/app/testing/router';
import { AskPage } from '../../../../app/features/agenda/ask-page.tsx';
import '../../../../app/features/agenda/ask-page.css';
import { loopsAskRenderer } from '../../../../../loops/app/features/ask-cards/renderer.tsx';
import { createRoot } from 'react-dom/client';
import '../../../../app/features/agenda/ask-list.css';
import '../../../../app/features/places/places.css';
import { PlacesPage } from '../../../../app/features/places/places-page.tsx';
import type { AgendaRuntime } from '../../../../app/lib/agenda-runtime.ts';
import { AskStore } from '../../../../app/lib/ask-store.ts';
import { FerretNames } from '../../../../app/lib/ferret-names.ts';
import { daemonConnection } from '../../../../app/lib/machine.ts';
import { PLACES, type Place } from '../../../../app/lib/places.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const asked = params.get('place');
const place: Place = PLACES.find(each => each === asked) ?? 'inbox';
const empty = params.get('empty') === '1';
const cut = params.get('cut') === '1';
const stale = params.get('stale') === '1';
/** How many times each agenda has been read: the first read draws the button, a later one is the tap's. */
const reads = new Map<string, number>();

const NOW = Date.now();
const ago = (minutes: number): string => new Date(NOW - minutes * 60_000).toISOString();
const row = (n: number, over: Record<string, unknown>) => ({
  id: `A${n}`,
  ref: `^A${n}`,
  type: 'task',
  state: 'open',
  title: `Ask ${n}`,
  urgency: 1,
  waiting: 'owner',
  about: { kind: 'machine' },
  from: 'ferret-1',
  raisedBy: 'agent',
  at: ago(n * 7),
  ...over,
});

const OPEN = [
  row(1, {
    type: 'permission',
    title: 'Approve the spec: fast file listing on phone',
    summary: 'Adds a paged read; no new store.',
  }),
  row(2, { type: 'input', urgency: 3, title: 'Enter the 6-digit code GitHub just sent' }),
  row(3, { urgency: 3, title: 'The release login is full and no other login has the same model' }),
  row(4, { type: 'notice', urgency: 0, title: 'CI was red once; fixed by itself' }),
  row(5, { type: 'review', title: 'Look at the new Inbox and tell me if it works' }),
  row(6, { type: 'agenda', title: 'Ship the phone file listing this week?', summary: 'It is built and proven.' }),
  row(7, {
    type: 'agenda',
    title: 'Which login should the release use?',
    summary: 'The first has the most room left.',
  }),
];
const TOPICS = [
  row(40, { type: 'topic', title: 'Phone file speed', from: 'lead', at: ago(12) }),
  row(41, { type: 'topic', title: 'Release 5.0', from: 'lead', at: ago(600) }),
];
const CLOSED = [row(30, { state: 'answered', title: 'Spec approved', at: ago(90) })];
const ARCHIVED = [row(42, { type: 'topic', state: 'archived', title: 'Old login sweep', at: ago(300) })];

const pageOf = (rows: readonly unknown[]) => ({
  v: 1,
  entity: 'ask',
  rows,
  next: cut ? 'c1' : null,
  version: 1,
  indexedAt: ago(0),
});

/** Invented three-task day stop, only under ?money=1; the real renderer is mounted through the shell boundary. */
const moneyOn = params.get('money') === '1';
const moneyRow = row(8, {
  type: 'reply',
  title: '3 tasks stopped: day limit reached',
  from: undefined,
  raisedBy: 'daemon',
  urgency: 2,
  about: { kind: 'task', ref: 'F12' },
});
const moneyAsk = {
  ...moneyRow,
  version: 1,
  raiser: 'loops',
  raiseKey: 'loops.money:project-day:unfiled:invented',
  why: 'This project used $15.12 today. Its limit is $15.00 a day.',
  context: 'Work is kept in the pine, cedar and willow folders.',
};
const moneyValue: MoneyRecovery = {
  key: 'project-day:unfiled:invented',
  scope: 'project-day',
  sentence: moneyAsk.why,
  resetsAtMs: Date.parse('2026-12-25T08:00:00Z'),
  timeZone: 'America/Los_Angeles',
  setBy: 'project',
  runs: (
    [
      ['F12', 'Sort the pine ledger', 'pine'],
      ['F13', 'Check the cedar list', 'cedar'],
      ['F14', 'Finish the willow notes', 'willow'],
    ] as const
  ).map(([task, title, folder]): MoneyRecovery['runs'][number] => ({
    task,
    title,
    folder: `/work/${folder}`,
    generation: 1,
    state: 'held',
    sentence: moneyAsk.why,
    usedUsd: 15.12,
    limitUsd: 15,
    stoppedAt: NOW - 60_000,
    money: {
      task,
      generation: 1,
      version: 1,
      amountUsd: 3,
      leftUsd: 3,
      settingUsd: 3,
      sentence: 'The day limit has been raised.',
      allowAvailable: true,
    },
    hold: { ask: `loops.trip:${task}:g1:1` },
    continuation: { kind: 'hold', ask: `loops.trip:${task}:g1:1` },
    members: [{ id: `invented-${task}-builder`, name: 'Maple' }],
  })),
};

const specRun = moneyValue.runs[1];
const unreadRun = moneyValue.runs[2];
if (specRun !== undefined && specRun.money !== undefined)
  moneyValue.runs[1] = {
    ...specRun,
    recovery: 'spec',
    usedUsd: 1.12,
    limitUsd: 1,
    sentence: 'Used $1.12. The spec allows $1.00.',
    money: {
      ...specRun.money,
      amountUsd: 1,
      allowAvailable: false,
      refusal: { kind: 'needs-yes', scope: 'run', setBy: 'spec' },
    },
  };
if (unreadRun !== undefined)
  moneyValue.runs[2] = {
    ...unreadRun,
    state: 'unreadable',
    sentence: 'This task could not be read. Its work is kept.',
    money: undefined,
    hold: undefined,
    continuation: undefined,
    members: [],
  };

const answerFor = (route: string, query: Record<string, string> | undefined, id: string | undefined): unknown => {
  if (route === 'GET /v1/agenda/asks/:ask') return moneyAsk;
  if (route === 'GET /v1/agenda/asks/:ask/:child') return { ...pageOf([]), next: null };
  if (route === 'GET /v1/rounds/money-stops/:key') return moneyValue;
  if (route === 'GET /v1/projects') return [];
  if (route === 'GET /v1/ferrets') return [];
  if (route === 'GET /v1/topics/:id')
    return {
      id,
      agendas:
        id === 'A40'
          ? [
              { id: 'A1', state: 'open' },
              { id: 'A5', state: 'open' },
              { id: 'A6', state: 'open', waiting: 'owner', action: 'got-it' },
              { id: 'A7', state: 'open', waiting: 'owner', action: 'choice' },
            ]
          : [],
    };
  if (route === 'GET /v1/agendas/:id') {
    const seen = (reads.get(id ?? '') ?? 0) + 1;
    reads.set(id ?? '', seen);
    // A7's writer rewrites the round after the row was drawn when ?stale=1: the tap's read no longer says what was shown.
    if (id === 'A7')
      return {
        etag: stale && seen > 1 ? 'A7.v2' : 'A7.v1',
        action: { type: 'choice', recommended: stale && seen > 1 ? 'second' : 'first' },
      };
    return { etag: 'A6.v1', action: { type: 'got-it' } };
  }
  if (route === 'POST /v1/agendas/:id/answer') return { answered: true };
  if (route === 'GET /v1/audit') return { records: [], kept: [], keptTotal: 0, unreadable: 0 };
  if (route === 'GET /v1/search')
    return {
      hits: [
        {
          kind: 'ask',
          id: 'A1',
          ferret: 'ferret-1',
          title: 'Approve the spec',
          state: 'open',
          standing: 'open',
          match: { line: 'the spec for fast file listing' },
        },
      ],
      total: 1,
      indexed: { cards: 0, asks: 1 },
    };
  if (empty) return pageOf([]);
  if (query?.type === 'topic') return pageOf(query.state === 'archived' ? ARCHIVED : TOPICS);
  return pageOf(query?.state === 'answered,dismissed' ? CLOSED : moneyOn ? [...OPEN, moneyRow] : OPEN);
};

const client = {
  call: async (route: string, init?: { query?: Record<string, string>; params?: Record<string, string> }) =>
    answerFor(route, init?.query, init?.params?.id),
  conditional: async (route: string, _params: unknown, init?: { query?: Record<string, string> }) => ({
    status: 200,
    etag: `"${JSON.stringify(init?.query ?? {})}"`,
    body: answerFor(route, init?.query, undefined),
  }),
  subscribe: () => () => undefined,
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

function Scene() {
  const [opened, setOpened] = useState<string | undefined>(undefined);
  if (!moneyOn || opened === undefined)
    return (
      <PlacesPage
        onOpen={each => setOpened(each.id)}
        onOpenCard={() => undefined}
        onPlace={() => undefined}
        place={place}
        runtime={runtime}
      />
    );
  // Same shell renderer boundary and scrolling AskPage as the app; no replacement money sheet.
  const shell = {
    runtime: {
      surfaces: [{ id: 'loops', manifest: { ui: { renderers: [{ key: 'ask:loops' }] } } }],
      uiHidden: () => false,
      appHook: () => undefined,
      subscribe: () => () => undefined,
      version: () => 0,
      titleOf: () => 'Loops',
      blockedLine: () => undefined,
      waiting: () => false,
      connection: () => ({ kind: 'connected' }),
      reach: () => ({}),
      place: () => null,
      half: () => ({
        kind: 'ready',
        renderers: { 'ask:loops': loopsAskRenderer(client as unknown as Pick<PluginClient, 'call'>) },
      }),
    },
    views: { screens: new Map() },
    routes: { href: () => undefined },
    plan: { panels: () => [] },
  } as never;
  return (
    <RouterProvider shell={shell}>
      <main className="fy-main" style={{ height: '100dvh' }}>
        <AskPage ask={opened} onBack={() => setOpened(undefined)} runtime={runtime} />
      </main>
    </RouterProvider>
  );
}
const root = document.getElementById('root');
if (root !== null) createRoot(root).render(<Scene />);
