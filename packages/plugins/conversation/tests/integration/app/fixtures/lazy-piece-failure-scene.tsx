/**
 * The browser entry for "a fork form that fails to load costs the reader no control", in the chat page's own column
 * structure: a header with its controls and an Options menu (Options → Actions → "Fork into a new ferret…", the row the REAL
 * `ForkRowPanel` offers, drawn on the page's floating surface as the real menu does), a log, and the REAL `Composer` under
 * the REAL `LazyNoticeHost` the chat page draws above it. The fork dialog's chunk always fails to load, so the real
 * `LazyForkDialog` draws its failure the way it does in the chat. The draft store is the page's own (the browser's local
 * storage), so a real reload brings back whatever was saved. Fake data only; no network, no real daemon.
 *
 *   ?compact=1   the phone's composer
 *   ?tab=files   the phone's Files tab is the one on screen: the chat stays mounted behind it with `display: none`, the way
 *                the workspace keeps it (ferret-workspace.tsx), and the header and Options stay where they are
 */
import type { ActionsRowOffer } from '@ferretry/core-ferrets/contract';
import { FloatingHost } from '@ferretry/app/ui';
import type { PanelProps, PluginClient } from '@ferretry/kernel/manifest';
import { useCallback, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ConversationClientProvider } from '../../../../app/client.ts';
import { Composer } from '../../../../app/composer/composer.tsx';
import { daemonConnection } from '../../../../app/composer/seam.ts';
import { LazyForkDialog } from '../../../../app/fork/fork-control.ts';
import { LazyNoticeHost } from '../../../../app/lazy-notice-host.tsx';
import { ForkRowPanel } from '../../../../app/slots/fork-row-panel.tsx';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const compact = params.get('compact') === '1';
const onFiles = params.get('tab') === 'files';

const client = { call: async () => ({}) } as unknown as PluginClient;
const daemon = daemonConnection('daemon-lazy-failure');
const api = { send: async () => ({ disposition: 'queued' }) as never };

LazyForkDialog.swapLoader(async () => {
  throw new Error('Failed to fetch dynamically imported module');
});

/** Options → Actions → the rows the slot's panels offer: the REAL fork row's `run` is what a click on it calls. */
function Options() {
  const [open, setOpen] = useState<'closed' | 'options' | 'actions'>('closed');
  const [rows, setRows] = useState<Readonly<Record<string, ActionsRowOffer>>>({});
  const offer = useCallback((id: string, row: ActionsRowOffer | null) => {
    setRows(current => {
      const { [id]: _gone, ...rest } = current;
      return row === null ? rest : { ...rest, [id]: row };
    });
  }, []);
  return (
    <FloatingHost dismiss={() => setOpen('closed')} element={document.body} open={open !== 'closed'}>
      <ForkRowPanel {...({ canControl: true, ferret: 'zoe', name: 'Zoe', offer } as unknown as PanelProps)} />
      <button
        aria-expanded={open !== 'closed'}
        className="kt-btn"
        data-header-control="options"
        onClick={() => setOpen(open === 'closed' ? 'options' : 'closed')}
        type="button"
      >
        Options
      </button>
      {open === 'closed' ? null : (
        <div
          data-menu=""
          role="menu"
          style={{ position: 'absolute', right: 8, top: 52, zIndex: 20, background: 'var(--surface)', padding: 8 }}
        >
          <button
            className="kt-btn"
            data-menu-actions=""
            onClick={() => setOpen('actions')}
            role="menuitem"
            type="button"
          >
            Actions
          </button>
          {open === 'actions'
            ? Object.values(rows).map(row => (
                <button
                  className="kt-btn"
                  data-menu-row={row.id}
                  key={row.id}
                  onClick={() => {
                    setOpen('closed');
                    void row.run();
                  }}
                  role="menuitem"
                  type="button"
                >
                  {row.label}
                </button>
              ))
            : null}
        </div>
      )}
    </FloatingHost>
  );
}

createRoot(document.getElementById('root') as HTMLElement).render(
  <ConversationClientProvider client={client}>
    <main
      className="flex h-full min-h-0 min-w-0 flex-col overflow-clip"
      data-session="zoe"
      style={{ position: 'fixed', inset: 0 }}
    >
      <header
        style={{
          display: 'flex',
          gap: 8,
          justifyContent: 'space-between',
          padding: '8px 12px',
          borderBottom: '1px solid var(--border)',
        }}
      >
        <button className="kt-btn" data-header-control="back" type="button">
          Back
        </button>
        <span>Fixture running · zoe</span>
        <button className="kt-btn" data-header-control="search" type="button">
          Search
        </button>
        <Options />
      </header>
      {onFiles ? (
        <section className="flex min-h-0 min-w-0 flex-1 flex-col" data-files-panel="">
          <p style={{ padding: 16 }}>Fake files panel.</p>
          <button className="kt-btn" data-files-control="" type="button">
            A control inside Files
          </button>
        </section>
      ) : null}
      <div
        className="flex min-h-0 min-w-0 flex-1 flex-col"
        data-phone-chat=""
        style={onFiles ? { display: 'none' } : undefined}
      >
        <div className="kt-chat-surface flex min-h-0 min-w-0 flex-1 flex-col" data-chat="" data-chat-width="balanced">
          <div className="fy-chat-log">
            <div className="fy-chat-log__messages" data-chat-messages="">
              <p style={{ padding: 16 }}>Fake conversation: the log fills what the composer leaves.</p>
              <p style={{ padding: 16 }}>
                <button className="kt-btn" data-log-control="" type="button">
                  A control inside the log
                </button>
              </p>
            </div>
          </div>
          <div className="fy-chat-input" data-safe-bottom="" data-session-input="">
            <div className="fy-chat-input__column">
              <LazyNoticeHost ferret="zoe" />
              <Composer api={api} compact={compact} daemon={daemon} ferretId="zoe" />
            </div>
          </div>
        </div>
      </div>
    </main>
  </ConversationClientProvider>,
);
