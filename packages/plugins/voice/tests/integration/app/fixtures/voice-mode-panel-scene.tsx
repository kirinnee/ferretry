/**
 * Voice mode's runner (`VoiceModeSlot`) and the Talk controls (`VoiceModeButton`: waveform, two mutes, Stop) beside a stand-in
 * composer, over a fake machine. There is no panel: the composer is always shown.
 * `?theme=<family>-<mode>&talk=hearing|working|refused|notinstalled|speaking|lost|unreachable|slow|stopped`. `stopped`: the ferret is stopped until Resume is pressed (the machine then reads it as running). `slow`: the link is in high
 * performance mode (what Connections publishes), and voice mode stays on the machine, in the smallest stream class. `lost`: the machine drops the first stream
 * mid-chat and the panel reopens it ("Reconnecting…"); `unreachable`: the machine cannot be reached on press (a notice with Retry).
 * Voice mode never uses this phone's own speech recognition. The stand-in composer is a text box holding the draft
 * "half a thought" and a Send button, so the page can prove the SAME box (draft intact) is there the whole time. A fake microphone sends silent units (loud ones once `window.__loud` is set: the person
 * talking); nothing here records audio. `speaking`: `window.__read()` hands a reply to the page's read-aloud controller and the
 * fake machine answers each line it is sent with a quiet tone, at the speed it plays, until it is hushed.
 * `&lock=unavailable|ask` (with `talk=lines`): the speaker lock cannot run, or asks who spoke. `&line=no_memory|too_slow|hear|resume`: which line stands
 * above the composer beside it. The computer then has a long name.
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
import { PANEL_CLASS, downUnit, unitOf } from '../../../support/app/stream-wire.ts';
import { ReadAloudProvider } from '../../../../app/hooks/use-read-aloud.ts';
import { createReadAloud } from '../../../../app/lib/voice-chat/read-aloud.ts';
import { publishLinkMode } from '@ferretry/plugin-connections/contract';
import { VoiceModeButton } from '../../../../app/components/voice-mode-button.tsx';
import { VoiceModeSlot } from '../../../../app/components/voice-mode-panel.tsx';
import { registerSpeakerLock } from '../../../../app/features/speaker-lock/speaker-lock.tsx';
import { silentVoice } from '../../../../app/lib/voice-chat/silent-voice.ts';
import { createVoiceModeStore, useVoiceMode } from '../../../../app/lib/voice-mode/voice-mode-store.ts';
import type { MicSource } from '../../../../app/lib/stream/voice-stream.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const talk = params.get('talk') ?? 'hearing';
/** The drawer-width composer (what a phone gets), as the app stamps it; the desktop's is the plain row. */
const phone = params.get('phone') === '1';
/** A desktop-layout composer in a narrow box (a side pane): the row cannot hold the field and the voice controls together. */
const narrow = params.get('narrow') === '1';
/** `talk=lines`: the note or the question of the speaker lock, and the line that stands with it. */
const lock = params.get('lock');
const line = params.get('line');
/** How long a (pretend) upload takes. */
const UPLOAD_MS = 300;
if (talk === 'slow') publishLinkMode({ linkMode: () => 'saver', subscribe: () => () => undefined });

