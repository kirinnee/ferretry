/**
 * THROWAWAY SCENE for pictures in a real Chrome (`wip/lock-chrome-*`, never merged; nothing here is product code): the voice lock's
 * "how strict" piece over the REAL composition root (`app/surfaces.tsx`): the real Talk controls with the real `LockMark` and the real
 * `ContextMenu`, and the real Settings › Voice mode tab with the real "Only my voice" and "How strict" rows, over one fake machine.
 * No microphone, no stream, no daemon. Everything on screen is made up.
 *
 *   ?view=call                    the call's key group in a stand-in composer (the markup voice's own fixture gives `VoiceModeButton`)
 *   ?mark=locked|learning|asking  what the lock shows; the scene sets it, as the panel sets it from a snapshot
 *   ?phone=1                      the drawer-width composer (what a phone gets)
 *   ?typed=1                      words typed in the box (a phone draws Send then)
 *   ?wave=1                       the waveform moves: its level is the scene's, no microphone's
 *   ?view=bare                    the lock alone on an empty page (its own size, no composer rule around it)
 *   ?view=settings                Settings › Voice mode inside the real Settings shell
 *   ?view=settings-plain          the real Voice mode tab on a plain page (no shell), for when the shell's page does not draw
 *   ?view=rows                    only the real rows the root registers in the Voice mode group, on a plain page
 *   ?theme=<family>-<mode>
 */
import { createRoot } from 'react-dom/client';
import { noteClientDaemon, renderSettingsShell } from '@ferretry/app/testing/settings-shell';
import manifest from '../../../../manifest.ts';
import { LockMark, setLockMark } from '../../../../app/features/speaker-lock/lock-mark.tsx';
import { SPEAKER_ASK_SENTENCE } from '../../../../app/features/speaker-lock/speaker-view.ts';
import { LiveVoiceSettingsProvider } from '../../../../app/hooks/use-live-voice-settings.ts';
import { ReadAloudProvider } from '../../../../app/hooks/use-read-aloud.ts';
import { createReadAloud } from '../../../../app/lib/voice-chat/read-aloud.ts';
import { LiveVoiceSettingsStore } from '../../../../app/lib/voice-chat/live-settings.ts';
import { SlotOutlet, voiceModeSettingsRows } from '../../../../app/lib/voice-mode/slots.tsx';
import { createVoiceStore, StoreProvider, type VoiceStore } from '../../../../app/lib/voice-store.tsx';
import { SettingGroup, VoiceClientProvider } from '../../../../app/shell-voice.ts';
import { voiceSurfaces } from '../../../../app/surfaces.tsx';

const params = new URLSearchParams(window.location.search);
/** The real Settings shell is addressed by a path (`/d/<daemon>/settings/...`); the other views are named by `?view=`. */
const view = window.location.pathname.startsWith('/d/') ? 'settings' : (params.get('view') ?? 'call');
const mark = params.get('mark') ?? 'locked';
const phone = params.get('phone') === '1';
const typed = params.get('typed') === '1';
const MACHINE = 'Scene desk';

/** What the fake machine was asked; the test reads it. */
const reads: string[] = [];
const refused: string[] = [];
const client = {
  call: async (route: string): Promise<unknown> => {
    reads.push(route);
    switch (route) {
      case 'GET /v1/voice/engine':
        return {
          state: 'ready',
          machine: MACHINE,
          label: 'Scene speech, a made-up engine',
          sizeBytes: 700_000_000,
          doneBytes: 700_000_000,
          loaded: false,
        };
      case 'GET /v1/voice/reply-voice':
        return {
          state: 'ready',
          machine: MACHINE,
          label: 'Scene reply voice, made up',
          sizeBytes: 160_000_000,
          doneBytes: 160_000_000,
          loaded: false,
        };
      case 'GET /v1/voice/reply-voice/elevenlabs':
        return { usage: { day: '2026-12-26', usedChars: 0, dailyChars: 20_000 }, keySet: false, model: 'scene-model' };
      case 'GET /v1/config/file':
        return { text: '', etag: 'scene-etag' };
      default:
        refused.push(route);
        throw new Error(`the scene machine has no ${route}`);
    }
  },
  socket: () => ({ send: () => undefined, close: () => undefined }),
};
noteClientDaemon(client, 'ws');
(globalThis as unknown as { __scene: unknown }).__scene = { reads, refused, sentence: '' };

