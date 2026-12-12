/**
 * Voice mode's runner (`VoiceModeSlot`) and the Talk controls (`VoiceModeButton`: waveform, two mutes, Stop) beside a stand-in
 * composer, over a fake machine. There is no panel: the composer is always shown.
 * `?theme=<family>-<mode>&talk=hearing|working|refused|notinstalled|speaking|lost|unreachable|slow`. `slow`: the link is in high
 * performance mode (what Connections publishes), so pressing starts on the phone with its banner and no stream opens. `lost`: the machine drops the stream
 * mid-chat and the panel carries on with the phone's own engine; `unreachable`: the machine cannot be reached on press. The
 * phone's engine is a scripted recognition (it "hears" one sentence, then a pause) and its send is a stand-in for
 * Conversation's outbox (`enqueueSend`) that records the messages in `window.__fake.sent`. The stand-in composer is a text box holding the draft
 * "half a thought" and a Send button, so the page can prove the SAME box (draft intact) is there the whole time. A fake microphone sends silent units (loud ones once `window.__loud` is set: the person
 * talking); nothing here records audio. `speaking`: `window.__read()` hands a reply to the page's read-aloud controller and the
 * fake machine answers each line it is sent with a quiet tone, at the speed it plays, until it is hushed.
 * `window.__fake` records what the machine was sent.
 */
import { createRoot } from 'react-dom/client';
import { useRef, useState } from 'react';
import { decodeLineFrame, type StreamSnapshot } from '../../../../contract/index.ts';
import { createPacketDecoder } from '../../../../app/lib/stream/opus-decoder.ts';
import { browserOpusEnvironment, provideOpusWorker } from '../../../../app/lib/stream/opus-env.ts';
import { OPUS_WORKER_URL } from '../../../support/app/opus-worker.ts';
import { createPacketEncoder } from '../../../../app/lib/stream/opus-encoder.ts';
import { createVoiceModePlayer } from '../../../../app/lib/stream/reply-player.ts';
import { COLD_LINK_CLASS, downUnit, unitOf } from '../../../support/app/stream-wire.ts';
import { ReadAloudProvider } from '../../../../app/hooks/use-read-aloud.ts';
import { createReadAloud } from '../../../../app/lib/voice-chat/read-aloud.ts';
import { publishLinkMode } from '@ferretry/plugin-connections/contract';
import { VoiceModeButton } from '../../../../app/components/voice-mode-button.tsx';
import { VoiceModeSlot } from '../../../../app/components/voice-mode-panel.tsx';
import { PhoneSession } from '../../../../app/components/voice-mode-phone.tsx';
import type { EnqueueSend } from '../../../../app/lib/voice-mode/phone-send.ts';
import { DEFAULT_STT_SETTINGS } from '../../../../app/lib/stt/stt-settings.ts';
import type { CaptureMonitor, MicMeterPort } from '../../../../app/lib/stt/level-monitor.ts';
import { daemonConnection } from '../../../../app/shell-voice.ts';
import { fakeRecognitionProvider } from '../../../support/app/browser-recognition.ts';
import { createVoiceModeStore, useVoiceMode } from '../../../../app/lib/voice-mode/voice-mode-store.ts';
import type { MicSource } from '../../../../app/lib/stream/voice-stream.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const talk = params.get('talk') ?? 'hearing';
/** The drawer-width composer (what a phone gets), as the app stamps it; the desktop's is the plain row. */
const phone = params.get('phone') === '1';
/** A desktop-layout composer in a narrow box (a side pane): the row cannot hold the field and the voice controls together. */
const narrow = params.get('narrow') === '1';
/** How long a (pretend) upload takes. */
const UPLOAD_MS = 300;
if (talk === 'slow') publishLinkMode({ linkMode: () => 'saver', subscribe: () => () => undefined });

