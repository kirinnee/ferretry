/**
 * THROWAWAY (never merged), for the website: the REAL phone chat (Transcript + Composer) with the REAL voice-mode controls of
 * the voice plugin (the Talk button's group: waveform, Mute mic, Mute reply voice, Stop), over MADE-UP data.
 * One story, one clock (Oct 29, 24-hour):
 *   ?talk=listen  10:01 the person asks for a dark mode toggle, 10:02 Kai says where it is; the machine hears the person's NEXT
 *                 question and its grey live draft bubble holds the words so far ("And can it follow the time of day?")
 *   ?talk=speak   10:03 that question is sent, 10:04 Kai answers, and the "Reading the reply" chip sits above the composer
 *   ?theme=studio-light|studio-dark
 * Voice mode draws no panel ("there is no panel"), so its state is put into the voice-mode store the way the Talk button's own
 * unit tests do it (start, setStatus, setDrafts, setLevel). No microphone, no stream, no daemon: nothing is recorded.
 */
import { ReferenceSurfaceProvider, swatchAttributes } from '@ferretry/app';
import { WithSlotPanels } from '../../../../../../app/src/testing/slot-panels.tsx';
import { InstantSchema } from '@ferretry/std';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { createRoot } from 'react-dom/client';
import { ConversationClientProvider } from '../../../../app/client.ts';
import { conversationEntries, type ChatLogRow } from '../../../../app/chat/conversation-rows.ts';
import { chatReferenceSurface } from '../../../../app/chat/reference-surface.ts';
import { Transcript } from '../../../../app/chat/transcript.tsx';
import { ComposerAttachPanel } from '../../../../app/composer/composer-attach.tsx';
import { Composer } from '../../../../app/composer/composer.tsx';
import { DaemonDraftStore, type DraftStorage } from '../../../../app/composer/drafts.ts';
import { daemonConnection } from '../../../../app/composer/seam.ts';
import { logRow } from '../../../support/chat-log-rows.ts';
import { AutoReadChip } from '../../../../../../plugins/voice/app/components/auto-read-chip.tsx';
import { LiveDraftBubbles } from '../../../../../../plugins/voice/app/components/live-draft.tsx';
import { VoiceModeButton } from '../../../../../../plugins/voice/app/components/voice-mode-button.tsx';
import '../../../../../../plugins/voice/app/components/read-aloud.css';
import '../../../../../../plugins/voice/app/components/voice-mode.css';
import { ReadAloudProvider } from '../../../../../../plugins/voice/app/hooks/use-read-aloud.ts';
import { createReadAloud } from '../../../../../../plugins/voice/app/lib/voice-chat/read-aloud.ts';
import { createVoiceModeStore, useVoiceMode } from '../../../../../../plugins/voice/app/lib/voice-mode/voice-mode-store.ts';

const params = new URLSearchParams(window.location.search);
const talk = params.get('talk') === 'speak' ? 'speak' : 'listen';
{
  const name = params.get('theme') ?? 'studio-light';
  const root = document.documentElement;
  const { 'data-style': style, 'data-palette': palette, 'data-mode': mode } = swatchAttributes(name);
  root.setAttribute('data-style', style);
  root.setAttribute('data-palette', palette);
  root.setAttribute('data-mode', mode);
  root.setAttribute('data-theme', name);
}

const show = (message: string) => {
  const el = document.createElement('pre');
  el.setAttribute('data-scene-error', '');
  el.style.cssText = 'position:fixed;left:0;top:0;right:0;z-index:99;background:#fee;color:#900;font:11px monospace;white-space:pre-wrap;margin:0';
  el.textContent = message.slice(0, 1500);
  document.body.append(el);
};
window.addEventListener('error', e => show(`error: ${e.message}`));
window.addEventListener('unhandledrejection', e => show(`rejection: ${String(e.reason)}`));

const FERRET = 'kai-login';
const DAEMON = 'daemon-site';
const MACHINE = 'Studio Mac';
/** The machine reads replies on this page; nothing is played (the speaker is a stand-in). */
const controller = createReadAloud({
  speaker: {
    supported: true,
    voices: () => [{ id: 'd', name: 'Device', lang: 'en-US', local: true, isDefault: true }],
    unlock: () => undefined,
    speak: () => undefined,
    stop: () => undefined,
  },
  language: () => 'en-US',
});
const store = createVoiceModeStore();
const voiceClient = {
  call: async (route: string) => (route === 'GET /v1/ferrets/:ferretId' ? { state: 'idle' } : { state: 'ready', machine: MACHINE }),
  socket: () => ({ send: () => undefined, close: () => undefined }),
};

