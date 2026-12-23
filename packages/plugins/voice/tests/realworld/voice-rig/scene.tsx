/**
 * The page half of the voice rig: the SHIPPED voice mode (`VoiceModeButton` + `VoiceModeSlot` with the browser's real
 * microphone) on a phone-shaped link, plus a RECORDER that stamps what only the phone can see. It also stands in for the
 * phone's reader of the ferret's reply as it is TODAY: every 500 ms (`live-events.ts`, D) it asks the rig's transcript for
 * new rows, cuts the finished `<voice>` lines out of them and hands each to the panel's live sink, which sends the `speak`
 * frame up and plays the audio that comes back. Bundled by `world.ts`; never part of the app.
 *
 * Every stamp is epoch milliseconds (`performance.timeOrigin + performance.now()`), the host's clock too, so a phone stamp
 * and a machine stamp subtract (same box). Nothing leaves this file except through `window.__rig`.
 */
import { createRoot } from 'react-dom/client';
import { publishLinkMode } from '@ferretry/plugin-connections/contract';
import { splitVoice } from '@ferretry/plugin-conversation/contract';
import {
  decodeDownlinkUnit,
  decodeUplinkUnit,
  downlinkUnitBytesOf,
  type LinkClass,
  uplinkUnitBytesOf,
} from '../../../contract/index.ts';
import { createPacketDecoder, type PacketDecoder } from '../../../app/lib/stream/opus-decoder.ts';
import { VoiceModeButton } from '../../../app/components/voice-mode-button.tsx';
import { provideMicWorklet } from '../../../app/lib/stream/mic-source.ts';
import { VoiceModeSlot } from '../../../app/components/voice-mode-panel.tsx';
import { createVoiceModeStore } from '../../../app/lib/voice-mode/voice-mode-store.ts';

const FERRET = 'rig-ferret';
/** Today's phone reader samples the transcript this often (`live-events.ts`: "sampled at the stream's 500 ms", D). */
const POLL_MS = 500;

interface Cfg {
  readonly ws: string;
  readonly transcript: string;
  readonly reader?: 'script' | 'worklet';
  readonly hold?: { readonly ms: number; readonly everyMs: number };
  /** The worklet's address is one the server does not have: the load fails. */
  readonly brokenWorklet?: boolean;
}

export interface RigLog {
  /** Every unit the phone SENT up: when, and how loud (RMS 0..1). */
  uplink: { at: number; rms: number; control?: string }[];
  /** Every downlink frame: when it arrived, the stream's state, and whether (and where) it holds a non-zero sample. */
  frames: { at: number; state: string; turn: number; bytes: number; firstNonZero: number }[];
  /** `AudioBufferSourceNode.start/stop`: the moment of the call, and (start) when the sound is scheduled to be HEARD. */
  audio: { kind: 'start' | 'stop'; at: number; heardAt?: number; seconds?: number }[];
  /** The phone's transcript polls: when it asked, when it answered, and the rows it was told. */
  polls: { at: number; doneAt: number; rows: number; lines: number; failed?: string }[];
  /** Panel/store state edges (voice mode has one engine, the machine: a lost stream shows as a reopen, never a hand-off). */
  store: { at: number; active: boolean; notice: string | null }[];
  /** Live lines: handed to the voice, and what became of each. */
  lines: { at: number; id: string; what: string }[];
  closed: { at: number; code: number; reason: string }[];
  /** Link-mode edges the rig's stand-in for Connections' detector published (it starts `normal`). */
  link: { at: number; mode: 'normal' | 'saver'; why: string }[];
  /** Kept empty: voice mode has no phone engine to hand the loop to (r11 S3). */
  phone: { at: number; banner: string }[];
}

