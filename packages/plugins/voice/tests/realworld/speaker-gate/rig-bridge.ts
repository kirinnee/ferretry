/**
 * The speaker gate's bridge: the daemon's REAL `VoiceStream` behind a WebSocket a REAL Chrome connects to (the voice rig's bridge, `voice-rig/
 * world.ts`, with three additions that file does not have): the stream gets the machine's speaker embedder; the page's start record can be
 * given the `speaker` field (so the gate can run a page that does not send it yet, and turn the lock off for the same clips); and every
 * snapshot is read into a `Tracker`, with the answer frame sent back when the person answers. Test-only.
 */
import type { SocketDownstream } from '@ferretry/kernel/contract';
import type { SpeakerAnswer, SpeakerEmbedder } from '../../../contract/speaker.ts';
import { encodeSpeakerFrame } from '../../../contract/speaker-frame.ts';
import { VoiceStream, type StreamParts } from '../../../daemon/lib/stream/session.ts';
import { realCodecs } from '../../support/daemon/stream-codec.ts';
import { decodeUplinkUnit, type LinkClass } from '../../../contract/index.ts';
import { openRealCodec } from '../../support/daemon/stream-codec.ts';
import { type Engines, epoch, newNonce, realClock, snapshotOf } from '../voice-rig/world.ts';
import { type Ask, Tracker } from './track.ts';

export interface GateBridge {
  readonly port: number;
  /** A new run: a fresh tracker; `lock` is the `speaker` value the start record is given (`undefined`: the page's own). */
  begin(streamId: string, lock: 'on' | 'off' | undefined, onAsk: (ask: Ask) => void): void;
  /** The person's answer to a question. */
  answer(ask: number, answer: SpeakerAnswer): void;
  /** The units the machine has received, and what it sent. */
  readonly state: () => {
    readonly units: number;
    readonly tracker: Tracker;
    readonly sent: readonly { at: number; message: string; sendId: string }[];
    /** What the phone sent up, decoded (after the browser's own processing): one 40 ms unit after another from the first one. */
    readonly uplinkPcm: () => Float32Array;
  };
  agentSays(text: string): void;
  stop(): void;
}

export function startGateBridge(
  engines: Pick<Engines, 'speech' | 'reply'>,
  scene: { css: string; js: string },
  embedder: SpeakerEmbedder | undefined,
): GateBridge {
  let tracker = new Tracker();
  let sent: { at: number; message: string; sendId: string }[] = [];
  let units = 0;
  let streamId = 'gate';
  let lock: 'on' | 'off' | undefined;
  let onAsk: (ask: Ask) => void = () => undefined;
  let rows: { n: number; id: string; text: string }[] = [];
  let live: VoiceStream | undefined;
  let tapClass: LinkClass | undefined;
  let tapCodec: ReturnType<typeof openRealCodec> | undefined;
  let tapped: Int16Array[] = [];
  const cors = { 'access-control-allow-origin': '*' };
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: (request, bun) => {
      const url = new URL(request.url);
      if (url.pathname === '/stream') return bun.upgrade(request) ? undefined : new Response('no', { status: 400 });
      if (url.pathname === '/transcript') {
        const after = Number(url.searchParams.get('after') ?? '0');
        return Response.json({ rows: rows.filter(row => row.n > after) }, { headers: cors });
      }
      if (url.pathname === '/app.js') return new Response(scene.js, { headers: { 'content-type': 'text/javascript' } });
      const config = (globalThis as unknown as { __rigConfig?: string }).__rigConfig ?? '{}';
      return new Response(
        `<!doctype html><html><head><meta charset="utf-8"><style>${scene.css}</style></head><body><div id="root"></div><script>window.__cfg=${config}</script><script type="module" src="/app.js"></script></body></html>`,
        { headers: { 'content-type': 'text/html' } },
      );
    },
    websocket: {
      open: async ws => {
        const downstream: SocketDownstream = {
          send: frame => {
            const bytes = frame as Uint8Array;
            const { snapshot } = snapshotOf(bytes);
            const raised = tracker.onSnapshot(snapshot, units, epoch());
            if (raised !== undefined) onAsk(raised);
            ws.send(bytes);
            return bytes.byteLength;
          },
          close: () => undefined,
          bufferedBytes: () => ws.getBufferedAmount(),
        };
        const stream = new VoiceStream({
          engine: engines.speech,
          reply: engines.reply,
          clock: realClock as never,
          codecs: realCodecs(),
          downstream,
          streamId,
          nonce: newNonce,
          send: async (_ferret, message, sendId) => {
            sent.push({ at: epoch(), message, sendId });
            return { ok: true };
          },
          mayChat: () => true,
          resolveFerret: async reference => reference,
          recordSent: () => undefined,
          claimFerret: () => () => undefined,
          onEnd: () => undefined,
          log: { info: () => undefined },
          ...(embedder === undefined ? {} : { speaker: embedder }),
        } as StreamParts);
        live = stream;
        await stream.open();
      },
      message: (_ws, message) => {
        if (typeof message === 'string') {
          let text = message;
          try {
            const frame = JSON.parse(message) as { t?: string };
            if (frame.t === 'start' && lock !== undefined) text = JSON.stringify({ ...frame, speaker: lock });
            if (frame.t === 'start') {
              tapClass = (frame as { class?: LinkClass }).class ?? 'a';
              tapCodec = openRealCodec(tapClass);
            }
          } catch {
            // The stream reports a frame it cannot read.
          }
          live?.fromClient(text);
        } else {
          units += 1;
          const bytes = new Uint8Array(message);
          if (tapClass !== undefined && tapCodec !== undefined) {
            try {
              const unit = decodeUplinkUnit(tapClass, bytes);
              tapped.push(unit.packet.byteLength === 0 ? new Int16Array(640) : tapCodec.decode(unit.packet));
            } catch {
              tapped.push(new Int16Array(640));
            }
          }
          live?.fromClient(bytes);
        }
      },
      close: () => {
        live?.close();
        live = undefined;
      },
    },
  });
  return {
    port: server.port ?? 0,
    begin: (id, mode, raised) => {
      streamId = id;
      lock = mode;
      onAsk = raised;
      rows = [];
      sent = [];
      units = 0;
      tapped = [];
      tracker = new Tracker();
    },
    answer: (ask, answer) => {
      live?.fromClient(encodeSpeakerFrame({ t: 'speaker', ask, answer }));
      tracker.answered(ask, answer, units);
    },
    state: () => ({
      units,
      tracker,
      sent,
      uplinkPcm: () => {
        const out = new Float32Array(tapped.reduce((total, unit) => total + unit.length, 0));
        let at = 0;
        for (const unit of tapped) {
          for (const sample of unit) out[at++] = sample / 32768;
        }
        return out;
      },
    }),
    agentSays: text => {
      rows.push({ n: rows.length + 1, id: `row-${String(rows.length + 1)}`, text });
    },
    stop: () => server.stop(true),
  };
}
