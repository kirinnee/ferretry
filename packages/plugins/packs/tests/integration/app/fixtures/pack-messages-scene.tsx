/**
 * The entry for "who wrote to whom": the REAL `MessagesSection` under the REAL stylesheet and design system, over a scripted
 * daemon that answers the pack's messages (invented names, no real data). The Pack page hosts it as one element.
 *
 *   ?theme=<family>-<mode>          the shell's own look (`studio-light`)
 *   ?style=paint&palette=watercolour&mode=light   one of the three axes by hand (the paint look)
 *   ?open=1                         the section is open (the choice is kept on this device, so it is written first)
 *   ?empty=1                        nobody has written to anyone yet
 *   ?many=1                         a long run: 120 messages between the five ferrets
 *   window.__calls                  every route the panel asked for, with its query
 */
import { endpointsClient, type PluginClient } from '@ferretry/kernel/manifest';
import { createRoot } from 'react-dom/client';
import '../../../../app/styles.css';
import { messagesOpenPreference } from '../../../../app/features/pack-messages/message-diagram.tsx';
import { MessagesSection } from '../../../../app/features/pack-messages/messages-section.tsx';
import { type PackMessage, PacksEndpoints } from '../../../../contract/index.ts';
import { mockupMessages } from '../../../unit/support/pack-fixtures.ts';

const params = new URLSearchParams(window.location.search);
const root = document.documentElement;
if (params.has('style')) {
  root.setAttribute('data-style', params.get('style') ?? 'studio');
  root.setAttribute('data-palette', params.get('palette') ?? 'studio');
  root.setAttribute('data-mode', params.get('mode') ?? 'light');
} else root.dataset.theme = params.get('theme') ?? 'studio-light';

declare global {
  interface Window {
    __calls: { route: string; query?: Record<string, string> | undefined }[];
  }
}
window.__calls = [];
if (params.get('open') === '1') messagesOpenPreference.write('open');

const longRun = (): PackMessage[] => {
  const ids = ['f-mara', 'f-tobi', 'f-ines', 'f-wren', 'f-odo'];
  const names = ['mara', 'tobi', 'ines', 'wren', 'odo'];
  const outcomes = ['delivered', 'delivered', 'delivered', 'waiting', 'unsure', 'not-delivered'] as const;
  return Array.from({ length: 120 }, (_, n) => {
    const from = n % 5;
    const to = (n * 3 + 1) % 5 === from ? (from + 2) % 5 : (n * 3 + 1) % 5;
    return {
      id: `${ids[to]}/m${n}`,
      at: new Date(Date.parse('2026-12-20T12:00:00.000Z') - (n + 1) * 70_000).toISOString() as PackMessage['at'],
      from: { kind: 'ferret' as const, id: ids[from] as string, name: names[from] as string },
      to: { id: ids[to] as string, name: names[to] as string },
      outcome: outcomes[n % outcomes.length] as PackMessage['outcome'],
    };
  });
};

const client = {
  call: async (route: string, init?: { query?: Record<string, string> }) => {
    window.__calls.push({ route, query: init?.query });
    if (route.endsWith('/pack/messages')) {
      const base = mockupMessages();
      if (params.get('empty') === '1') return { ...base, messages: [], total: 0 };
      if (params.get('many') === '1') {
        const messages = longRun();
        return { ...base, messages: messages.slice(0, 100), total: messages.length };
      }
      return base;
    }
    throw new Error(`nothing here: ${route}`);
  },
  subscribe: () => () => undefined,
} as unknown as PluginClient;

const api = endpointsClient(PacksEndpoints, client as never);
/** Under 560 px the section draws its list, as the Pack page does in a narrow column. */
const phone = window.innerWidth < 560;
createRoot(document.getElementById('root') as HTMLElement).render(
  <MessagesSection api={api} live phone={phone} subject="f-mara" />,
);
