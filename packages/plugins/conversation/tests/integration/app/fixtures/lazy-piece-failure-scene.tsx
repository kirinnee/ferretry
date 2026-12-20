/**
 * The browser entry for "a failed lazy piece never costs the reader the composer": the REAL `Composer` in the chat page's
 * own column structure (as `composer-send-scene.tsx`), with a screen-docked lazy piece whose chunk always fails to load, so
 * its failure card stands on the page exactly where the fork form's does. The draft store is the page's own (the browser's
 * local storage), so a real reload brings back whatever was saved. Fake data only; no network, no real daemon.
 *
 *   ?compact=1   the phone's composer
 */
import type { PluginClient } from '@ferretry/kernel/manifest';
import { createRoot } from 'react-dom/client';
import { ConversationClientProvider } from '../../../../app/client.ts';
import { Composer } from '../../../../app/composer/composer.tsx';
import { daemonConnection } from '../../../../app/composer/seam.ts';
import { lazyPiece } from '../../../../app/lazy-piece.tsx';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const compact = params.get('compact') === '1';

const client = { call: async () => ({}) } as unknown as PluginClient;
const daemon = daemonConnection('daemon-lazy-failure');
const api = { send: async () => ({ disposition: 'queued' }) as never };

const Failing = lazyPiece<object>(
  async () => {
    throw new Error('Failed to fetch dynamically imported module');
  },
  { what: 'the fork form', dock: 'screen', dismiss: () => () => undefined },
);

createRoot(document.getElementById('root') as HTMLElement).render(
  <ConversationClientProvider client={client}>
    <main
      className="flex h-full min-h-0 min-w-0 flex-col overflow-clip"
      data-session="zoe"
      style={{ position: 'fixed', inset: 0 }}
    >
      <header style={{ padding: '8px 12px', borderBottom: '1px solid var(--border)' }}>Fixture running · zoe</header>
      <div className="kt-chat-surface flex min-h-0 min-w-0 flex-1 flex-col" data-chat="" data-chat-width="balanced">
        <div className="fy-chat-log">
          <div className="fy-chat-log__messages" data-chat-messages="">
            <p style={{ padding: 16 }}>Fake conversation: the log fills what the composer leaves.</p>
          </div>
        </div>
        <div className="fy-chat-input" data-safe-bottom="" data-session-input="">
          <div className="fy-chat-input__column">
            <Composer api={api} compact={compact} daemon={daemon} ferretId="zoe" />
          </div>
        </div>
      </div>
      <Failing />
    </main>
  </ConversationClientProvider>,
);