/** The real root: one voice-mode store, the real rows registered, the real tabs. */
const surfaces = voiceSurfaces(client as never);
const ButtonPanel = surfaces.VoiceModeButtonPanel;

const MARKS = {
  locked: { kind: 'locked', sentence: 'Locked to your voice' },
  learning: { kind: 'learning', sentence: 'Learning your voice…' },
  asking: { kind: 'asking', sentence: SPEAKER_ASK_SENTENCE },
} as const;

if (view === 'call' || view === 'bare') {
  document.documentElement.dataset.theme = params.get('theme') ?? 'studio-dark';
  // The call is on (as Talk's press makes it), and the lock says what the query names.
  surfaces.voiceMode.start('ferret-1', MACHINE);
  surfaces.voiceMode.setStatus('ferret-1', {
    state: 'listening',
    voice: 'none',
    sentence: 'Listening.',
    outcome: null,
    reconnecting: false,
  });
  const shown = MARKS[mark as keyof typeof MARKS] ?? MARKS.locked;
  setLockMark('ferret-1', shown);
  (globalThis as unknown as { __scene: { sentence: string } }).__scene.sentence = shown.sentence;
  if (params.get('wave') === '1')
    setInterval(() => {
      const t = performance.now();
      surfaces.voiceMode.setLevel(
        'ferret-1',
        0.08 + 0.5 * Math.abs(Math.sin(t / 260)) * (0.55 + 0.45 * Math.sin(t / 37)),
      );
    }, 50);
}

/** The device's own voice is silent here (the fixture's own stand-in). */
const controller = createReadAloud({
  speaker: {
    supported: true,
    voices: () => [{ id: 'd', name: 'Scene voice', lang: 'en-US', local: true, isDefault: true }],
    unlock: () => undefined,
    speak: () => undefined,
    stop: () => undefined,
  },
  language: () => 'en-US',
});

/**
 * A stand-in for the chat composer's own layout rules (the same small copy voice's own fixture uses: Conversation's `chat.css` is
 * another package). The page's stylesheet is the real app's, so Conversation's REAL rules for these class names apply here too.
 */
const COMPOSER_STAND_IN = `
.fy-composer-row { align-items: stretch; border: 1px solid var(--border-strong); border-radius: 12px; display: flex; gap: 4px; padding: 6px; }
.fy-composer-dock { display: contents; }
.fy-composer[data-composer-layout='phone'] .fy-composer-dock { display: flex; flex-direction: column; flex: 0 0 auto; gap: 2px; justify-content: flex-end; }
.fy-composer-input-layer { align-self: center; flex: 1 1 auto; min-width: 0; padding: 7px 4px; position: relative; width: 100%; }
.fy-composer-input-layer textarea { background: transparent; border: 0; color: inherit; display: block; font: inherit; resize: none; width: 100%; }
.fy-composer .fy-composer-row button { min-height: 36px; min-width: 36px; }
@media (pointer: coarse) { .fy-composer .fy-composer-row button { min-height: 44px; min-width: 44px; } }
.fy-composer-slot { display: block; height: 36px; width: 36px; }
.fy-composer-send, .fy-composer-interrupt { align-items: center; display: inline-flex; flex: 0 0 auto; height: 36px; justify-content: center; width: 36px; }
.fy-composer-row { container: fy-composer-row / inline-size; }
`;

