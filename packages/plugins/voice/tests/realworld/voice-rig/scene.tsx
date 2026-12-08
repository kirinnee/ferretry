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
import { splitVoice } from '@ferretry/plugin-conversation/contract';
import {
  DOWNLINK_UNIT_BYTES,
  UNIT_SAMPLES,
  decodeDownlinkUnit,
  decodeReplyDownlinkUnit,
  decodeUplinkUnit,
} from '../../../contract/index.ts';
import { VoiceModeButton } from '../../../app/components/voice-mode-button.tsx';
import { VoiceModeSlot } from '../../../app/components/voice-mode-panel.tsx';
import { createVoiceModeStore } from '../../../app/lib/voice-mode/voice-mode-store.ts';

const FERRET = 'rig-ferret';
/** Today's phone reader samples the transcript this often (`live-events.ts`: "sampled at the stream's 500 ms", D). */
const POLL_MS = 500;

interface Cfg {
  readonly ws: string;
  readonly transcript: string;
}

export interface RigLog {
  /** Every unit the phone SENT up: when, and how loud (RMS 0..1). */
  uplink: { at: number; rms: number }[];
  /** Every downlink frame: when it arrived, the stream's state, and whether (and where) it holds a non-zero sample. */
  frames: { at: number; state: string; turn: number; bytes: number; firstNonZero: number }[];
  /** `AudioBufferSourceNode.start/stop`: the moment of the call, and (start) when the sound is scheduled to be HEARD. */
  audio: { kind: 'start' | 'stop'; at: number; heardAt?: number; seconds?: number }[];
  /** The phone's transcript polls: when it asked, when it answered, and the rows it was told. */
  polls: { at: number; doneAt: number; rows: number; lines: number; failed?: string }[];
  /** Panel/store state edges (a handoff to the phone's own engine shows here). */
  store: { at: number; active: boolean; engine: string; banner: string | null; notice: string | null }[];
  /** Live lines: handed to the voice, and what became of each. */
  lines: { at: number; id: string; what: string }[];
  closed: { at: number; code: number; reason: string }[];
}

const now = (): number => performance.timeOrigin + performance.now();
const cfg = (globalThis as unknown as { __cfg: Cfg }).__cfg;
const log: RigLog = { uplink: [], frames: [], audio: [], polls: [], store: [], lines: [], closed: [] };
(globalThis as unknown as { __rig: RigLog }).__rig = log;

const rmsOf = (pcm: Int16Array): number => {
  let energy = 0;
  for (const sample of pcm) energy += (sample / 32768) ** 2;
  return Math.sqrt(energy / Math.max(1, pcm.length));
};

// The microphone's units as they LEAVE the phone: this is the rig's own "when was the last word said".
const send = WebSocket.prototype.send;
WebSocket.prototype.send = function patched(this: WebSocket, data: string | ArrayBufferLike | Blob | ArrayBufferView) {
  if (typeof data !== 'string' && !(data instanceof Blob)) {
    const bytes = ArrayBuffer.isView(data)
      ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
      : new Uint8Array(data);
    if (bytes.byteLength >= UNIT_SAMPLES * 2) {
      try {
        log.uplink.push({ at: now(), rms: rmsOf(decodeUplinkUnit(bytes).pcm) });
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
    ws.onmessage = event => {
      if (typeof event.data === 'string') return listeners.onFrame(event.data);
      const frame = new Uint8Array(event.data as ArrayBuffer);
      try {
        const reply = frame.byteLength === DOWNLINK_UNIT_BYTES ? undefined : decodeReplyDownlinkUnit(frame);
        const snapshot = reply === undefined ? decodeDownlinkUnit(frame) : reply.snapshot;
        const firstNonZero = reply === undefined ? -1 : reply.pcm.findIndex(sample => sample !== 0);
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

const store = createVoiceModeStore();
store.subscribe(() => {
  const state = store.get(FERRET);
  log.store.push({ at: now(), active: state.active, engine: state.engine, banner: state.banner, notice: state.notice });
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
    })
    .catch((failure: unknown) =>
      log.polls.push({
        at,
        doneAt: now(),
        rows: 0,
        lines: 0,
        failed: failure instanceof Error ? failure.message : 'failed',
      }),
    )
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
