/**
 * THROWAWAY (never merged), for the website: the REAL "Who wrote to whom" section of the Pack page (MessagesSection) on a phone,
 * over MADE-UP data: kai (the lead) started mika and nova. It lists the SAME three messages and times as kai's chat:
 *   kai → mika 10:02 · mika → kai 10:09 · kai → nova 10:09   (nova has not answered yet)
 *   ?theme=studio-light|studio-dark
 */
import { ScreenHrefProvider } from '@ferretry/app';
import { endpointsClient } from '@ferretry/kernel/manifest';
import type { Instant } from '@ferretry/std';
import { createRoot } from 'react-dom/client';
import { type PackMessage, type PackMessages, PacksEndpoints } from '../../../../contract/index.ts';
import { MessagesSection } from '../../../../app/features/pack-messages/messages-section.tsx';

const params = new URLSearchParams(window.location.search);
{
  const name = params.get('theme') ?? 'studio-light';
  const root = document.documentElement;
  root.dataset.theme = name;
  root.dataset.style = 'studio';
  root.dataset.palette = 'studio';
  root.dataset.mode = name.endsWith('dark') ? 'dark' : 'light';
}

// The section prints a bare time ("10:02") for a message of TODAY and a date for any other day, so the three messages are
// dated today at the story's times (the day itself is not printed).
const today = new Date();
const at = (hour: number, minute: number, second: number): Instant => {
  const d = new Date(today.getFullYear(), today.getMonth(), today.getDate(), hour, minute, second);
  return d.toISOString() as Instant;
};
const minutes = (m: number): Instant => new Date(Date.now() - m * 60_000).toISOString() as Instant;
const ferret = (id: string, name: string) => ({ kind: 'ferret' as const, id, name });
const sent = (n: number, when: Instant, from: PackMessage['from'], toId: string, toName: string): PackMessage => ({
  id: `${toId}/m${n}`,
  at: when,
  from,
  to: { id: toId, name: toName },
  outcome: 'delivered',
});
/** Newest first, the order the daemon sends. */
const messages: PackMessages = {
  root: { id: 'f-kai', name: 'kai' },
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
// The Pack page's own client for this section (what the panel hands it), over a stand-in daemon that answers the one route it reads.
const panelClient = { daemon: 'laptop', call: async () => messages, subscribe: () => () => undefined };
const messagesApi = endpointsClient(PacksEndpoints, panelClient as never);
const href = (daemon: string, _plugin: string, _screen: string, p?: Readonly<Record<string, string>>) => `/d/${daemon}/ferrets/${p?.ferret ?? ''}/chat`;

createRoot(document.getElementById('root') as HTMLElement).render(
  <ScreenHrefProvider href={href}>
    <div data-shot="" style={{ background: 'var(--bg)', boxSizing: 'border-box', color: 'var(--fg)', width: '390px', padding: '16px 20px' }}>
      <MessagesSection api={messagesApi as never} live phone subject="f-kai" />
    </div>
  </ScreenHrefProvider>,
);
