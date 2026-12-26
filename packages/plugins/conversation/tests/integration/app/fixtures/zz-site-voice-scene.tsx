/**
 * THROWAWAY (never merged): the REAL chat composer (compact on a phone) with the REAL Talk button (voice mode) in its tools slot, and the
 * REAL Transcript above it, over a fake machine and a fake microphone. ?piece=voice (composer only) | phone (the whole chat screen)
 * ?compact=1 phone composer. The test presses Talk like a person and sets window.__loud for the waveform.
 */
import { ReferenceSurfaceProvider } from '@ferretry/app';
import { WithSlotPanels } from '../../../../../../app/src/testing/slot-panels.tsx';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { createRoot } from 'react-dom/client';
import { ConversationClientProvider } from '../../../../app/client.ts';
import { conversationEntries } from '../../../../app/chat/conversation-rows.ts';
import { chatReferenceSurface } from '../../../../app/chat/reference-surface.ts';
import { Transcript } from '../../../../app/chat/transcript.tsx';
import { ComposerAttachPanel } from '../../../../app/composer/composer-attach.tsx';
import { Composer } from '../../../../app/composer/composer.tsx';
import { DaemonDraftStore, type DraftStorage } from '../../../../app/composer/drafts.ts';
import { daemonConnection } from '../../../../app/composer/seam.ts';
import { VoiceModeButton } from '../../../../../../plugins/voice/app/components/voice-mode-button.tsx';
import { VoiceModeSlot } from '../../../../../../plugins/voice/app/components/voice-mode-panel.tsx';
import { createVoiceModeStore } from '../../../../../../plugins/voice/app/lib/voice-mode/voice-mode-store.ts';
import { ReadAloudProvider } from '../../../../../../plugins/voice/app/hooks/use-read-aloud.ts';
import { createReadAloud } from '../../../../../../plugins/voice/app/lib/voice-chat/read-aloud.ts';
import { createPacketDecoder } from '../../../../../../plugins/voice/app/lib/stream/opus-decoder.ts';
import { browserOpusEnvironment, provideOpusWorker } from '../../../../../../plugins/voice/app/lib/stream/opus-env.ts';
import { createVoiceModePlayer } from '../../../../../../plugins/voice/app/lib/stream/reply-player.ts';
import type { MicSource } from '../../../../../../plugins/voice/app/lib/stream/voice-stream.ts';
import { PANEL_CLASS, downUnit, unitOf } from '../../../../../../plugins/voice/tests/support/app/stream-wire.ts';
import { fixRows, params, text } from './zz-site-common.tsx';

const piece = params.get('piece') ?? 'voice';
const compact = params.get('compact') === '1' || piece === 'phone';
const FERRET = 'kai-login';
const DAEMON = 'daemon-site';
const flags = window as unknown as { __loud?: boolean };
provideOpusWorker(async () => '/opus-worker-none.js');

/** A fake microphone: units of silence, loud ones once the test sets __loud (the person talking). Nothing is recorded. */
const mic: MicSource = {
  start: async onUnit => {
    let n = 0;
    const timer = setInterval(() => {
      n += 1;
      const loud = flags.__loud === true;
      const level = loud ? Math.round(2500 + 4500 * Math.abs(Math.sin(n / 3))) : 0;
      onUnit(unitOf(new Int16Array(640).fill(level), !loud));
    }, 40);
    mic.stop = () => clearInterval(timer);
  },
  setMuted: () => undefined,
  stop: () => undefined,
};

let machineTurn = 0;
const snapshot = (patch: Record<string, unknown>) => {
  machineTurn = Math.max(machineTurn, (patch.turn as number | undefined) ?? machineTurn);
  return downUnit({ turn: machineTurn, ...patch } as never, [], PANEL_CLASS);
};
const words = (t: string, final: boolean, turn = 1) => ({ turn, rev: final ? 2 : 1, offset: 0, total: t.length, text: t, final });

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
  socket: (_route: string, _params: unknown, listeners: { onOpen?: () => void; onFrame: (f: Uint8Array) => void; onClose: (r: string, c?: number) => void }) => {
    setTimeout(() => listeners.onOpen?.(), 100);
    let started = false;
    return {
      send: (frame: string | Uint8Array) => {
        if (typeof frame !== 'string' || started) return;
        started = true;
        listeners.onFrame(snapshot({ state: 'loading' }));
        setTimeout(() => listeners.onFrame(snapshot({ state: 'listening' })), 150);
        setTimeout(
          () => listeners.onFrame(snapshot({ state: 'hearing', turn: 1, words: words('please check the build and run the login tests', false) })),
          300,
        );
      },
      close: () => undefined,
    };
  },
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

const entries = conversationEntries([
  text(1, 'user', 'The login form lets people submit an empty email. Can you fix it?'),
  text(2, 'assistant', 'Found it: the check runs after the request is sent. I will move it before.'),
  ...fixRows(3),
  text(7, 'assistant', 'Done. An empty email now shows the error and sends nothing. The login tests pass.'),
]);

const slots = {
  'composer.tools': [
    { plugin: 'conversation', id: 'attachments', view: () => <ComposerAttachPanel /> },
    {
      plugin: 'voice',
      id: 'voice-mode-button',
      view: () => <VoiceModeButton client={voiceClient as never} ferretId={FERRET} store={store} />,
    },
  ],
};

const composer = (
  <VoiceModeSlot
    client={voiceClient as never}
    createMic={() => mic}
    createPlayer={() => createVoiceModePlayer(() => createPacketDecoder(browserOpusEnvironment(), 30_000))}
    fallback={<Composer api={api} compact={compact} daemon={daemon} draftStore={draftStore} ferretId={FERRET} />}
    ferretId={FERRET}
    store={store}
    turn={{ state: 'your-turn', live: true }}
  />
);

createRoot(document.getElementById('root') as HTMLElement).render(
  <ConversationClientProvider client={client}>
    <ReadAloudProvider controller={controller}>
      <WithSlotPanels slots={slots}>
        <main className="flex h-full min-h-0 min-w-0 flex-col overflow-clip" data-session={FERRET} style={{ position: 'fixed', inset: 0 }}>
          <div className="kt-chat-surface flex min-h-0 min-w-0 flex-1 flex-col" data-chat="" data-chat-width="balanced">
            <div className="fy-chat-log">
              <div className="fy-chat-log__messages" data-chat-messages="">
                {piece === 'phone' ? (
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
      </WithSlotPanels>
    </ReadAloudProvider>
  </ConversationClientProvider>,
);
