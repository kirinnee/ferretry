/**
 * THROWAWAY (never merged): the REAL chat Composer with the REAL Talk button (voice plugin) in its `composer.tools` slot, and
 * optionally the REAL Transcript above it. Made-up data, fake daemon, fake machine. ?stage=0|a|b|c ?phone=1 ?compact=1
 *   0: composer alone, no shell (control)  a: + shell with the attach panel  b: + Talk button  c: + VoiceModeSlot around the composer
 */
import { ReferenceSurfaceProvider, swatchAttributes } from '@ferretry/app';
import { WithSlotPanels } from '../../../../../../app/src/testing/slot-panels.tsx';
import { InstantSchema } from '@ferretry/std';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { Component, type ReactNode } from 'react';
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
import { VoiceModeButton } from '../../../../../../plugins/voice/app/components/voice-mode-button.tsx';
import { VoiceModeSlot } from '../../../../../../plugins/voice/app/components/voice-mode-panel.tsx';
import { createVoiceModeStore } from '../../../../../../plugins/voice/app/lib/voice-mode/voice-mode-store.ts';
import { ReadAloudProvider } from '../../../../../../plugins/voice/app/hooks/use-read-aloud.ts';
import { createReadAloud } from '../../../../../../plugins/voice/app/lib/voice-chat/read-aloud.ts';
import { createPacketDecoder } from '../../../../../../plugins/voice/app/lib/stream/opus-decoder.ts';
import { browserOpusEnvironment, provideOpusWorker } from '../../../../../../plugins/voice/app/lib/stream/opus-env.ts';
import { createVoiceModePlayer } from '../../../../../../plugins/voice/app/lib/stream/reply-player.ts';
import type { MicSource } from '../../../../../../plugins/voice/app/lib/stream/voice-stream.ts';

const params = new URLSearchParams(window.location.search);
const stage = params.get('stage') ?? 'c';
const phone = params.get('phone') === '1';
const compact = params.get('compact') === '1' || phone;

// The look the app reads is three root attributes.
{
  const name = params.get('theme') ?? 'studio-light';
  const root = document.documentElement;
  const { 'data-style': style, 'data-palette': palette, 'data-mode': mode } = swatchAttributes(name);
  root.setAttribute('data-style', style);
  root.setAttribute('data-palette', palette);
  root.setAttribute('data-mode', mode);
  root.setAttribute('data-theme', name);
}

const FERRET = 'kai-login';
const DAEMON = 'daemon-site';
provideOpusWorker(async () => '/opus-worker-none.js');

const show = (message: string) => {
  const el = document.createElement('pre');
  el.setAttribute('data-scene-error', '');
  el.style.cssText = 'position:fixed;left:0;top:0;right:0;z-index:99;background:#fee;color:#900;font:11px monospace;white-space:pre-wrap;margin:0';
  el.textContent = message.slice(0, 1500);
  document.body.append(el);
};
window.addEventListener('error', e => show(`error: ${e.message}`));
window.addEventListener('unhandledrejection', e => show(`rejection: ${String(e.reason)}`));
class Boundary extends Component<{ children: ReactNode }, { failed?: string }> {
  override state: { failed?: string } = {};
  static getDerivedStateFromError(error: unknown) {
    return { failed: String((error as Error)?.stack ?? error) };
  }
  override componentDidCatch(error: unknown) {
    show(`render: ${String((error as Error)?.stack ?? error)}`);
  }
  override render() {
    return this.state.failed === undefined ? this.props.children : null;
  }
}

// A fake microphone and a fake machine (nothing is recorded, nothing is dialled).
const mic: MicSource = { start: async () => undefined, setMuted: () => undefined, stop: () => undefined };
const view = {
  state: 'ready',
  machine: 'Studio Mac',
  label: 'Parakeet TDT 0.6B v3 (int8) with Silero voice detection',
  sizeBytes: 698_905_830,
  doneBytes: 698_905_830,
  loaded: false,
};
const voiceClient = {
  call: async (route: string) => (route === 'GET /v1/ferrets/:ferretId' ? { state: 'idle' } : view),
  socket: () => ({ send: () => undefined, close: () => undefined }),
};
const store = createVoiceModeStore();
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

const at = (s: number) => InstantSchema.parse(`2026-10-29T10:${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}.000Z`);
const row = (n: number, role: 'user' | 'assistant-text', t: string): ChatLogRow => logRow(n, role, t, { at: at(n) });
const entries = conversationEntries([
  row(1, 'user', 'The login form lets people submit an empty email. Can you fix it?'),
  row(2, 'assistant-text', 'Done. An empty email now shows the error and sends nothing. I added a test for it, and the whole login suite passes. Want me to open a pull request?'),
]);

const attach = { plugin: 'conversation', id: 'attachments', view: () => <ComposerAttachPanel /> };
const talk = {
  plugin: 'voice',
  id: 'voice-mode-button',
  view: () => <VoiceModeButton client={voiceClient as never} ferretId={FERRET} store={store} />,
};
const slots = { 'composer.tools': stage === 'a' ? [attach] : [attach, talk] };

const bare = <Composer api={api} compact={compact} daemon={daemon} draftStore={draftStore} ferretId={FERRET} />;
const composer =
  stage === 'c' ? (
    <VoiceModeSlot
      client={voiceClient as never}
      createMic={() => mic}
      createPlayer={() => createVoiceModePlayer(() => createPacketDecoder(browserOpusEnvironment(), 30_000))}
      fallback={bare}
      ferretId={FERRET}
      store={store}
      turn={{ state: 'your-turn', live: true }}
    />
  ) : (
    bare
  );

const page = (
  <main className="flex h-full min-h-0 min-w-0 flex-col overflow-clip" data-session={FERRET} style={{ position: 'fixed', inset: 0 }}>
    <div className="kt-chat-surface flex min-h-0 min-w-0 flex-1 flex-col" data-chat="" data-chat-width="balanced">
      <div className="fy-chat-log">
        <div className="fy-chat-log__messages" data-chat-messages="">
          {phone ? (
            <ReferenceSurfaceProvider surface={surface}>
              <Transcript agentName="Kai" daemonId={DAEMON} entries={entries} sessionId={FERRET} />
            </ReferenceSurfaceProvider>
          ) : null}
        </div>
      </div>
      <div className="fy-chat-input" data-safe-bottom="" data-session-input="">
        <div className="fy-chat-input__column">{composer}</div>
      </div>
    </div>
  </main>
);

createRoot(document.getElementById('root') as HTMLElement).render(
  <Boundary>
    <ConversationClientProvider client={client}>
      <ReadAloudProvider controller={controller}>
        {stage === '0' ? page : <WithSlotPanels slots={slots}>{page}</WithSlotPanels>}
      </ReadAloudProvider>
    </ConversationClientProvider>
  </Boundary>,
);
