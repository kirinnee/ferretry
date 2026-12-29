/** THROWAWAY (never merged): the real Composer in the chat column, over a fake daemon that answers the # and ~ catalogs. Fake names only. */
import type { PluginClient } from '@ferretry/kernel/manifest';
import { createRoot } from 'react-dom/client';
import { ConversationClientProvider } from '../../../../app/client.ts';
import { Composer } from '../../../../app/composer/composer.tsx';
import { DaemonDraftStore, type DraftStorage } from '../../../../app/composer/drafts.ts';
import { daemonConnection } from '../../../../app/composer/seam.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const compact = params.get('compact') === '1';
class MemoryStorage implements DraftStorage {
  readonly values = new Map<string, string>();
  getItem(key: string): string | null { return this.values.get(key) ?? null; }
  setItem(key: string, value: string): void { this.values.set(key, value); }
}
const CATALOGS: Record<string, { token: string; label: string; detail?: string; closed?: true }[]> = {
  '#': [
    { token: 'A12', label: 'Harbour timetable', detail: 'open' },
    { token: 'A31', label: 'Harvest plan for the north field', detail: 'open' },
    { token: 'A9', label: 'Harbour crane inspection', detail: 'waiting' },
  ],
  '+': [
    { token: 'harbour', label: 'Harbour works', detail: 'project' },
    { token: 'harvest', label: 'Harvest planner', detail: 'project' },
  ],
  '%terminal': [{ token: 'harbour-shell', label: 'harbour-shell', detail: 'terminal' }],
  '%browser': [{ token: 'harbour-docs', label: 'Harbour docs', detail: 'page' }],
  '%phone': [{ token: 'har-phone', label: 'Hari’s phone', detail: 'phone' }],
  '~': [
    { token: 'L4', label: 'Nightly sweep', detail: 'on' },
    { token: 'L7', label: 'Nightly backup check', detail: 'paused' },
    { token: 'L2', label: 'Night shift handover', detail: 'on' },
  ],
};
const client = {
  call: async (route: string, init?: { params?: { ferretId?: string }; query?: { prefix?: string; q?: string } }) => {
    if (route === 'GET /v1/ferrets/:ferretId/references') {
      const prefix = init?.query?.prefix ?? '';
      return { ferret: init?.params?.ferretId, prefix, provided: CATALOGS[prefix] !== undefined, entries: CATALOGS[prefix] ?? [] };
    }
    return {};
  },
} as unknown as PluginClient;
createRoot(document.getElementById('root') as HTMLElement).render(
  <ConversationClientProvider client={client}>
    <main className="flex h-full min-h-0 min-w-0 flex-col overflow-clip" style={{ position: 'fixed', inset: 0 }}>
      <header style={{ padding: '8px 12px', borderBottom: '1px solid var(--border)' }}>Fixture running · zoe</header>
      <div className="kt-chat-surface flex min-h-0 min-w-0 flex-1 flex-col" data-chat="" data-chat-width="balanced">
        <div className="fy-chat-log"><div className="fy-chat-log__messages" data-chat-messages=""><p style={{ padding: 16 }}>Fake conversation.</p></div></div>
        <div className="fy-chat-input" data-safe-bottom="" data-session-input="">
          <div className="fy-chat-input__column">
            <Composer api={{ send: async () => ({ disposition: 'queued' }) as never }} compact={compact} daemon={daemonConnection('daemon-look')} draftStore={new DaemonDraftStore(new MemoryStorage())} ferretId="zoe" />
          </div>
        </div>
      </div>
    </main>
  </ConversationClientProvider>,
);
