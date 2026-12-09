/**
 * THE PHONE'S WEBASSEMBLY OPUS WORKER (V-2), built by Vite to `/assets/opus-worker-<hash>.js` (`opus-assets.ts` names it; the
 * `fy-worker` Trusted Types policy accepts exactly that shape): the same libopus the machine runs (opusscript 0.1.1), for a
 * browser whose WebCodecs has no Opus. The .wasm rides in this script (`vite-voice.ts` › `wasmBytes`), so it is hashed into the signed
 * release with it and nothing is fetched, from anywhere.
 */
import opusFactory from 'opusscript/build/opusscript_native_wasm.js';
import wasmBinary from 'opusscript/build/opusscript_native_wasm.wasm?bytes';
import type { OpusNative } from '../../contract/opus-core.ts';
import { wasmWorker, type WasmRequest } from '../lib/stream/opus-wasm.ts';

declare const self: {
  onmessage: ((event: { readonly data: WasmRequest }) => void) | null;
  postMessage(message: unknown, transfer?: Transferable[]): void;
};

const handle = wasmWorker(async () =>
  (opusFactory as unknown as (options: { wasmBinary: Uint8Array }) => OpusNative)({ wasmBinary }),
);

self.onmessage = event => {
  void handle(event.data).then(answer => {
    const transfer: Transferable[] = [];
    if ('packet' in answer && answer.packet !== undefined) transfer.push(answer.packet.buffer as ArrayBuffer);
    if ('samples' in answer && answer.samples !== undefined) transfer.push(answer.samples.buffer as ArrayBuffer);
    self.postMessage(answer, transfer);
  });
};