const fake = {
  starts: [] as string[],
  units: 0,
  closed: [] as unknown[],
  micStopped: 0,
  /** Whether the microphone was told to mute (the person's Mute microphone). */
  micMuted: false,
  /** Loud units the fake microphone made while unmuted, and while muted (the second must stay 0: a muted microphone makes silence). */
  loudUnits: 0,
  loudWhileMuted: 0,
  reads: 0,
  lines: [] as string[],
  hushes: 0,
  /** What each hush said about where the person's ears were (`null`: nothing, a reading only replaced). */
  cuts: [] as ({ id: number; samples: number } | null)[],
  sent: [] as string[],
  /** What the stand-in composer sent: the typed words and the names of the files on its tray. */
  composed: [] as { words: string; files: string[] }[],
  /** How many sounds the page's player has scheduled on its own audio context so far (decoding is async and can be slow on a loaded runner). */
  sounds: 0,
  /** The audio context's own time when last read: it stays 0 in a browser with no running audio clock (a headless one with no output). */
  clock: 0,
  /** The asks to the machine to tell the ferret (`POST /v1/voice/entry`), kept apart from what the person said. */
  entries: [] as { ferretId: string; session: string }[],
};
(window as unknown as { __fake: typeof fake }).__fake = fake;
/**
 * How long the page's Opus decoder and encoder have to prove themselves before the player falls back to the worker. The product
 * allows 500 ms (a person waiting on a phone); a runner that is slow to open WebCodecs (six browser groups at once on a CI box)
 * would fall back for no reason of the browser's, so a scene waits as long as the test does.
 */
const PROBE_MS = 30_000;
// The real WebAssembly worker the decoder falls back to where WebCodecs answers at 48 kHz (CI's Chrome 156): `opus-worker.ts`.
provideOpusWorker(async () => OPUS_WORKER_URL);

// Watches the page's REAL audio context without changing what it does: counts each scheduled sound and keeps its clock readable.

const createSource = AudioContext.prototype.createBufferSource;
AudioContext.prototype.createBufferSource = function createBufferSource(this: AudioContext) {
  const source = createSource.call(this);
  const start = source.start.bind(source);
  source.start = (when?: number, ...rest: [number?, number?]) => {
    fake.sounds += 1;
    return start(when, ...rest);
  };
  Object.defineProperty(fake, 'clock', { configurable: true, enumerable: true, get: () => this.currentTime });
  return source;
};
const flags = window as unknown as { __loud?: boolean; __read?: () => void; __reading?: () => string };

/** Whether the stream asked for the reply voice: its snapshots then say it is ready. */
let replying = false;
const snapshot = (patch: Partial<StreamSnapshot>, packets: readonly Uint8Array[] = []): Uint8Array =>
  downUnit(replying ? { ...patch, reply: 'ready' } : patch, packets, COLD_LINK_CLASS);

/**
 * A quiet tone as the machine would send it: 3,200 samples (200 ms), made into REAL Opus packets by the page's own encoder, so the
 * page's real player decodes what the machine "says". Made once, on first use.
 */
const tonePackets = (async (): Promise<Uint8Array[]> => {
  const encoder = await createPacketEncoder('a', browserOpusEnvironment(), PROBE_MS);
  const pcm = Int16Array.from({ length: 3_200 }, (_, index) => Math.round(Math.sin(index / 9) * 1_500));
  const packets: Uint8Array[] = [];
  for (let frame = 0; frame < 5; frame += 1)
    packets.push(await encoder.encode(pcm.slice(frame * 640, (frame + 1) * 640)));
  encoder.close();
  return packets;
})();
const words = (text: string, final: boolean) => ({
  turn: 1,
  rev: final ? 2 : 1,
  offset: 0,
  total: text.length,
  text,
  final,
});

const mic: MicSource = {
  start: async onUnit => {
    const timer = setInterval(() => {
      fake.units += 1;
      // Like the real microphone: a muted one makes silence whatever is said in the room.
      const loud = flags.__loud === true && !fake.micMuted;
      if (flags.__loud === true) {
        if (fake.micMuted) fake.loudWhileMuted += 1;
        else fake.loudUnits += 1;
      }
      onUnit(unitOf(new Int16Array(640).fill(loud ? 7_000 : 0), !loud));
    }, 40);
    mic.stop = () => {
      fake.micStopped += 1;
      clearInterval(timer);
    };
  },
  setMuted: muted => {
    fake.micMuted = muted;
  },
  stop: () => undefined,
};

