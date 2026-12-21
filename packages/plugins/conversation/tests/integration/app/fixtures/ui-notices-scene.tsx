/**
 * The browser entry for the ferret page's "quiet chrome" (owner bugs of the 5.0 preview, 2026-12-20): the REAL `SessionChatPage`: its transcript, composer, notice
 * and the chat's own column structure (`.kt-chat-surface` > `.fy-chat-log` > `.fy-chat-input`). The composer's tools (attach, mic, the model chips) are stand-ins in their real markup, as in
 * `composer-status-scene.tsx`. Everything on screen is fake data; no daemon.
 *
 *   ?theme=<palette>-<mode>
 *   ?style=<look family>   (the phone's layout follows the window)
 *   ?texture=on    Settings › Appearance › Background texture on (the shell sets it; off when absent)
 *   ?notice=0|1     the unprovable-transcript notice above the log (with a read failure inside it)
 *   ?panel=1        INSTEAD of the chat: a results table in a design-system panel on the bare page — a reading surface that is not the chat
 *                   (the Insights aggregate table was the one the owner's reviewer saw the texture through under Glass)
 */

import { WithSlotPanels } from '@ferretry/app/testing/settings-shell';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { Brain, Zap } from 'lucide-react';
import type { ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { ConversationClientProvider } from '../../../../app/client.ts';
import { SessionChatPage } from '../../../../app/chat/session-chat-page.tsx';
import type { TranscriptEntry } from '../../../../app/chat/transcript-entries.ts';
import { ComposerAttachPanel } from '../../../../app/composer/composer-attach.tsx';
import { ferretView } from '../../../support/app/ferret-view.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
// `?style=briefing` puts a look family over the palette: Briefing's focus token draws a 6px inset band, the case the owner saw.
const texture = params.get('texture');
if (texture === 'on') document.documentElement.dataset.texture = 'on';
const style = params.get('style');
if (style !== null) document.documentElement.dataset.style = style;

const client = { call: async () => ({}) } as unknown as PluginClient;

const entries: readonly TranscriptEntry[] = Array.from(
  { length: 24 },
  (_, index): TranscriptEntry => ({
    id: `m${String(index)}`,
    kind: index % 2 === 0 ? 'user' : 'assistant',
    text: `${index % 2 === 0 ? 'Question' : 'Answer'} ${String(index)}: a line long enough to wrap on a phone screen and fill the log.`,
  }),
);

const chip = (key: string, text: string, icon?: ReactNode) => (
  <button
    aria-label={`Change the ${key}`}
    className="kt-btn fy-runtime-chip !w-auto inline-flex min-w-0 items-center justify-center gap-1 px-1 py-1 text-meta"
    data-runtime-chip={key}
    type="button"
  >
    {icon}
    <span>{text}</span>
  </button>
);

const slots = {
  'composer.tools': [
    { plugin: 'conversation', id: 'attachments', view: () => <ComposerAttachPanel /> },
    {
      plugin: 'runtimes',
      id: 'runtime-picker',
      view: () => (
        <div className="fy-runtime-picker shrink-0" data-runtime-picker="zoe">
          {chip('model', 'Opus 5.5')}
          {chip('effort', 'high', <Brain aria-hidden="true" className="shrink-0" size={12} />)}
          {chip('speed', 'Normal', <Zap aria-hidden="true" className="shrink-0" size={12} />)}
        </div>
      ),
    },
  ],
};

const session = ferretView('zoe', { config: { teammate: 'zoe' } });
const notice = params.get('notice') === '1';

const resultsPanel = (
  <main data-reading-panel style={{ position: 'fixed', inset: '48px 32px' }}>
    <section className="kt-panel" style={{ minHeight: 320, padding: 16 }}>
      <table style={{ width: '100%' }}>
        <thead>
          <tr>
            <th align="left">Model</th>
            <th align="right">Turns</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Opus 5.5</td>
            <td align="right">412</td>
          </tr>
          <tr>
            <td>Sonnet 5.5</td>
            <td align="right">1,208</td>
          </tr>
        </tbody>
      </table>
    </section>
  </main>
);

createRoot(document.getElementById('root') as HTMLElement).render(
  params.get('panel') === '1' ? (
    resultsPanel
  ) : (
    <ConversationClientProvider client={client}>
      <main
        className="flex h-full min-h-0 min-w-0 flex-col overflow-clip"
        data-session="zoe"
        // A desktop's pane sits inside the page with an edge of bare page around it (the empty chrome the texture may show on); a phone's chat is full-bleed.
        style={{
          position: 'fixed',
          inset: window.innerWidth < 768 ? 0 : '0 64px',
          ...(window.innerWidth < 768 ? {} : { background: 'var(--fy-surface)' }),
        }}
      >
        <WithSlotPanels slots={slots}>
          <SessionChatPage
            client={client}
            compact={window.innerWidth < 768}
            daemonId="ws"
            entries={entries}
            onRefresh={() => undefined}
            session={session}
            {...(notice
              ? { refreshError: 'Conversation issue: the daemon did not answer.', transcriptUnbound: true }
              : {})}
          />
        </WithSlotPanels>
      </main>
    </ConversationClientProvider>
  ),
);