const fake = {
  starts: [] as string[],
  units: 0,
  closed: [] as unknown[],
  micStopped: 0,
  /** How many times Talk started the install of the machine's speech. */
  installs: 0,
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
  /** The person's presses on a line above the composer, by name. */
  pressed: [] as string[],
  /** What the stand-in composer sent: the typed words and the names of the files on its tray. */
  composed: [] as { words: string; files: string[] }[],
  /** How many sounds the page's player has scheduled on its own audio context so far (decoding is async and can be slow on a loaded runner). */
  sounds: 0,
  /** How many times the page paused the reply in place (`AudioContext.suspend`): sound over the reply only pauses it. */
  suspends: 0,
  /** The machine's live words for a turn the person is saying over the reply: the test calls it, as the speech engine would. */
  deliver: undefined as ((text: string) => void) | undefined,
  /** The microphone unit (counted from the first this page ever made) in which the person began talking: where a speech engine would place it. */
  loudFrom: undefined as number | undefined,
  /** The audio context's own time when last read: it stays 0 in a browser with no running audio clock (a headless one with no output). */
  clock: 0,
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
const suspendContext = AudioContext.prototype.suspend;
AudioContext.prototype.suspend = function suspend(this: AudioContext) {
  fake.suspends += 1;
  return suspendContext.call(this);
};
const flags = window as unknown as { __loud?: boolean; __read?: () => void; __reading?: () => string };

/** Whether the stream asked for the reply voice: its snapshots then say it is ready. */
let replying = false;
/**
 * The newest turn this fake machine has told of. A real machine's every snapshot carries it (a sound unit after turn 1 still says
 * turn 1); which turns were said over the reply the page decides from where their speech `began`, never from this number.
 */
let machineTurn = 0;
const snapshot = (patch: Partial<StreamSnapshot>, packets: readonly Uint8Array[] = []): Uint8Array => {
  machineTurn = Math.max(machineTurn, patch.turn ?? machineTurn);
  const why = line === 'no_memory' || line === 'too_slow' ? line : undefined;
  const told: Partial<StreamSnapshot> = {
    turn: machineTurn,
    ...(lock === 'unavailable'
      ? { speaker: { lock } }
      : lock === 'ask'
        ? { speaker: { lock: 'learning', ask: 1 } }
        : {}),
    ...patch,
  };
  if (replying && why !== undefined) return downUnit({ ...told, reply: 'absent', replyWhy: why }, packets, PANEL_CLASS);
  return downUnit(replying ? { ...told, reply: 'ready' } : told, packets, PANEL_CLASS);
};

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
const words = (text: string, final: boolean, turn = 1) => ({
  turn,
  rev: final ? 2 : 1,
  offset: 0,
  total: text.length,
  text,
  final,
});

const mic: MicSource = {
  start: async (onUnit, _class, _failed, onState) => {
    if (line === 'resume')
      setTimeout(() => onState?.({ paused: true, failure: 'Another app has the microphone.' }), 600);
    const timer = setInterval(() => {
      fake.units += 1;
      // Like the real microphone: a muted one makes silence whatever is said in the room.
      const loud = flags.__loud === true && !fake.micMuted;
      if (!loud) fake.loudFrom = undefined;
      else fake.loudFrom ??= fake.units - 1;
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
  resume: async () => void fake.pressed.push('resume'),
  stop: () => undefined,
};

const view = {
  state: talk === 'notinstalled' ? 'not_installed' : 'ready',
  machine: talk === 'lines' ? 'Studio Mac in the back room' : 'Studio Mac',
  label: 'Parakeet TDT 0.6B v3 (int8) with Silero voice detection',
  sizeBytes: 698_905_830,
  doneBytes: talk === 'notinstalled' ? 0 : 698_905_830,
  loaded: false,
};

/** Whether Ferrets still reads the ferret as stopped (`talk=stopped`, until Resume). */
let ferretStopped = talk === 'stopped';
const client = {
  call: async (route: string) => {
    if (route === 'GET /v1/ferrets/:ferretId') return { state: ferretStopped ? 'stopped' : 'idle' };
    if (route === 'POST /v1/ferrets/:ferretId/resume') {
      ferretStopped = false;
      return {};
    }
    fake.reads += 1;
    if (route === 'POST /v1/voice/engine/install') fake.installs += 1;
    if (talk === 'unreachable') throw new Error('offline');
    // Talk starts the install of speech the machine does not have (r11 D2): it is going, 30% down.
    if (route === 'POST /v1/voice/engine/install' || (talk === 'notinstalled' && fake.installs > 0))
      return { ...view, state: 'installing', doneBytes: 209_671_749 };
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
    /** This socket has said its start record (a reopened stream is a new socket). */
    let started = false;
    /** The page's microphone unit (on the count above) that was this stream's first: the machine counts a stream's units from 0. */
    let firstUnit: number | undefined;
    // Placed where the talking began, on this stream's count, as the real machine places a turn's speech (`began`).
    fake.deliver = text => {
      const began = fake.loudFrom === undefined || firstUnit === undefined ? undefined : fake.loudFrom - firstUnit;
      listeners.onFrame(
        snapshot({
          state: 'hearing',
          turn: 2,
          ...(began === undefined ? {} : { began }),
          words: words(text, false, 2),
        }),
      );
    };
    return {
      send: (frame: string | Uint8Array) => {
        if (typeof frame !== 'string') {
          firstUnit ??= fake.units - 1;
          return;
        }
        if (started) {
          // After the start record, a text frame is an answer to the lock's question, a line to speak or a hush.
          if (frame.includes('"t":"speaker"')) return void fake.pressed.push('answer');
          const line = decodeLineFrame(frame);
          if (line.t === 'hush') {
            fake.hushes += 1;
            fake.cuts.push(line.cut !== undefined && 'samples' in line.cut ? line.cut : null);
            if (tone !== undefined) clearInterval(tone);
            tone = undefined;
            return;
          }
          // A line taken back before it was heard is simply not spoken.
          if (line.t === 'drop' || line.t === 'played') return;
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
        started = true;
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
        // `lost`: only the first stream drops; the one the panel reopens stays up.
        if (talk === 'lost' && fake.starts.length === 1) {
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
              // A turn that ends as SENT while the reading plays ends that reading for good (owner 2026-12-24: "even when a new message arrives, it
              // does read the previous message"). The `speaking` scene proves talking over a reading, so its turn 1 has no end that lands over it.
              ...(talk === 'speaking' ? {} : { last: { turn: 1, outcome: 'sent' as const } }),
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
if (lock !== null) registerSpeakerLock(store);
if (line === 'hear') silentVoice.set(() => void fake.pressed.push('hear'));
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
      data-composer-size="compact"
      data-composer-empty={draft.trim() === '' ? '' : undefined}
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
          <VoiceModeButton client={client as never} ferretId="ferret-1" store={store} />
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

/** What the Talk button tells a screen reader and shows as its tooltip: drawn out loud only for `talk=stopped`, so a picture can show it. */
function TalkSentence() {
  const status = useVoiceMode(store, 'ferret-1');
  return (
    <p data-scene-sentence="" style={{ margin: 0 }}>
      Talk button says: {status.active ? status.status.sentence : 'Start voice mode'}
    </p>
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
          <p data-scene-message="">Ferret: I will look at the build.</p>
        </div>
        {talk === 'stopped' ? <TalkSentence /> : null}
        <div className="fy-chat-input" style={{ width: narrow ? 360 : undefined }}>
          <VoiceModeSlot
            client={client as never}
            createMic={() => mic}
            createPlayer={() => createVoiceModePlayer(() => createPacketDecoder(browserOpusEnvironment(), PROBE_MS))}
            fallback={<StandInComposer working={working} />}
            ferretId="ferret-1"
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