const now = (): number => performance.timeOrigin + performance.now();
/** The classes a page opens its stream in: a frame's size tells which one it is in (the page decides; the shipped build opens in `clean`). */
const CLASSES: readonly LinkClass[] = ['clean', 'a'];
const upClassOf = (bytes: number): LinkClass | undefined => CLASSES.find(c => uplinkUnitBytesOf(c) === bytes);
const downClassOf = (bytes: number): LinkClass | undefined => CLASSES.find(c => downlinkUnitBytesOf(c) === bytes);
/** The page's own Opus decoder, to read how loud each unit it sent was. */
const listener: Promise<PacketDecoder> = createPacketDecoder();
const cfg = (globalThis as unknown as { __cfg: Cfg }).__cfg;
// The shipped reader switch, and where the build would have put the worklet (the rig serves it under the allowed name).
if (cfg.reader !== undefined) localStorage.setItem('fy-voice-reader', cfg.reader);
provideMicWorklet(
  async () => (cfg.brokenWorklet === true ? '/assets/mic-worklet-gone.js' : '/assets/mic-worklet-rig.js'),
  line => console.info(line),
);
/** A busy page: from the first unit it sends, the main thread is held `hold.ms` every `hold.everyMs`. */
let holding = false;
const holdPage = (): void => {
  const hold = cfg.hold;
  if (hold === undefined || holding) return;
  holding = true;
  const tick = (): void => {
    const end = performance.now() + hold.ms;
    while (performance.now() < end) {
      // held
    }
    setTimeout(tick, Math.max(0, hold.everyMs - hold.ms));
  };
  setTimeout(tick, Math.max(0, hold.everyMs - hold.ms));
};
const log: RigLog = {
  uplink: [],
  frames: [],
  audio: [],
  polls: [],
  store: [],
  lines: [],
  closed: [],
  link: [],
  phone: [],
};
(globalThis as unknown as { __rig: RigLog }).__rig = log;

const rmsOf = (pcm: Int16Array): number => {
  let energy = 0;
  for (const sample of pcm) energy += (sample / 32768) ** 2;
  return Math.sqrt(energy / Math.max(1, pcm.length));
};

// The microphone's units as they LEAVE the phone: this is the rig's own "when was the last word said".
const send = WebSocket.prototype.send;
let sendsLogged = 0;
WebSocket.prototype.send = function patched(this: WebSocket, data: string | ArrayBufferLike | Blob | ArrayBufferView) {
  if (sendsLogged < 6) {
    sendsLogged += 1;
    const size =
      typeof data === 'string'
        ? `text ${String(data.length)}`
        : data instanceof Blob
          ? `blob ${String(data.size)}`
          : `bytes ${String(ArrayBuffer.isView(data) ? data.byteLength : data.byteLength)}`;
    console.info(`rig: send ${size} (units are ${CLASSES.map(c => String(uplinkUnitBytesOf(c))).join(' or ')} bytes)`);
  }
  if (typeof data !== 'string' && !(data instanceof Blob)) {
    const bytes = ArrayBuffer.isView(data)
      ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
      : new Uint8Array(data);
    const upClass = upClassOf(bytes.byteLength);
    if (upClass !== undefined) {
      try {
        // The unit leaves now; how loud it was is read back from its Opus packet by the page's own decoder (a moment later).
        const entry: RigLog['uplink'][number] = { at: now(), rms: 0 };
        log.uplink.push(entry);
        holdPage();
        const { packet, control } = decodeUplinkUnit(upClass, bytes);
        entry.control = control;
        if (packet.length > 0)
          void listener
            .then(decoder => decoder.decode(packet))
            .then(floats => {
              entry.rms = rmsOf(Int16Array.from(floats, sample => Math.round(sample * 32768)));
            });
      } catch {
        // Not a unit: nothing to stamp.
      }
    }
  }
  return send.call(this, data as never);
};

// What the phone does with the sound: when it is told to start and to stop.
const proto = AudioBufferSourceNode.prototype;
const start = proto.start;
const stop = proto.stop;
proto.start = function patchedStart(this: AudioBufferSourceNode, when?: number, ...rest: [number?, number?]) {
  const at = now();
  const context = this.context;
  log.audio.push({
    kind: 'start',
    at,
    heardAt:
      at + Math.max(0, ((when ?? 0) - context.currentTime + ((context as AudioContext).outputLatency ?? 0)) * 1000),
    seconds: this.buffer?.duration ?? 0,
  });
  return start.call(this, when, ...rest);
};
proto.stop = function patchedStop(this: AudioBufferSourceNode, when?: number) {
  log.audio.push({ kind: 'stop', at: now() });
  return stop.call(this, when);
};

