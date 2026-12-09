import { type LinkClass, UNIT_SAMPLES } from '../../../contract/index.ts';
import type { OpusCall, OpusReply } from '../host/opus-protocol.ts';
import type { RequestThread } from '../engine/ports.ts';

/**
 * THE STREAM'S SOUND CODEC, as the stream sees it: packets in, samples out, and samples in, packets out. The work is done by the
 * Voice host's opus program on its real-time lane (one channel per stream); this is only the thin end on the daemon's side, so
 * the daemon's thread copies bytes and never decodes or encodes a sound.
 */
export interface StreamCodec {
  /** Uplink packets in order to 16 kHz samples (640 for each 40 ms packet). */
  decode(packets: readonly Uint8Array[]): Promise<Int16Array>;
  /** Samples (any length: the last frame is zero padded) to one 40 ms packet per frame, in order. */
  encode(samples: Int16Array): Promise<Uint8Array[]>;
  /** The stream is over: its codec is released. */
  close(): void;
}

/** Opens the codec of one stream, in a class (its bitrate). */
export interface CodecPort {
  open(linkClass: LinkClass): StreamCodec;
}

export type OpusThread = RequestThread<OpusCall, OpusReply & { readonly ok: true }>;

/**
 * The codec over one host channel, opened on the FIRST call (a stream nobody speaks on, or that never hears a reply, never starts
 * the host's opus program, and never pays for loading it). A failure to open is seen by that call, like every other host channel.
 */
export function codecOverThread(source: OpusThread | (() => OpusThread), linkClass: LinkClass): StreamCodec {
  let held: { readonly thread: OpusThread; readonly opened: Promise<unknown> } | undefined;
  const ready = (): { readonly thread: OpusThread; readonly opened: Promise<unknown> } => {
    if (held === undefined) {
      const thread = typeof source === 'function' ? source() : source;
      held = { thread, opened: thread.call({ kind: 'opus.open', class: linkClass }) };
      held.opened.catch(() => undefined);
    }
    return held;
  };
  return {
    async decode(packets) {
      const { thread, opened } = ready();
      await opened;
      const joined = new Uint8Array(packets.reduce((sum, packet) => sum + packet.length, 0));
      let at = 0;
      for (const packet of packets) {
        joined.set(packet, at);
        at += packet.length;
      }
      const reply = await thread.call({
        kind: 'opus.decode',
        packets: joined,
        lengths: packets.map(packet => packet.length),
      });
      if (reply.kind !== 'opus.decode') throw new Error('the sound codec answered something else');
      const bytes = reply.samples.slice();
      return new Int16Array(bytes.buffer, 0, bytes.byteLength / 2);
    },
    async encode(samples) {
      const { thread, opened } = ready();
      await opened;
      const frames = Math.ceil(samples.length / UNIT_SAMPLES);
      const padded = new Int16Array(frames * UNIT_SAMPLES);
      padded.set(samples);
      const reply = await thread.call({
        kind: 'opus.encode',
        samples: new Uint8Array(padded.buffer, padded.byteOffset, padded.byteLength),
      });
      if (reply.kind !== 'opus.encode') throw new Error('the sound codec answered something else');
      const packets: Uint8Array[] = [];
      let at = 0;
      for (const length of reply.lengths) {
        packets.push(reply.packets.slice(at, at + length));
        at += length;
      }
      return packets;
    },
    close() {
      void held?.thread.terminate();
    },
  };
}
