/**
 * THROWAWAY (never merged), for the website: the REAL Pack panel tree (the tree canvas: "You are here", two helpers under it) over a
 * scripted machine and MADE-UP data: a lead ferret kai that started mika and nova. No daemon, no real ferret.
 * ONE moment (the same as kai's chat): mika's tests are in, kai asked nova to review them, nova is reviewing, kai waits for that review.
 *   kai   (the lead)   claude-opus-5-6   Waiting   "Waiting for Nova’s review."
 *   nova  (the reviewer) claude-opus-5-6  Working   "Reviewing Mika’s tests."
 *   mika  (the tests)  gpt-6.2-sol        Waiting   "Tests are in, 14 pass."
 * (The card's own words are Working / Waiting / Needs you / Ended: a helper that finished its ask and waits for the next one is Waiting.)
 *   ?theme=studio-light|studio-dark
 */
import { ScreenHrefProvider } from '@ferretry/app';
import type { Instant } from '@ferretry/std';
import { createRoot } from 'react-dom/client';
import type { PackEvents, PackMessage, PackMessages, PackRow, PackSelfRow, PackTable } from '../../../../contract/index.ts';
import { createPanel } from '../../../../app/views/pack-panel.tsx';

const params = new URLSearchParams(window.location.search);
const theme = params.get('theme') ?? 'studio-light';
const html = document.documentElement;
html.dataset.style = 'studio';
html.dataset.palette = 'studio';
html.dataset.mode = theme.endsWith('dark') ? 'dark' : 'light';
html.dataset.theme = theme;
document.body.style.margin = '0';
const grow = document.createElement('style');
grow.textContent = 'html, body, #root { height: auto !important; overflow: visible !important; min-height: 0 !important; }';
document.head.append(grow);

const minutes = (m: number): Instant => new Date(Date.now() - m * 60_000).toISOString() as Instant;

const KAI: PackSelfRow = {
  id: 'f-kai',
  name: 'kai',
  depth: 0,
  model: 'claude-opus-5-6',
  state: 'waiting',
  ferretState: 'idle',
  spend: { inputTokens: 3_900_000, outputTokens: 61_000, cachedInputTokens: 3_100_000, turns: 12, costUsd: 3.42 },
  context: { percent: 46, basis: 'now' },
  last: { at: minutes(1), source: 'note', text: 'Waiting for Nova’s review.' },
};
const MIKA: PackRow = {
  id: 'f-mika',
  name: 'mika',
  parent: 'f-kai',
  depth: 1,
  model: 'gpt-6.2-sol',
  state: 'waiting',
  ferretState: 'idle',
  spend: { inputTokens: 1_700_000, outputTokens: 38_000, cachedInputTokens: 1_200_000, turns: 7, costUsd: 1.18 },
  context: { percent: 31, basis: 'now' },
  last: { at: minutes(6), source: 'message', text: 'Tests are in, 14 pass.' },
};
const NOVA: PackRow = {
  id: 'f-nova',
  name: 'nova',
  parent: 'f-kai',
  depth: 1,
  model: 'claude-opus-5-6',
  state: 'running',
  ferretState: 'working',
  spend: { inputTokens: 940_000, outputTokens: 17_000, cachedInputTokens: 700_000, turns: 5, costUsd: 0.64 },
  context: { percent: 22, basis: 'now' },
  last: { at: minutes(1), source: 'note', text: 'Reviewing Mika’s tests.' },
};
const table: PackTable = {
  root: { id: 'f-kai', name: 'kai' },
  at: minutes(0),
  endedWindowMs: 7_200_000,
  self: KAI,
  rows: [MIKA, NOVA],
};
const events = {
  root: table.root,
  at: table.at,
  total: 2,
  status: [],
  statusTotal: 0,
  events: [
    { at: minutes(14), ferret: 'f-nova', kind: 'started', text: 'kai started nova' },
    { at: minutes(15), ferret: 'f-mika', kind: 'started', text: 'kai started mika' },
  ],
} as unknown as PackEvents;

// The three messages of this moment (the same ones kai's chat shows): kai → mika, mika → kai, kai → nova.
const today = new Date();
const at = (h: number, m: number, s: number): Instant => {
  const d = new Date(today.getFullYear(), today.getMonth(), today.getDate(), h, m, s);
  return d.toISOString() as Instant;
};
const ferret = (id: string, name: string) => ({ kind: 'ferret' as const, id, name });
const sent = (n: number, when: Instant, from: PackMessage['from'], toId: string, toName: string): PackMessage => ({
  id: `${toId}/m${n}`,
  at: when,
  from,
  to: { id: toId, name: toName },
  outcome: 'delivered',
});
const messages: PackMessages = {
  root: table.root,
  at: minutes(0),
  members: [
    { id: 'f-kai', name: 'kai' },
    { id: 'f-mika', name: 'mika' },
    { id: 'f-nova', name: 'nova' },
  ],
  total: 3,
  messages: [
    sent(2, at(10, 9, 30), ferret('f-kai', 'kai'), 'f-nova', 'nova'),
    sent(1, at(10, 9, 20), ferret('f-mika', 'mika'), 'f-kai', 'kai'),
    sent(1, at(10, 2, 0), ferret('f-kai', 'kai'), 'f-mika', 'mika'),
  ],
  ferretryTotal: 0,
  fromOutsideTotal: 0,
  unreadable: 0,
  notRead: 0,
};

const client = {
  daemon: 'laptop',
  call: async (route: string) =>
    route.endsWith('/pack/events') ? events : route.endsWith('/pack/messages') ? messages : table,
  subscribe: () => () => undefined,
};
const Panel = createPanel(client as never) as unknown as React.ComponentType<{ subject?: string }>;
const href = (daemon: string, _plugin: string, _screen: string, p?: Readonly<Record<string, string>>) =>
  `/d/${daemon}/ferrets/${p?.ferret ?? ''}/chat`;
createRoot(document.getElementById('root') as HTMLElement).render(
  <ScreenHrefProvider href={href}>
    <div data-pack-scene="" style={{ background: 'var(--bg)', color: 'var(--fg)', width: '100%', minHeight: 200 }}>
      <Panel subject="f-kai" />
    </div>
  </ScreenHrefProvider>,
);
