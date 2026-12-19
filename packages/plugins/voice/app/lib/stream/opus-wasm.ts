import { createOpusFrameCodec, type OpusFrameCodec, type OpusNative } from '../../../contract/opus-core.ts';
import { CLASS_UNIT_SIZES, type LinkClass } from '../../../contract/stream.ts';

/**
 * THE WORKER'S LOGIC, apart from the worker's wiring (so a suite can run it without a bundler): one codec per worker, opened for
 * a class, then one frame at a time, in the order the messages came. `load` gives the loaded libopus module (the entry reads the
 * pinned .wasm bytes and starts it).
 */
export type WasmRequest =
  | { readonly id: number; readonly kind: 'open'; readonly class: LinkClass }
  | { readonly id: number; readonly kind: 'encode'; readonly samples: Int16Array }
  | { readonly id: number; readonly kind: 'decode'; readonly packet: Uint8Array };

export type WasmAnswer =
  | { readonly id: number; readonly ok: true; readonly packet?: Uint8Array; readonly samples?: Int16Array }
  | { readonly id: number; readonly ok: false };

export function wasmWorker(load: () => Promise<OpusNative>): (request: WasmRequest) => Promise<WasmAnswer> {
  let codec: OpusFrameCodec | undefined;
  let chain: Promise<unknown> = Promise.resolve();
  const answer = async (request: WasmRequest): Promise<WasmAnswer> => {
    try {
      if (request.kind === 'open') {
        codec?.close();
        codec = createOpusFrameCodec(await load(), CLASS_UNIT_SIZES[request.class].bitrate);
        return { id: request.id, ok: true };
      }
      if (codec === undefined) return { id: request.id, ok: false };
      if (request.kind === 'encode') return { id: request.id, ok: true, packet: codec.encode(request.samples) };
      return { id: request.id, ok: true, samples: codec.decode(request.packet) };
    } catch {
      return { id: request.id, ok: false };
    }
  };
  return request => {
    const next = chain.then(async () => await answer(request));
    chain = next;
    return next;
  };
}
