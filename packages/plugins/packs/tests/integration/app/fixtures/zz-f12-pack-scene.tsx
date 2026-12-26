/**
 * THROWAWAY (never merged), for the website: REAL Pack pieces over MADE-UP data (Kai, Mika, Nova, Rex; invented numbers).
 *   ?piece=routing   the real RoutingPromptCard ("How to pick a model") with TODAY's models
 *   ?piece=messages  the real "Who wrote to whom" section of the Pack page (MessagesSection), a lead and two helpers
 *   ?theme=studio-light|studio-dark   ?hide=1  hides two fixed lines (see the two rules below), for a second variant of the card
 */
import { ScreenHrefProvider } from '@ferretry/app';
import { endpointsClient } from '@ferretry/kernel/manifest';
import type { Instant } from '@ferretry/std';
import { createRoot } from 'react-dom/client';
import { DEFAULT_PACK_CONFIG, type PackFleetModel, type PackMessage, type PackMessages, PacksEndpoints, type PackView } from '../../../../contract/index.ts';
import { RoutingPromptCard } from '../../../../app/features/pack/routing-prompt-card.tsx';
import type { MachinePack } from '../../../../app/features/pack/use-machine-pack.ts';
import { MessagesSection } from '../../../../app/features/pack-messages/messages-section.tsx';
import { IDLE_ROUTING_API, OWNER_VIEW } from '../../../unit/support/pack.ts';

const params = new URLSearchParams(window.location.search);
{
  const name = params.get('theme') ?? 'studio-light';
  const root = document.documentElement;
  root.dataset.theme = name;
  root.dataset.style = 'studio';
  root.dataset.palette = 'studio';
  root.dataset.mode = name.endsWith('dark') ? 'dark' : 'light';
}
const piece = params.get('piece') ?? 'routing';
if (params.get('hide') === '1') {
  // TWO FIXED LINES of the real card, each hidden whole (nothing is rewritten): the one intro sentence that names Jev
  // (routing-prompt-card.tsx: "…Jev reads it once Jev is connected…"), and the "Models named" row under the box.
  const style = document.createElement('style');
  style.textContent =
    'body.f12 [data-routing-card] > div:first-child > p.text-faint { display: none !important; } body.f12 [data-model-mentions] { display: none !important; }';
  document.head.append(style);
  document.body.className += ' f12';
}

// ---- The routing prompt: today's models only
const model = (overrides: Partial<PackFleetModel> & Pick<PackFleetModel, 'id' | 'label'>): PackFleetModel => ({
  provider: 'anthropic',
  providerLabel: 'Anthropic',
  harness: 'claude-code',
  tier: 'balanced',
  efforts: [],
  runtimes: ['claude-main'],
  ...overrides,
});
const TODAY_MODELS: readonly PackFleetModel[] = [
  model({ id: 'claude-opus-5-6', label: 'Claude Opus 5.6', tier: 'best', efforts: ['low', 'high', 'max'] }),
  model({ id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5' }),
  model({ id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5', tier: 'fast' }),
  model({ provider: 'openai', providerLabel: 'OpenAI', harness: 'codex', id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol', tier: 'best', efforts: ['medium', 'high'], runtimes: ['codex-main'] }),
  model({ provider: 'zai', providerLabel: 'z.ai', id: 'glm-5.4', label: 'GLM-5.4', runtimes: ['glm-main'] }),
];
const PROMPT =
  'Planning, review and hard code → claude-opus-5-6. Everyday work → claude-sonnet-5-5. Chores → claude-haiku-5-5. A second opinion → gpt-6.2-sol. Cheap bulk work → glm-5.4.';
const PACK_VIEW: PackView = {
  ...OWNER_VIEW,
  config: { ...DEFAULT_PACK_CONFIG, enabled: true },
  models: TODAY_MODELS,
  routing: { text: PROMPT, source: 'file' },
};
const packState: MachinePack = {
  read: { kind: 'ready', view: PACK_VIEW },
  saveConfig: async () => ({ kind: 'applied' }),
  ...IDLE_ROUTING_API,
};

// ---- Who wrote to whom: kai (the lead) started mika and nova
const minutes = (m: number): Instant => new Date(Date.now() - m * 60_000).toISOString() as Instant;
const ferret = (id: string, name: string) => ({ kind: 'ferret' as const, id, name });
const sent = (n: number, ago: number, from: PackMessage['from'], toId: string, toName: string): PackMessage => ({
  id: `${toId}/m${n}`,
  at: minutes(ago),
  from,
  to: { id: toId, name: toName },
  outcome: 'delivered',
});
const messages: PackMessages = {
  root: { id: 'f-kai', name: 'kai' },
  at: minutes(0),
  members: [
    { id: 'f-kai', name: 'kai' },
    { id: 'f-mika', name: 'mika' },
    { id: 'f-nova', name: 'nova' },
  ],
  total: 5,
  messages: [
    sent(5, 2, ferret('f-nova', 'nova'), 'f-kai', 'kai'),
    sent(4, 5, ferret('f-kai', 'kai'), 'f-nova', 'nova'),
    sent(3, 6, ferret('f-mika', 'mika'), 'f-kai', 'kai'),
    sent(2, 14, ferret('f-kai', 'kai'), 'f-nova', 'nova'),
    sent(1, 15, ferret('f-kai', 'kai'), 'f-mika', 'mika'),
  ],
  ferretryTotal: 0,
  fromOutsideTotal: 0,
  unreadable: 0,
  notRead: 0,
};
// The Pack page's own client for this section (what the panel hands it), over a stand-in daemon that answers the one route it reads.
const panelClient = { daemon: 'laptop', call: async () => messages, subscribe: () => () => undefined };
const messagesApi = endpointsClient(PacksEndpoints, panelClient as never);
const href = (daemon: string, _plugin: string, _screen: string, p?: Readonly<Record<string, string>>) => `/d/${daemon}/ferrets/${p?.ferret ?? ''}/chat`;

createRoot(document.getElementById('root') as HTMLElement).render(
  <ScreenHrefProvider href={href}>
    <div data-shot="" style={{ background: 'var(--bg)', boxSizing: 'border-box', color: 'var(--fg)', width: '390px', padding: '16px 20px' }}>
      {piece === 'messages' ? (
        <MessagesSection api={messagesApi as never} live phone subject="f-kai" />
      ) : (
        <RoutingPromptCard daemon="laptop" state={packState} view={PACK_VIEW} />
      )}
    </div>
  </ScreenHrefProvider>,
);
