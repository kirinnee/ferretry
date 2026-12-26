/** THROWAWAY (website pictures, ROUND 5): segment 3, "On a bad connection". The REAL chat on a phone: the REAL Composer under the REAL device
 * outbox (`SendOutboxProvider`), and the REAL Transcript over the REAL ledger placement, fed by the REAL `joinOutbox` — with a machine that
 * cannot be dialled (a request that never reached it). Nothing here reads a network: the conversation log holds typed made-up rows, the
 * machine's answer is one stand-in function, and no daemon runs. `window.__line(true)` is the line coming back (the outbox then tries again). */
import type { ReactNode } from 'react';
import { useMemo, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { ConversationClientProvider } from '../../../../app/client.ts';
import { conversationEntries, type ChatLogRow } from '../../../../app/chat/conversation-rows.ts';
import { placeLedgerRows } from '../../../../app/chat/ledger-placement.ts';
import { Transcript } from '../../../../app/chat/transcript.tsx';
import { Composer } from '../../../../app/composer/composer.tsx';
import { DaemonDraftStore, type DraftStorage } from '../../../../app/composer/drafts.ts';
import { daemonConnection } from '../../../../app/composer/seam.ts';
import { MemoryOutboxBackend } from '../../../../app/composer/send-outbox.ts';
import { createDaemonOutbox, SendOutboxProvider } from '../../../../app/composer/send-outbox-wiring.ts';
import { joinOutbox } from '../../../../app/queue/send-queue.ts';
import { timedRow } from '../../../support/chat-log-rows.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const DAEMON = 'daemon-site';
const FERRET = 'kai4x9-2b7e5c1a';
const daemon = daemonConnection(DAEMON);

// one made-up story, Thursday Oct 29 (the same fix as the terminal picture of this segment); times are the browser's own
const T0 = Date.parse('2026-10-29T14:02:00.000Z');
const MIN = 60_000;
const LOG: readonly ChatLogRow[] = [
  timedRow(1, 'user', 'The login form lets people submit an empty email. Can you fix it?', T0),
  timedRow(2, 'assistant-text', 'Found it: the check runs after the request is sent. I will move it before.', T0 + 4 * MIN),
  timedRow(3, 'assistant-text', 'Done. An empty email now shows the error and sends nothing.', T0 + 9 * MIN),
];

class MemoryStorage implements DraftStorage {
  readonly values = new Map<string, string>();
  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }
}

const line = { up: false };
/** This device's outbox for the machine, as the app builds it (a Map behind it here, not IndexedDB). The retry is moved out past the
 * shot: nothing of it is on screen, and a retry would turn the row to "Sending" for a moment. */
const daemonOutbox = createDaemonOutbox({
  daemonId: DAEMON,
  backend: new MemoryOutboxBackend(),
  now: () => Date.parse('2026-10-29T14:12:00.000Z'),
  setTimer: (run, ms) => setTimeout(run, Math.max(ms, 15_000)),
  clearTimer: handle => clearTimeout(handle as ReturnType<typeof setTimeout>),
});
(window as unknown as { __line: (up: boolean) => void }).__line = up => {
  line.up = up;
  void daemonOutbox.outbox.drainDaemon(DAEMON);
};
/** The machine's sender. While the line is down a request never reaches it, which is the failure `send-outbox.ts` knows as "no connection". */
const machine = {
  send: async (): Promise<unknown> => {
    if (!line.up) throw new TypeError('Failed to fetch');
    return { disposition: 'delivered' };
  },
  upload: async (): Promise<string> => {
    throw new TypeError('Failed to fetch');
  },
};
const client = { call: async () => ({}) } as unknown as PluginClient;
const store = new DaemonDraftStore(new MemoryStorage());
const NONE: readonly never[] = [];

/** The real message list: the log's rows with this device's unsent messages joined in, placed as the chat places them. */
function Chat() {
  const entries = useMemo(() => conversationEntries(LOG), []);
  const outbox = daemonOutbox.outbox;
  const shown = useSyncExternalStore(outbox.subscribe, outbox.shown, outbox.shown);
  const mine = useMemo(() => shown.filter(entry => entry.daemonId === DAEMON && entry.ferretId === FERRET), [shown]);
  const placed = useMemo(() => placeLedgerRows(entries, joinOutbox(NONE, mine, new Set<string>())), [entries, mine]);
  return <Transcript agentName="Kai" daemonId={DAEMON} entries={placed} sessionId={FERRET} />;
}

const style = document.createElement('style');
// the chat fills a phone screen; the picture keeps 12 px of the page's own colour above the log and under the composer
style.textContent =
  'html,body,#root{height:100%;margin:0}[data-piece]{box-sizing:border-box;display:flex;flex-direction:column;inset:0;min-height:0;padding:12px 0;position:fixed}' +
  '.r5-log{display:flex;flex:1 1 auto;flex-direction:column;min-height:0}.r5-log .fy-transcript-shell{box-sizing:border-box;flex:1 1 auto;margin:0 auto;max-width:760px;min-height:0;padding:0 16px;width:100%}';
document.head.append(style);

const root = document.getElementById('root');
if (root === null) throw new Error('no #root');
const column: ReactNode = (
  <>
    <div className="r5-log">
      <Chat />
    </div>
    <div className="fy-chat-input" data-safe-bottom="" data-session-input="">
      <div className="fy-chat-input__column">
        <Composer api={machine} compact daemon={daemon} draftStore={store} ferretId={FERRET} />
      </div>
    </div>
  </>
);
createRoot(root).render(
  <ConversationClientProvider client={client}>
    <SendOutboxProvider daemonId={DAEMON} outbox={daemonOutbox} sender={machine}>
      <div className="kt-chat-surface" data-chat="" data-chat-width="balanced" data-piece="">
        {column}
      </div>
    </SendOutboxProvider>
  </ConversationClientProvider>,
);