const view = {
  state: talk === 'notinstalled' ? 'not_installed' : 'ready',
  machine: 'Studio Mac',
  label: 'Parakeet TDT 0.6B v3 (int8) with Silero voice detection',
  sizeBytes: 698_905_830,
  doneBytes: talk === 'notinstalled' ? 0 : 698_905_830,
  loaded: false,
};

/** The phone's own engine, scripted: each take "hears" one sentence while the microphone level is up, then goes quiet. */
const recognition = fakeRecognitionProvider({ endsOnStop: true });
let level = 0;
const analyser = {
  fftSize: 32,
  smoothingTimeConstant: 0,
  minDecibels: -90,
  maxDecibels: -10,
  getFloatTimeDomainData: (target: Float32Array) => target.fill(level),
};
const monitor: CaptureMonitor = { createAnalyser: () => ({ analyser, disconnect: () => undefined }) };
const meter: MicMeterPort = { open: async () => ({ monitor, release: () => undefined }) };
let takes = 0;
setInterval(() => {
  if (recognition.created <= takes) return;
  takes = recognition.created;
  recognition.begin();
  setTimeout(() => {
    level = 0.1;
    recognition.speak('Please check the build');
  }, 150);
  setTimeout(() => {
    level = 0;
  }, 700);
}, 50);

/** The phone's turns go to Conversation's outbox, not a route of the voice plugin's own: this one keeps what it was handed. */
const enqueueSend: EnqueueSend = async (_ferretId, text) => {
  fake.sent.push(text);
  return { queued: true };
};

const client = {
  call: async (route: string, init?: { body?: { message?: string; ferretId?: string; session?: string } }) => {
    if (route === 'POST /v1/voice/entry') {
      fake.entries.push({ ferretId: init?.body?.ferretId ?? '', session: init?.body?.session ?? '' });
      return { sent: true };
    }
    fake.reads += 1;
    if (talk === 'unreachable') throw new Error('offline');
    return view;
  },
  socket: (
    _route: string,
    _params: unknown,
    listeners: {
      onOpen?: () => void;
      onFrame: (frame: Uint8Array) => void;
      onClose: (reason: string, code?: number) => void;
    },
  ) => {
    // A real stream takes a session handshake to open, so every talk opens late: the panel is on (and says it is loading)
    // before the start record has gone, and a reply read in that gap (`speaking`) has to be held until it has, as a real
    // transport drops a frame sent before it opened.
    setTimeout(() => listeners.onOpen?.(), 400);
    const at = (ms: number, work: () => void) => setTimeout(work, ms);
    let tone: ReturnType<typeof setInterval> | undefined;
    return {
      send: (frame: string | Uint8Array) => {
        if (typeof frame !== 'string') return;
        if (fake.starts.length > 0) {
          // After the start record, a text frame is a line to speak or a hush.
          const line = decodeLineFrame(frame);
          if (line.t === 'hush') {
            fake.hushes += 1;
            fake.cuts.push(line.cut !== undefined && 'samples' in line.cut ? line.cut : null);
            if (tone !== undefined) clearInterval(tone);
            tone = undefined;
            return;
          }
          // A line taken back before it was heard is simply not spoken.
          if (line.t === 'drop') return;
          fake.lines.push(line.text);
          let sent = 0;
          tone = setInterval(() => {
            sent += 1;
            const last = sent >= 40;
            void tonePackets.then(packets =>
              listeners.onFrame(snapshot({ audio: { id: line.id, samples: 3_200, last } }, packets)),
            );
            if (sent >= 40 && tone !== undefined) clearInterval(tone);
          }, 200);
          return;
        }
        fake.starts.push(frame);
        replying = JSON.parse(frame).reply === 'machine';
        if (talk === 'refused') {
          at(100, () => {
            listeners.onFrame(
              snapshot({
                error: {
                  code: 'fleet_not_granted',
                  message: 'Voice chat needs permission to talk to ferrets on this machine as well.',
                },
              }),
            );
            listeners.onClose('voice chat needs the fleet permission as well', 4403);
          });
          return;
        }
        if (talk === 'lost') {
          listeners.onFrame(snapshot({ state: 'listening' }));
          at(600, () => listeners.onClose('lost', 1006));
          return;
        }
        listeners.onFrame(snapshot({ state: 'loading' }));
        at(150, () => listeners.onFrame(snapshot({ state: 'listening' })));
        at(300, () =>
          listeners.onFrame(snapshot({ state: 'hearing', turn: 1, words: words('please check the build', false) })),
        );
        if (talk === 'hearing') return;
        at(900, () =>
          listeners.onFrame(
            snapshot({
              state: 'listening',
              turn: 1,
              words: words('Please check the build and tell me what failed.', true),
              last: { turn: 1, outcome: 'sent' },
            }),
          ),
        );
      },
      close: (code?: number, reason?: string) => {
        fake.closed.push([code, reason]);
      },
    };
  },
};

