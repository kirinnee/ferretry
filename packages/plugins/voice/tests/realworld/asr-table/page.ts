/** The page of the browser half: one engine, on the page's own thread (so that the browser's slowing down holds it for sure). Built by `browser.ts`. */
import { OfflineRecognizer } from '@sherpaw/asr';
import initSherpa from 'sherpa-glue';
import { TinyAsr } from './tinyasr.ts';

const bytes = async (path: string): Promise<Uint8Array> => {
  const got = await fetch(path);
  if (!got.ok) throw new Error(`${String(got.status)} ${path}`);
  return new Uint8Array(await got.arrayBuffer());
};
const unpacked = async (path: string): Promise<Uint8Array> =>
  new Uint8Array(await new Response(new Blob([(await bytes(path)) as BlobPart]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
type Engine = { whole(pcm: Float32Array): string; live?(pcm: Float32Array): unknown; memoryBytes(): number };
let engine: Engine | undefined;

/** Reading the files is not counted: they lie on the device already. */
async function load(which: string): Promise<{ ms: number; unpackMs: number }> {
  if (which === 'parakeet') {
    const runtime = await bytes('/parakeet/runtime');
    const files = await Promise.all(['encoder', 'decoder', 'joiner', 'tokens'].map(async role => [role, await bytes(`/parakeet/${role}`)] as const));
    const began = performance.now();
    // As the shipped worker does it (app/worker/sherpa-worker.ts).
    const module = await initSherpa({ wasmBinary: runtime, locateFile: (file: string) => file, print: () => undefined, printErr: () => undefined });
    module.FS_createPath('/', 'model', true, true);
    for (const [role, data] of files) module.FS_createDataFile('/model', role, data, true, false, true);
    const recognizer = new OfflineRecognizer(
      {
        featConfig: { sampleRate: 16_000, featureDim: 80 },
        modelConfig: {
          transducer: { encoder: '/model/encoder', decoder: '/model/decoder', joiner: '/model/joiner' },
          modelType: 'nemo_transducer', tokens: '/model/tokens', numThreads: 1, provider: 'cpu', debug: 0,
        },
        decodingMethod: 'greedy_search',
      },
      module,
    );
    engine = {
      whole: pcm => {
        const stream = recognizer.createStream();
        try {
          stream.acceptWaveform(16_000, pcm);
          recognizer.decode(stream);
          return String(recognizer.getResult(stream).text ?? '');
        } finally {
          stream.free();
        }
      },
      memoryBytes: () => (module as unknown as { HEAPU8: Uint8Array }).HEAPU8?.buffer.byteLength ?? 0,
    };
    return { ms: performance.now() - began, unpackMs: 0 };
  }
  const wasm = await bytes('/tiny/wasm');
  const packed = performance.now();
  const [asr, vad] = [await unpacked('/tiny/model'), await unpacked('/tiny/vad')];
  const began = performance.now();
  const tiny = await TinyAsr.start(wasm as BufferSource);
  tiny.load(asr, vad);
  const beam = which === 'tiny1' ? 1 : 0;
  engine = { whole: pcm => tiny.whole(pcm, 'en', beam), live: pcm => tiny.live(pcm, 'en', beam), memoryBytes: () => tiny.memoryBytes() };
  return { ms: performance.now() - began, unpackMs: began - packed };
}
async function hear(id: string, live: boolean): Promise<unknown> {
  const wav = new DataView((await bytes(`/sound/${id}.wav`)).buffer);
  const pcm = Float32Array.from({ length: (wav.byteLength - 44) >> 1 }, (_, i) => wav.getInt16(44 + i * 2, true) / 32768);
  const used = engine as Engine;
  const began = performance.now();
  const got = live ? used.live?.(pcm) : { text: used.whole(pcm) };
  return { ...(got as object), ms: performance.now() - began, memory: used.memoryBytes() };
}
/** A fixed piece of work, to see how much slower the browser really made this page. */
function work(): number {
  const began = performance.now();
  let x = 1;
  for (let i = 0; i < 60_000_000; i += 1) x = (Math.imul(x, 1664525) + 1013904223) | 0;
  return x === 7 ? 0 : performance.now() - began;
}
Object.assign(globalThis, { bench: { load, hear, work } });
