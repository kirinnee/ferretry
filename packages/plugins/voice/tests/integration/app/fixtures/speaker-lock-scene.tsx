/**
 * SPEAKER LOCK on the page over a fake machine: the voice-mode runner (`VoiceModeSlot`) with the speaker-lock slot registered, the live
 * draft bubbles above a stand-in composer, and (`?view=settings`) the Voice mode settings group with its Speaker lock row.
 * `?theme=<family>-<mode>`. `window.__hear(patch)` hands the page one snapshot of the machine (a partial `StreamSnapshot`, JSON) and
 * `window.__fake` records what the page sent: the start record and every answer frame. No audio and no microphone exist here.
 */
import type { PluginSocketListeners } from '@ferretry/kernel/manifest';
import { createRoot } from 'react-dom/client';
import '../../../support/app/hold-chips.ts';
import { useEffect, useState } from 'react';
import { decodeSpeakerFrame, type StreamSnapshot } from '../../../../contract/index.ts';
import { LiveDraftBubbles } from '../../../../app/components/live-draft.tsx';
import { VoiceModeSlot } from '../../../../app/components/voice-mode-panel.tsx';
import { LockMark } from '../../../../app/features/speaker-lock/lock-mark.tsx';
import { VoiceModeSettings } from '../../../../app/features/settings/voice-mode-settings.tsx';
import { registerSpeakerLock } from '../../../../app/features/speaker-lock/speaker-lock.tsx';
import { LiveVoiceSettingsProvider } from '../../../../app/hooks/use-live-voice-settings.ts';
import { ReadAloudProvider } from '../../../../app/hooks/use-read-aloud.ts';
import { LiveVoiceSettingsStore } from '../../../../app/lib/voice-chat/live-settings.ts';
import { createReadAloud } from '../../../../app/lib/voice-chat/read-aloud.ts';
import type { SpeakerPort } from '../../../../app/lib/voice-chat/ports.ts';
import type { MicSource, ReplyPlayer } from '../../../../app/lib/stream/voice-stream.ts';
import { createVoiceModeStore, useVoiceMode } from '../../../../app/lib/voice-mode/voice-mode-store.ts';
import { daemonConnection } from '../../../../app/shell-voice.ts';
import { replyUnit } from '../../../support/app/stream-wire.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const view = params.get('view') ?? 'panel';

const fake = { starts: [] as string[], answers: [] as unknown[] };
(window as unknown as { __fake: typeof fake }).__fake = fake;

const store = createVoiceModeStore();
registerSpeakerLock(store);
const settings = new LiveVoiceSettingsStore({ getItem: () => null, setItem: () => undefined });

let deliver: ((frame: Uint8Array) => void) | undefined;
(window as unknown as { __hear: (patch: Partial<StreamSnapshot>) => void }).__hear = patch =>
  deliver?.(replyUnit({ nonce: 'eeeeeeeeeeeeeeee', reply: 'ready', ...patch }));

const client = {
  socket: (_route: string, _params: unknown, listeners: PluginSocketListeners) => {
    deliver = listeners.onFrame;
    setTimeout(() => listeners.onOpen?.(), 20);
    return {
      send: (frame: string | Uint8Array) => {
        if (typeof frame !== 'string') return;
        const answer = (() => {
          try {
            return decodeSpeakerFrame(frame);
          } catch {
            return undefined;
          }
        })();
        if (answer !== undefined) fake.answers.push(answer);
        else if (frame.includes('"t":"start"')) fake.starts.push(frame);
      },
      close: () => undefined,
    };
  },
};
const player: ReplyPlayer = {
  play: () => undefined,
  stop: () => undefined,
  position: () => undefined,
  remainingMs: () => 0,
  close: () => undefined,
};
const mic: MicSource = { start: async () => undefined, setMuted: () => undefined, stop: () => undefined };
const device: SpeakerPort = {
  supported: true,
  voices: () => [],
  unlock: () => undefined,
  speak: () => undefined,
  stop: () => undefined,
  onCut: () => () => undefined,
};
const reader = createReadAloud({ speaker: device, language: () => 'en-US' });

function Drafts() {
  return <LiveDraftBubbles drafts={useVoiceMode(store, 'ferret-1').drafts ?? []} rows={[]} />;
}

function Panel() {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    store.start('ferret-1', 'Studio Mac');
    setReady(true);
  }, []);
  return (
    <ReadAloudProvider controller={reader}>
      <main data-fake-chat="" style={{ margin: '0 auto', maxWidth: 720, padding: 16 }}>
        <p data-fake-message="" style={{ margin: '0 0 12px' }}>
          Ferret: I fixed the login redirect.
        </p>
        <Drafts />
        <VoiceModeSlot
          client={client}
          createMic={() => mic}
          createPlayer={() => player}
          deviceSpeaker={() => device}
          fallback={
            <>
              <textarea
                aria-label="Message"
                data-fake-composer=""
                defaultValue="half a thought"
                style={{ width: '100%' }}
              />
              <LockMark ferretId="ferret-1" />
            </>
          }
          ferretId="ferret-1"
          store={store}
          turn={{ state: 'your-turn', live: true }}
        />
        <span data-ready={ready ? 'yes' : 'no'} hidden />
      </main>
    </ReadAloudProvider>
  );
}

const daemon = daemonConnection({ daemonId: 'daemon-a', baseUrl: 'http://127.0.0.1:1', deviceId: 'token-a' });
const offline = async () => {
  throw new Error('offline');
};

createRoot(document.getElementById('root') as HTMLElement).render(
  <LiveVoiceSettingsProvider store={settings}>
    {view === 'settings' ? (
      <main style={{ margin: '0 auto', maxWidth: 720, padding: 16 }}>
        <VoiceModeSettings connection={daemon} createClient={offline} />
      </main>
    ) : (
      <Panel />
    )}
  </LiveVoiceSettingsProvider>,
);