class MemoryStorage implements DraftStorage {
  readonly values = new Map<string, string>();
  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }
}
const client = { call: async () => ({}) } as unknown as PluginClient;
const daemon = daemonConnection(DAEMON);
const draftStore = new DaemonDraftStore(new MemoryStorage());
const api = { send: async () => ({ disposition: 'queued' }) as never };
const surface = chatReferenceSurface({ daemonId: DAEMON, ferretId: FERRET });

const at = (m: number) => InstantSchema.parse(`2026-10-29T10:${String(m).padStart(2, '0')}:00.000Z`);
const row = (n: number, role: 'user' | 'assistant-text', t: string, m: number): ChatLogRow => logRow(n, role, t, { at: at(m) });
const rows: readonly ChatLogRow[] =
  talk === 'speak'
    ? [
        row(1, 'user', 'Can it follow the time of day?', 3),
        row(2, 'assistant-text', 'Yes. It follows your system setting now, or the clock.', 4),
      ]
    : [
        row(1, 'user', 'Add a dark mode toggle to Settings.', 1),
        row(2, 'assistant-text', 'Done, under Settings › Appearance.', 2),
      ];
const entries = conversationEntries(rows);

// Voice mode is ON for this ferret (the store is the one fact the Talk button and the runner share).
store.start(FERRET, MACHINE);
store.setStatus(
  FERRET,
  talk === 'speak'
    ? { state: 'listening', voice: 'machine', sentence: 'Listening. The machine is reading the reply.' }
    : { state: 'listening', voice: 'none', sentence: 'Listening.' },
);
if (talk === 'listen') store.setDrafts(FERRET, [{ turn: 1, text: 'And can it follow the time of day?', final: false }]);
// The sound level the waveform moves with (the microphone's own, on the real page): speech-like bursts, or a quiet room.
let tick = 0;
setInterval(() => {
  tick += 1;
  const swell = 0.3 + 0.7 * Math.max(0, Math.sin(tick / 23));
  const level = talk === "speak" ? 0.02 + 0.03 * Math.abs(Math.sin(tick / 4)) : swell * (0.18 + 0.82 * Math.abs(Math.sin(tick / 1.9) * Math.cos(tick / 0.61)));
  store.setLevel(FERRET, Math.min(1, level));
}, 50);

/** What the page draws above the composer while voice mode is on (the voice plugin's `conversation.above-composer` panel). */
function AboveComposer() {
  const { drafts = [] } = useVoiceMode(store, FERRET);
  return (
    <>
      {talk === 'speak' ? <AutoReadChip inCall onStop={() => undefined} reading /> : null}
      <LiveDraftBubbles drafts={drafts} rows={entries} />
    </>
  );
}

const attach = { plugin: 'conversation', id: 'attachments', view: () => <ComposerAttachPanel /> };
const talkButton = {
  plugin: 'voice',
  id: 'voice-mode-button',
  view: () => <VoiceModeButton client={voiceClient as never} ferretId={FERRET} store={store} />,
};
const slots = { 'composer.tools': [attach, talkButton] };

const composer = <Composer api={api} compact daemon={daemon} draftStore={draftStore} ferretId={FERRET} />;

createRoot(document.getElementById('root') as HTMLElement).render(
  <ConversationClientProvider client={client}>
    <ReadAloudProvider controller={controller}>
      <WithSlotPanels slots={slots}>
        <main
          className="flex h-full min-h-0 min-w-0 flex-col overflow-clip"
          data-session={FERRET}
          data-shot=""
          style={{ position: 'fixed', inset: 0 }}
        >
          <div className="kt-chat-surface flex min-h-0 min-w-0 flex-1 flex-col" data-chat="" data-chat-width="balanced">
            <div className="fy-chat-log">
              <div className="fy-chat-log__messages" data-chat-messages="">
                <ReferenceSurfaceProvider surface={surface}>
                  <Transcript agentName="Kai" daemonId={DAEMON} entries={entries} sessionId={FERRET} />
                </ReferenceSurfaceProvider>
              </div>
            </div>
            <div className="fy-chat-input" data-safe-bottom="" data-session-input="">
              <div className="fy-chat-input__column">
                <AboveComposer />
                {composer}
              </div>
            </div>
          </div>
        </main>
      </WithSlotPanels>
    </ReadAloudProvider>
  </ConversationClientProvider>,
);