const store = createVoiceModeStore();
/** The device's own voice is silent here: the proof is the machine's. */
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
flags.__read = () => controller.read('reply', '<voice>Let me check the build.</voice>');
flags.__reading = () => controller.getState().status;

/**
 * A stand-in for the chat composer's own layout rules (Conversation's `chat.css`: another package, reached only through its
 * contract, so it is copied here in small): the row, the docks (a column on the phone layout, no box on a desktop), a 36 px
 * button that is 44 px under a finger. Voice's own rules in `voice-mode.css` are written against these same class names.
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

/** A file on the stand-in composer's tray: ready once its (pretend) upload is done. */
interface Chip {
  readonly name: string;
  readonly ready: boolean;
}

/**
 * The stand-in composer, with the real one's markup for what voice mode touches (`composer.tsx`): a `form.fy-composer` whose Send
 * is `[data-composer-send]` (disabled while there is nothing to send, or a file is still uploading), the interrupt button
 * `[data-composer-interrupt]` while the ferret works with its empty held place `.fy-composer-slot` on a phone, an attach control
 * over a hidden file input, a paste and a drop that attach, a tray whose chip names its file in a `title`, and a dictation mic.
 * Enter is the real composer's default per device (`composerEnterAction`): it sends on a desktop keyboard and is a NEW LINE on a
 * touch phone, so a phone sends only through Send, or through the voice plugin's own Enter while voice mode is on. A send records what it was handed in `window.__fake.composed`.
 */
