/**
 * The browser entry for "a fork form that fails to load costs the reader no control", in the chat page's own column
 * structure: a header with its controls and an Options menu (Options → Actions → "Fork into a new ferret…", the row the REAL
 * `ForkRowPanel` offers, drawn on the page's floating surface as the real menu does), the phone's tabs (Chat, Files,
 * Terminal; the chat stays mounted behind another tab with `display: none`, the way the workspace keeps it), a log, and the
 * REAL `Composer` under the REAL `LazyNoticeHost` the chat page draws above it. The fork dialog's chunk always fails to
 * load. The Options row says its failure in the menu's toast (a copy of core's `ActionToast` markup and its `.fy-action-toast` placement: a plugin's tests reach core only
 * through its contract, so the real one cannot be imported here; core's own tests hold the real one), handed to the row as
 * `notify` the way the header's Actions panel hands it. A message's "Fork from here…"
 * (the button in the log) opens the real `LazyForkDialog`, which draws its failure in the chat's notice row. The Terminal
 * tab has a key bar at the bottom of its panel. The draft store is the page's own (the browser's local storage), so a real
 * reload brings back whatever was saved. Fake data only; no network, no real daemon.
 *
 *   ?compact=1   the phone's composer
 *   ?tab=files   the phone's Files tab is the one on screen first (`?tab=terminal` the Terminal tab)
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

const client = { call: async () => ({}) } as unknown as PluginClient;
const daemon = daemonConnection('daemon-lazy-failure');
const api = { send: async () => ({ disposition: 'queued' }) as never };

LazyForkDialog.swapLoader(async () => {
  throw new Error('Failed to fetch dynamically imported module');
});

/** Options → Actions → the rows the slot's panels offer: the REAL fork row's `run` is what a click on it calls. */
function Options({ notify }: { readonly notify: (sentence: string) => void }) {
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
      <ForkRowPanel {...({ canControl: true, ferret: 'zoe', name: 'Zoe', offer, notify } as unknown as PanelProps)} />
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

/** Core's toast, as drawn: centred above the composer (bottom 96 px + the safe inset), a live region, a ✕ that dismisses. */
function Toast({ notice, onDismiss }: { readonly notice: string | null; readonly onDismiss: () => void }) {
  return (
    <div
      className={notice === null ? 'sr-only' : 'kt-panel'}
      data-action-toast=""
      style={
        notice === null
          ? undefined
          : {
              position: 'fixed',
              zIndex: 40,
              bottom: 'calc(96px + var(--safe-bottom, 0px))',
              left: '50%',
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              width: 'max-content',
              maxWidth: 'calc(100vw - 32px)',
              padding: '8px 8px 8px 12px',
              border: '1px solid var(--border-strong)',
              background: 'var(--surface)',
              transform: 'translateX(-50%)',
            }
      }
    >
      <p role="status" style={{ margin: 0 }}>
        {notice ?? ''}
      </p>
      {notice === null ? null : (
        <button
          aria-label="Dismiss"
          className="kt-btn"
          onClick={onDismiss}
          style={{ width: 44, height: 44 }}
          type="button"
        >
          ✕
        </button>
      )}
    </div>
  );
}

type Tab = 'chat' | 'files' | 'terminal';
const firstTab: Tab = params.get('tab') === 'files' ? 'files' : params.get('tab') === 'terminal' ? 'terminal' : 'chat';

function Scene() {
  const [tab, setTab] = useState<Tab>(firstTab);
  const [toast, setToast] = useState<string | null>(null);
  const [forking, setForking] = useState(false);
  return (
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
          <Options notify={setToast} />
        </header>
        <Toast notice={toast} onDismiss={() => setToast(null)} />
        <nav style={{ display: 'flex', gap: 8, padding: '4px 12px' }}>
          {(['chat', 'files', 'terminal'] as const).map(name => (
            <button className="kt-btn" data-tab={name} key={name} onClick={() => setTab(name)} type="button">
              {name}
            </button>
          ))}
        </nav>
        {tab === 'files' ? (
          <section className="flex min-h-0 min-w-0 flex-1 flex-col" data-files-panel="">
            <p style={{ padding: 16 }}>Fake files panel.</p>
            <button className="kt-btn" data-files-control="" type="button">
              A control inside Files
            </button>
          </section>
        ) : null}
        {tab === 'terminal' ? (
          <section className="flex min-h-0 min-w-0 flex-1 flex-col" data-terminal-panel="">
            <pre style={{ flex: 1, padding: 16 }}>$ fake terminal</pre>
            <div data-terminal-keys="" style={{ display: 'flex', gap: 8, padding: 8 }}>
              {['Esc', 'Tab', 'Ctrl', 'Up', 'Down'].map(key => (
                <button className="kt-btn" data-terminal-key={key} key={key} type="button">
                  {key}
                </button>
              ))}
            </div>
          </section>
        ) : null}
        <div
          className="flex min-h-0 min-w-0 flex-1 flex-col"
          data-phone-chat=""
          style={tab === 'chat' ? undefined : { display: 'none' }}
        >
          <div className="kt-chat-surface flex min-h-0 min-w-0 flex-1 flex-col" data-chat="" data-chat-width="balanced">
            <div className="fy-chat-log">
              <div className="fy-chat-log__messages" data-chat-messages="">
                <p style={{ padding: 16 }}>Fake conversation: the log fills what the composer leaves.</p>
                <p style={{ padding: 16 }}>
                  <button className="kt-btn" data-log-control="" type="button">
                    A control inside the log
                  </button>{' '}
                  <button className="kt-btn" data-message-fork="" onClick={() => setForking(true)} type="button">
                    Fork from here…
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
        {forking ? <LazyForkDialog ferret="zoe" onClose={() => setForking(false)} /> : null}
      </main>
    </ConversationClientProvider>
  );
}

createRoot(document.getElementById('root') as HTMLElement).render(<Scene />);
