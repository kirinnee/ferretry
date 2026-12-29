/**
 * THE OPUS PROGRAM of the voice host (V-2): one worker thread per voice stream, on the host's REAL-TIME lane, so a sound is never
 * decoded or encoded on the daemon's thread. It holds that stream's libopus encoder and decoder (opusscript's WebAssembly,
 * constant bitrate, no DTX) and answers three requests: open (the class's bitrate), decode (uplink packets to samples) and encode
 * (reply samples to 40 ms packets). It has no network, reads one embedded file (the .wasm, through Bun.file: node:fs cannot open
 * the binary's own files) and never says what a sound held.
 */
import opusFactory from 'opusscript/build/opusscript_native_wasm.js';
import wasmPath from 'opusscript/build/opusscript_native_wasm.wasm' with { type: 'file' };
import {
  CLASS_UNIT_SIZES,
  createOpusFrameCodec,
  type OpusFrameCodec,
  type OpusNative,
  UNIT_SAMPLES,
} from '../../contract/index.ts';
import { opusSelftest } from '../lib/host/opus-selftest.ts';
import type { OpusReply, OpusRequest } from '../lib/host/opus-protocol.ts';
import { readEmbeddedPinned } from './pinned.ts';

declare const self: {
  onmessage: ((event: { readonly data: OpusRequest }) => void) | null;
  postMessage(reply: OpusReply | { readonly probe: true; readonly ok: boolean }, transfer?: ArrayBuffer[]): void;
};

let codec: OpusFrameCodec | undefined;
let queue: Promise<void> = Promise.resolve();
let native: OpusNative | undefined;

/** libopus 1.4 as opusscript 0.1.1 ships it: the size and SHA-256 of the one program this build embeds (checked as it is read). */
const WASM_PIN = {
  bytes: 317_635,
  sha256: 'e24b269dbfde9f357de19f5b4f6458010be356d7122b0bb8bfe439504a6d5c33',
} as const;

async function load(): Promise<OpusNative> {
  native ??= (opusFactory as (options: { wasmBinary: Uint8Array }) => OpusNative)({
    wasmBinary: await readEmbeddedPinned({ path: wasmPath, ...WASM_PIN }),
  });
  return native;
}

const SAMPLE_BYTES = UNIT_SAMPLES * 2;

async function answer(request: OpusRequest): Promise<{ reply: OpusReply; transfer: ArrayBuffer[] }> {
  switch (request.kind) {
    case 'opus.open': {
      codec?.close();
      codec = createOpusFrameCodec(await load(), CLASS_UNIT_SIZES[request.class].bitrate);
      return { reply: { id: request.id, ok: true, kind: 'opus.open' }, transfer: [] };
    }
    case 'opus.decode': {
      if (codec === undefined) throw new Error('not open');
      const out = new Uint8Array(request.lengths.length * SAMPLE_BYTES);
      let at = 0;
      for (const [index, length] of request.lengths.entries()) {
        const samples = codec.decode(request.packets.subarray(at, at + length));
        at += length;
        out.set(new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength), index * SAMPLE_BYTES);
      }
      return { reply: { id: request.id, ok: true, kind: 'opus.decode', samples: out }, transfer: [out.buffer] };
    }
    case 'opus.encode': {
      if (codec === undefined) throw new Error('not open');
      if (request.samples.byteLength % SAMPLE_BYTES !== 0) throw new Error('not whole frames');
      const frames = request.samples.byteLength / SAMPLE_BYTES;
      const packets: Uint8Array[] = [];
      for (let index = 0; index < frames; index += 1) {
        const bytes = request.samples.slice(index * SAMPLE_BYTES, (index + 1) * SAMPLE_BYTES);
        packets.push(codec.encode(new Int16Array(bytes.buffer, 0, UNIT_SAMPLES)));
      }
      const joined = new Uint8Array(packets.reduce((sum, packet) => sum + packet.length, 0));
      let at = 0;
      for (const packet of packets) {
        joined.set(packet, at);
        at += packet.length;
      }
      return {
        reply: {
          id: request.id,
          ok: true,
          kind: 'opus.encode',
          packets: joined,
          lengths: packets.map(packet => packet.length),
        },
        transfer: [joined.buffer],
      };
    }
  }
}

self.onmessage = event => {
  const request = event.data;
  // `fyd --check` starts this thread with nothing granted and asks `{ probe: true }`: it answers only after reading the embedded
  // .wasm (size and SHA-256 checked) and turning one tone frame into a packet and back, so a binary built without the WebAssembly
  // fails the check on every install, not at someone's first voice stream. It opens no stream codec.
  if ((request as { probe?: unknown }).probe === true) {
    void load()
      .then(opusSelftest)
      .then(
        () => self.postMessage({ probe: true, ok: true }),
        () => self.postMessage({ probe: true, ok: false }),
      );
    return;
  }
  // One at a time, in the order they came: a codec is stateful, and opening it takes a moment the next request must not overtake.
  queue = queue
    .then(async () => await answer(request))
    .then(
      ({ reply, transfer }) => self.postMessage(reply, transfer),
      (error: unknown) =>
        self.postMessage({
          id: request.id,
          ok: false,
          // Only open says why (a loader or a file); a decode or an encode never names a sound.
          sentence: `The sound codec could not ${request.kind.replace('opus.', '')}${request.kind === 'opus.open' ? `: ${String((error as Error)?.message ?? error).slice(0, 200)}` : ''}.`,
        }),
    );
};

// RIG (throwaway): what this thread's own JavaScript holds, every 15 s.
setInterval(() => {
  try {
    const m = process.memoryUsage();
    (require('node:fs') as typeof import('node:fs')).appendFileSync('/tmp/ranee-js.' + process.pid, JSON.stringify({ who: 'opus.worker', at: Date.now(), total: m.heapTotal, used: m.heapUsed, external: m.external, buffers: m.arrayBuffers }) + '\n');
  } catch {}
}, 15_000).unref();