function StandInComposer({ working }: { readonly working: boolean }) {
  const [draft, setDraft] = useState('half a thought');
  const [chips, setChips] = useState<readonly Chip[]>([]);
  const fileInput = useRef<HTMLInputElement | null>(null);
  const active = useVoiceMode(store, 'ferret-1').active;
  const uploading = chips.some(chip => !chip.ready);
  const canSend = !uploading && (draft.trim() !== '' || chips.length > 0);
  const attach = (files: readonly File[]): void => {
    if (files.length === 0) return;
    const added = files.map(file => ({ name: file.name, ready: false }));
    setChips(current => [...current, ...added]);
    // The upload takes a moment, like a real one.
    setTimeout(
      () =>
        setChips(current =>
          current.map(chip => (added.some(a => a.name === chip.name) ? { ...chip, ready: true } : chip)),
        ),
      UPLOAD_MS,
    );
  };
  return (
    <form
      className="fy-composer"
      data-composer-dock-layout="stacked"
      data-composer-layout={phone ? 'phone' : undefined}
      data-fake-composer=""
      onDragOver={event => event.preventDefault()}
      onDrop={event => {
        event.preventDefault();
        attach(Array.from(event.dataTransfer.files));
      }}
      onSubmit={event => {
        event.preventDefault();
        if (!canSend) return;
        fake.composed.push({ words: draft.trim(), files: chips.map(chip => chip.name) });
        setDraft('');
        setChips([]);
      }}
    >
      {chips.length === 0 ? null : (
        <ul data-fake-tray="">
          {chips.map(chip => (
            <li key={chip.name}>
              <span title={chip.name}>{chip.name}</span> {chip.ready ? 'ready' : 'uploading'}
            </li>
          ))}
        </ul>
      )}
      <div className="fy-composer-row">
        <div className={phone ? 'fy-composer-dock' : undefined} data-composer-dock="start">
          <button
            aria-label="Attach"
            className="fy-composer-icon"
            onClick={() => fileInput.current?.click()}
            type="button"
          >
            +
          </button>
          <input
            aria-hidden="true"
            className="hidden"
            data-fake-file-input=""
            multiple
            onChange={event => {
              attach(Array.from(event.currentTarget.files ?? []));
              event.currentTarget.value = '';
            }}
            ref={fileInput}
            style={{ display: 'none' }}
            tabIndex={-1}
            type="file"
          />
          {active ? null : (
            <button aria-label="Dictate" className="fy-composer-icon" type="button">
              🎙
            </button>
          )}
        </div>
        <div className="fy-composer-input-layer">
          <textarea
            aria-label="Message"
            onChange={event => setDraft(event.target.value)}
            onKeyDown={event => {
              if (event.key !== 'Enter' || event.shiftKey || phone) return;
              event.preventDefault();
              event.currentTarget.form?.requestSubmit();
            }}
            onPaste={event => {
              const files = Array.from(event.clipboardData.files);
              if (files.length === 0) return;
              event.preventDefault();
              attach(files);
            }}
            rows={1}
            value={draft}
          />
        </div>
        <div className="fy-composer-dock" data-composer-dock="">
          <VoiceModeButton
            client={client as never}
            ferretId="ferret-1"
            // Nothing on this phone can listen when the machine has no speech: the notice with the install button.
            {...(talk === 'notinstalled' ? { phoneListens: () => 'none' as const } : {})}
            store={store}
          />
          {working ? (
            <button
              aria-label="Interrupt & send"
              className="fy-composer-interrupt"
              data-composer-interrupt=""
              type="button"
            >
              ⚡
            </button>
          ) : phone ? (
            <span aria-hidden="true" className="fy-composer-slot" data-composer-interrupt-slot="" />
          ) : null}
          <button
            aria-label="Send"
            className="fy-composer-send"
            data-composer-send=""
            disabled={!canSend}
            type="submit"
          >
            ↑
          </button>
        </div>
      </div>
    </form>
  );
}

function Scene() {
  const working = talk === 'working';
  return (
    <ReadAloudProvider controller={controller}>
      <style>{COMPOSER_STAND_IN}</style>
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
        <div style={{ flex: 1 }}>
          <p>Ferret: I will look at the build.</p>
        </div>
        <div className="fy-chat-input" style={{ width: narrow ? 360 : undefined }}>
          <VoiceModeSlot
            client={client as never}
            createMic={() => mic}
            createPlayer={() => createVoiceModePlayer(() => createPacketDecoder(browserOpusEnvironment(), PROBE_MS))}
            fallback={<StandInComposer working={working} />}
            ferretId="ferret-1"
            renderPhone={props => (
              <PhoneSession
                {...props}
                client={client as never}
                daemon={daemonConnection({ daemonId: 'd', baseUrl: 'http://127.0.0.1:1', deviceId: 'x' })}
                dictation={{ recognition, meter }}
                enqueueSend={enqueueSend}
                settings={{
                  ...DEFAULT_STT_SETTINGS,
                  engine: params.get('engine') === 'ondevice' ? 'parakeet-tdt-110m' : 'browser',
                  enhancement: false,
                }}
              />
            )}
            store={store}
            turn={{ state: working ? 'working' : 'your-turn', live: true }}
          />
        </div>
      </main>
    </ReadAloudProvider>
  );
}

const root = document.getElementById('root');
if (root !== null) createRoot(root).render(<Scene />);
