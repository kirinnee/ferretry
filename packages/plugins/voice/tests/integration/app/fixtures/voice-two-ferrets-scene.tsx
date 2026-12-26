/**
 * VOICE MODE BELONGS TO ONE FERRET, in a real browser: the plugin's REAL call host, call board, voice-mode panel and Talk button over
 * a fake machine, with two ferret chats and a page with no chat (Home) the person moves between, as the shell's router would.
 * Each ferret's chat is drawn exactly as the app draws it: `key` per ferret (a route switch remounts the page), the voice slot in front of a
 * stand-in composer. `window.__go('a' | 'b' | 'home')` moves; `window.__fake` records what the machine and the microphone were told.
 * Everything on screen is made up. `?theme=<family>-<mode>`.
 */
import { WithAppHooks } from '@ferretry/app/testing/settings-shell';
import { CONVERSATION_FOLLOW_FERRET_HOOK } from '@ferretry/plugin-conversation/contract';
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { CallHost } from '../../../../app/features/call/call-host.tsx';
import { createCallBoard } from '../../../../app/features/call/call-board.ts';
import { ReadAloudProvider } from '../../../../app/hooks/use-read-aloud.ts';
import { provideOpusWorker } from '../../../../app/lib/stream/opus-env.ts';
import type { MicSource } from '../../../../app/lib/stream/voice-stream.ts';
import { createReadAloud } from '../../../../app/lib/voice-chat/read-aloud.ts';
import { createVoiceModeStore } from '../../../../app/lib/voice-mode/voice-mode-store.ts';
import { VoiceClientProvider } from '../../../../app/shell-voice.ts';
import { voiceSurfaces } from '../../../../app/surfaces.tsx';
import { OPUS_WORKER_URL } from '../../../support/app/opus-worker.ts';
import { PANEL_CLASS, downUnit, unitOf } from '../../../support/app/stream-wire.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
provideOpusWorker(async () => OPUS_WORKER_URL);

type Page = 'a' | 'b' | 'home';
const NAMES: Record<string, string> = { 'ferret-a': 'Ferret A', 'ferret-b': 'Ferret B' };

const fake = { starts: [] as string[], closed: [] as unknown[], micStarted: 0, micStopped: 0 };
(window as unknown as { __fake: typeof fake }).__fake = fake;

const mic: MicSource = {
  start: async onUnit => {
    fake.micStarted += 1;
    const timer = setInterval(() => onUnit(unitOf(new Int16Array(640).fill(0), true)), 40);
    mic.stop = () => {
      fake.micStopped += 1;
      clearInterval(timer);
    };
  },
  setMuted: () => undefined,
  stop: () => undefined,
};

const client = {
  call: async (route: string, request?: { params?: Record<string, string> }) => {
    if (route === 'GET /v1/ferrets/:ferretId') return { name: NAMES[request?.params?.['ferretId'] ?? ''] ?? 'ferret' };
    return {
      state: 'ready',
      machine: 'Studio Mac',
      label: 'Parakeet TDT 0.6B v3 (int8) with Silero voice detection',
      sizeBytes: 698_905_830,
      doneBytes: 698_905_830,
      loaded: false,
    };
  },
  subscribe: () => () => undefined,
  socket: (
    _route: string,
    _params: unknown,
    listeners: {
      onOpen?: () => void;
      onFrame: (frame: Uint8Array) => void;
      onClose: (reason: string, code?: number) => void;
    },
  ) => {
    setTimeout(() => listeners.onOpen?.(), 100);
    let started = false;
    return {
      send: (frame: string | Uint8Array) => {
        if (typeof frame !== 'string' || started) return;
        started = true;
        fake.starts.push(frame);
        // As the real machine does: the reply voice is ready when the page asked for it, and listening follows loading.
        const replying = JSON.parse(frame).reply === 'machine';
        const told = (state: 'loading' | 'listening') =>
          downUnit(
            { nonce: 'aaaaaaaaaaaaaaaa', state, ...(replying ? { reply: 'ready' as const } : {}) },
            [],
            PANEL_CLASS,
          );
        listeners.onFrame(told('loading'));
        setTimeout(() => listeners.onFrame(told('listening')), 150);
      },
      close: (code?: number, reason?: string) => void fake.closed.push([code, reason]),
    };
  },
};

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
const board = createCallBoard(createVoiceModeStore());
const surfaces = voiceSurfaces(client as never, { board });
const follow = { follow: () => () => undefined };
/** One object for the page's life: a new `createMic` on each render would reopen the stream, as it would in the app. */
const session = { createMic: () => mic };

function Chat({ ferret }: { readonly ferret: string }) {
  return (
    <section data-chat={ferret} style={{ display: 'flex', flexDirection: 'column', gap: 12, padding: 16 }}>
      <h1 style={{ fontSize: 18, margin: 0 }}>{NAMES[ferret]}</h1>
      <p style={{ margin: 0 }}>Ferret: I will look at the build.</p>
      <div className="fy-chat-input">
        <surfaces.VoiceModePanel
          fallback={
            <div className="fy-composer-row" style={{ display: 'flex', gap: 8 }}>
              <textarea aria-label="Message" rows={1} style={{ flex: 1, minWidth: 0 }} />
              <surfaces.VoiceModeButtonPanel subject={ferret} />
            </div>
          }
          subject={ferret}
          turn={{ state: 'your-turn', live: true }}
        />
      </div>
    </section>
  );
}

function Scene() {
  const [page, setPage] = useState<Page>('a');
  (window as unknown as { __go: (to: Page) => void }).__go = setPage;
  return (
    <WithAppHooks provided={{ [CONVERSATION_FOLLOW_FERRET_HOOK]: follow }}>
      <VoiceClientProvider client={client as never}>
        <ReadAloudProvider controller={controller}>
          <main style={{ boxSizing: 'border-box', minHeight: '100vh' }}>
            <CallHost board={board} daemon="" session={session} />
            {page === 'home' ? (
              <p data-page="home" style={{ padding: 16 }}>
                Home
              </p>
            ) : (
              <Chat ferret={page === 'a' ? 'ferret-a' : 'ferret-b'} key={page} />
            )}
          </main>
        </ReadAloudProvider>
      </VoiceClientProvider>
    </WithAppHooks>
  );
}

const root = document.getElementById('root');
if (root !== null) createRoot(root).render(<Scene />);