const client = {
  call: async () => ({
    state: 'ready',
    machine: 'rig machine',
    label: 'voice rig',
    sizeBytes: 1,
    doneBytes: 1,
    loaded: true,
  }),
  socket: (
    _route: string,
    _params: unknown,
    listeners: {
      onOpen?: () => void;
      onFrame: (frame: string | Uint8Array) => void;
      onClose: (reason: string, code?: number) => void;
    },
  ) => {
    const ws = new WebSocket(cfg.ws);
    ws.binaryType = 'arraybuffer';
    ws.onopen = () => listeners.onOpen?.();
    let received = 0;
    ws.onmessage = event => {
      if (received < 4) {
        received += 1;
        console.info(
          `rig: got ${typeof event.data === 'string' ? `text ${event.data.slice(0, 80)}` : `bytes ${String((event.data as ArrayBuffer).byteLength)}`}`,
        );
      }
      if (typeof event.data === 'string') return listeners.onFrame(event.data);
      const frame = new Uint8Array(event.data as ArrayBuffer);
      try {
        const downClass = downClassOf(frame.byteLength);
        if (downClass === undefined) throw new Error('not a unit');
        const { snapshot, packets } = decodeDownlinkUnit(downClass, frame);
        const firstNonZero = packets.length === 0 ? -1 : 0;
        log.frames.push({
          at: now(),
          state: snapshot.state,
          turn: snapshot.turn,
          bytes: frame.byteLength,
          firstNonZero,
        });
      } catch {
        // The stream itself ends a frame it cannot read; the recorder only stamps.
      }
      return listeners.onFrame(frame);
    };
    ws.onclose = event => {
      log.closed.push({ at: now(), code: event.code, reason: event.reason });
      listeners.onClose(event.reason, event.code);
    };
    return {
      send: (frame: string | Uint8Array) => ws.send(frame as string | ArrayBuffer),
      close: (code?: number, reason?: string) => ws.close(code, reason),
    };
  },
};

// A STAND-IN for Connections' link-quality detector (D: `connections/app/features/link-quality/detector.ts`: round trips
// over 600 ms for 30 s). The rig has no Connections, so without a published mode the panel can never hand off
// (`useLinkMode()` stays `normal`). The rig's round trips are the transcript polls over the shaped link; a failed poll counts
// as bad. The 2-drops-in-5-min and browser-hint triggers are NOT modelled (G).
const RTT_BAD_MS = 600;
const RTT_BAD_FOR_MS = 30_000;
let linkMode: 'normal' | 'saver' = 'normal';
let badSince: number | undefined;
const linkListeners = new Set<() => void>();
publishLinkMode({
  linkMode: () => linkMode,
  subscribe: listener => {
    linkListeners.add(listener);
    return () => linkListeners.delete(listener);
  },
});
const seeRoundTrip = (rttMs: number | undefined): void => {
  const at = now();
  if (rttMs !== undefined && rttMs <= RTT_BAD_MS) badSince = undefined;
  else badSince ??= at;
  const next = badSince !== undefined && at - badSince >= RTT_BAD_FOR_MS ? 'saver' : 'normal';
  if (next === linkMode) return;
  linkMode = next;
  log.link.push({
    at,
    mode: next,
    why: rttMs === undefined ? 'a poll failed' : `poll round trip ${rttMs.toFixed(0)} ms`,
  });
  for (const listener of linkListeners) listener();
};

const store = createVoiceModeStore();
store.subscribe(() => {
  const state = store.get(FERRET);
  log.store.push({ at: now(), active: state.active, notice: state.notice });
});

// The phone's reader of the ferret's reply, as it is today: sample the transcript, say each finished `<voice>` line.
let after = 0;
let polling = false;
let said = 0;
setInterval(() => {
  if (polling || !store.get(FERRET).active) return;
  polling = true;
  const at = now();
  void fetch(`${cfg.transcript}?after=${String(after)}`)
    .then(async response => (await response.json()) as { rows: { n: number; id: string; text: string }[] })
    .then(({ rows }) => {
      let lines = 0;
      for (const row of rows) {
        after = Math.max(after, row.n);
        const closed = splitVoice(row.text).filter(piece => piece.kind === 'voice' && !piece.open);
        closed.forEach((piece, index) => {
          const id = `${row.id}#${String(index)}`;
          const accepted = store
            .live(FERRET)
            ?.say({ id, text: piece.text, kind: said === 0 ? 'first' : 'line' }, outcome =>
              log.lines.push({ at: now(), id, what: outcome }),
            );
          log.lines.push({ at: now(), id, what: accepted === true ? 'said' : 'refused' });
          if (accepted === true) said += 1;
          lines += 1;
        });
      }
      log.polls.push({ at, doneAt: now(), rows: rows.length, lines });
      seeRoundTrip(now() - at);
    })
    .catch((failure: unknown) => {
      log.polls.push({
        at,
        doneAt: now(),
        rows: 0,
        lines: 0,
        failed: failure instanceof Error ? failure.message : 'failed',
      });
      seeRoundTrip(undefined);
    })
    .finally(() => {
      polling = false;
    });
}, POLL_MS);

const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <main style={{ padding: 16 }}>
      <VoiceModeSlot
        client={client as never}
        fallback={
          <div data-fake-composer="">
            <textarea aria-label="Message" defaultValue="" />
            <VoiceModeButton client={client as never} ferretId={FERRET} store={store} />
          </div>
        }
        ferretId={FERRET}
        store={store}
        turn={{ state: 'your-turn', live: true }}
      />
    </main>,
  );