function CallScene() {
  return (
    <ReadAloudProvider controller={controller}>
      <main
        className="fy-vs"
        style={{
          boxSizing: 'border-box',
          display: 'flex',
          flexDirection: 'column',
          gap: 12,
          minHeight: '100vh',
          padding: 16,
        }}
      >
        <style>{COMPOSER_STAND_IN}</style>
        <div style={{ flex: 1, overflow: 'hidden' }}>
          <p style={{ margin: 0 }}>Ferret: I will look at the build and tell you what failed.</p>
          <p style={{ margin: '8px 0 0' }}>Ferret: the first run stopped at the linking step.</p>
          <p style={{ margin: '8px 0 0' }}>Ferret: the second run is still going.</p>
        </div>
        <div className="fy-chat-input">
          <form
            className="fy-composer"
            data-composer-dock-layout="stacked"
            data-composer-empty={typed ? undefined : ''}
            data-composer-layout={phone ? 'phone' : undefined}
            data-fake-composer=""
            onSubmit={event => event.preventDefault()}
          >
            <div className="fy-composer-row">
              <div className={phone ? 'fy-composer-dock' : undefined} data-composer-dock="start">
                <button aria-label="Attach" className="fy-composer-icon" type="button">
                  +
                </button>
              </div>
              <div className="fy-composer-input-layer">
                <textarea aria-label="Message" defaultValue={typed ? 'half a thought' : ''} rows={1} />
              </div>
              <div className="fy-composer-dock" data-composer-dock="">
                <ButtonPanel subject="ferret-1" />
                {phone ? <span aria-hidden="true" className="fy-composer-slot" data-composer-interrupt-slot="" /> : null}
                <button aria-label="Send" className="fy-composer-send" data-composer-send="" disabled={!typed} type="submit">
                  ↑
                </button>
              </div>
            </div>
          </form>
        </div>
      </main>
    </ReadAloudProvider>
  );
}

function BareScene() {
  return (
    <main className="fy-vs" style={{ padding: 16 }}>
      <LiveVoiceSettingsProvider store={new LiveVoiceSettingsStore(window.localStorage)}>
        <LockMark ferretId="ferret-1" />
      </LiveVoiceSettingsProvider>
    </main>
  );
}

const ModeTab = surfaces.VoiceModeTab;
/** The root's real tab, with the shell's own hooks absent (they read nothing then). */
function PlainTab() {
  return <ModeTab />;
}

let rowsStore: VoiceStore | undefined;
/** Only the rows the real root registers in the Voice mode group (among them "Only my voice" and "How strict"), over the real store. */
function RowsOnly() {
  rowsStore ??= createVoiceStore();
  return (
    <VoiceClientProvider client={client as never}>
      <StoreProvider store={rowsStore}>
        <div className="fy-vs">
          <SettingGroup label="Voice mode">
            <SlotOutlet props={{}} registry={voiceModeSettingsRows} />
          </SettingGroup>
        </div>
      </StoreProvider>
    </VoiceClientProvider>
  );
}

const root = document.getElementById('root');
if (view === 'settings') {
  renderSettingsShell({
    manifest,
    bodies: {
      voice: surfaces.VoiceTab,
      'voice-mode': surfaces.VoiceModeTab,
      'voice-reply': surfaces.VoiceReplyTab,
      'voice-cleanup': surfaces.VoiceCleanupTab,
      'speedup-keys': surfaces.SpeedupKeysTab,
      speedups: surfaces.SpeedupsTab,
    },
    ...(root === null ? {} : { root }),
  });
} else if (root !== null) {
  if (view === 'settings-plain' || view === 'rows')
    createRoot(root).render(
      <main className="fy-vs" style={{ boxSizing: 'border-box', margin: '0 auto', maxWidth: 760, padding: 16 }}>
        {view === 'rows' ? <RowsOnly /> : <PlainTab />}
      </main>,
    );
  else createRoot(root).render(view === 'bare' ? <BareScene /> : <CallScene />);
}
