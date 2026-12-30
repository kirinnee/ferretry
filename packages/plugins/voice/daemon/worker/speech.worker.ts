/**
 * THE SPEECH WORKER — the machine half of voice mode. One thread in the voice host, opened on the first use and ended after
 * ten idle minutes (`daemon/lib/engine/engine.ts`), so its memory is the OS's again the moment it is not needed.
 *
 * Parakeet TDT 0.6B v3 (int8) is decoded by one of two engines, whichever the main thread asks for:
 *  - NATIVE: sherpa-onnx's own compiled library, loaded by path from the folder Install put it in (`native-addon.ts`),
 *    on several threads, reading the three graphs from their own paths. About six times faster than the other;
 *  - WebAssembly (`@sherpaw/asr`, the same runtime the app ships), one thread: the fallback for a machine with no native
 *    build or whose native library would not start.
 * Or the words are TINYASR's (`tiny-ffi.ts`), a much lighter model on our own build of its library.
 * Silero VAD v5 runs on onnxruntime-web in both: it costs about 10 ms per second of audio, a native one would save a
 * tenth of that, and its per-chunk probabilities (which the pause decision reads) are not exposed by sherpa's detector.
 *
 * NO NETWORK. The WebAssembly path is told each file's path and pin and reads it itself, hashing the very bytes it loads
 * (`pinned.ts`): the sherpa glue is handed its binary instead of fetching it, and the model files go into the module's in-memory
 * file system and are deleted from it as soon as the graphs are built, which halves the resident memory (the graphs keep their
 * own copy). The native path is sent paths (the daemon had the bulk lane hash the library against its pin first) and reads the
 * small Silero files the same way as the WebAssembly one.
 */
import { pathToFileURL } from 'node:url';
import { OfflineRecognizer } from '@sherpaw/asr';
import * as ort from 'onnxruntime-web/wasm';
// Imported as a FILE (24 KB), so a compiled binary embeds it: onnxruntime imports its loader by path, and a path
// resolved from the package at run time exists only in a source checkout.
import ORT_LOADER_PATH from 'onnxruntime-web/ort-wasm-simd-threaded.mjs' with { type: 'file' };
// The Emscripten loader of @sherpaw/asr 0.3.0, which its exports map does not name (same file `app/vite-voice.ts` aliases).
import initSherpaUntyped from './sherpa-glue.js';
import {
  type KeywordReply,
  type KeywordRequest,
  type SpeechReply,
  type SpeechRequest,
  SPEECH_SAMPLE_RATE,
} from '../lib/engine/protocol.ts';
import { readPinned } from './pinned.ts';
import { spansFromProbabilities, VAD_CHUNK } from '../lib/engine/spans.ts';
import { heardWords } from '../lib/engine/heard-words.ts';
import type { HeardWord, TinyLanguage } from '../../contract/index.ts';
import { TinyModels } from '../lib/tiny/core.ts';
import { collectNative, type Handle, loadAddon, type NativeAddon, track } from './native-addon.ts';
import { restingCpu } from './resting-threads.ts';
import { openTiny } from './tiny-ffi.ts';

interface SherpaModule {
  FS_createPath(parent: string, path: string, canRead: boolean, canWrite: boolean): void;
  FS_createDataFile(
    parent: string,
    name: string,
    data: Uint8Array,
    canRead: boolean,
    canWrite: boolean,
    canOwn: boolean,
  ): void;
  FS_unlink(path: string): void;
  HEAPU8: { readonly length: number };
}

interface SherpaOptions {
  readonly wasmBinary: Uint8Array;
  locateFile(file: string): string;
  print(text: string): void;
  printErr(text: string): void;
}
const initSherpa = initSherpaUntyped as unknown as (options: SherpaOptions) => Promise<SherpaModule>;

const MODEL_DIR = '/model';
const FEATURE_DIM = 128; // Parakeet v3's mel bins (the 110M model uses 80)
const CONTEXT = 64; // Silero v5 wants the previous 64 samples in front of each chunk
const MEMORY_UNIT = 1_048_576;

/** What one decode heard: the text, and each word's time when the engine reports token times. */
interface Heard {
  readonly text: string;
  readonly words?: readonly HeardWord[];
}

/** Whichever engine is loaded: both turn 16 kHz samples into words, and say how many ms they took. */
type Decode = (samples: Float32Array, language: TinyLanguage | undefined) => Heard;

/** A sherpa result (either engine's): its text, and its words when it carries token times. */
const heardOf = (result: { readonly text?: unknown }): Heard => {
  const words = heardWords(result);
  return { text: String(result.text ?? ''), ...(words === undefined ? {} : { words }) };
};

let decode: Decode | undefined;
/** TinyASR's packs, when that is what this thread was loaded with. */
let tiny: TinyModels | undefined;
let vad: ort.InferenceSession | undefined;

/** The keyword spotter of THIS thread (a thread loads either the speech engine or the spotter, never both) and each stream's handle. */
let spotting: { readonly addon: NativeAddon; readonly spotter: Handle; readonly keywords: string } | undefined;
const keywordStreams = new Map<number, { readonly handle: Handle; fed: number }>();

declare const self: {
  onmessage: ((event: { readonly data: SpeechRequest | KeywordRequest }) => void) | null;
  postMessage(reply: SpeechReply | KeywordReply): void;
};

let heapBytes = 0;
/** The sherpa module's own memory. A worker thread shares its process's resident size, so that figure would say nothing about the speech engine. */
const memoryMb = (): number => Math.round(heapBytes / MEMORY_UNIT);

/** Silero, on onnxruntime-web, from the two small files both engines are sent. */
async function loadVad(ortWasm: Uint8Array, vadModel: Uint8Array): Promise<void> {
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.wasmBinary = ortWasm;
  ort.env.wasm.wasmPaths = { mjs: pathToFileURL(ORT_LOADER_PATH).href };
  vad = await ort.InferenceSession.create(vadModel, { executionProviders: ['wasm'] });
}

async function loadWasm(request: Extract<SpeechRequest, { kind: 'load'; engine: 'wasm' }>): Promise<number> {
  const started = performance.now();
  const files = request.files;
  const module = await initSherpa({
    wasmBinary: await readPinned(files['sherpa-wasm']),
    locateFile: (file: string) => file,
    print: () => undefined,
    printErr: () => undefined,
  });
  module.FS_createPath('/', MODEL_DIR.slice(1), true, true);
  const names = {
    encoder: 'encoder.int8.onnx',
    decoder: 'decoder.int8.onnx',
    joiner: 'joiner.int8.onnx',
    tokens: 'tokens.txt',
  };
  for (const [role, name] of Object.entries(names))
    module.FS_createDataFile(MODEL_DIR, name, await readPinned(files[role as keyof typeof names]), true, false, true);
  const path = (name: string): string => `${MODEL_DIR}/${name}`;
  const recognizer = new OfflineRecognizer(
    {
      featConfig: { sampleRate: SPEECH_SAMPLE_RATE, featureDim: FEATURE_DIM },
      modelConfig: {
        transducer: { encoder: path(names.encoder), decoder: path(names.decoder), joiner: path(names.joiner) },
        modelType: 'nemo_transducer',
        tokens: path(names.tokens),
        numThreads: 1,
        provider: 'cpu',
        debug: 0,
      },
      decodingMethod: 'greedy_search',
    },
    module as never,
  );
  heapBytes = module.HEAPU8.length;
  // The graphs are built: the file copies in the in-memory file system are dead weight now.
  for (const name of Object.values(names)) module.FS_unlink(path(name));
  decode = samples => {
    const stream = recognizer.createStream();
    try {
      stream.acceptWaveform(SPEECH_SAMPLE_RATE, samples);
      recognizer.decode(stream);
      return heardOf(recognizer.getResult(stream) as { text?: unknown });
    } finally {
      stream.free();
    }
  };
  await loadVad(await readPinned(files['ort-wasm']), await readPinned(files.vad));
  return performance.now() - started;
}

async function loadVadOnly(request: Extract<SpeechRequest, { kind: 'load'; engine: 'vad' }>): Promise<number> {
  const started = performance.now();
  await loadVad(await readPinned(request.files['ort-wasm']), await readPinned(request.files.vad));
  return performance.now() - started;
}

async function loadNative(request: Extract<SpeechRequest, { kind: 'load'; engine: 'native' }>): Promise<number> {
  const started = performance.now();
  const before = process.memoryUsage().rss;
  const addon: NativeAddon = loadAddon(request.addon);
  const provider = await restingCpu(request.addon);
  const recognizer: Handle = track(
    addon.createOfflineRecognizer({
      featConfig: { sampleRate: SPEECH_SAMPLE_RATE, featureDim: FEATURE_DIM },
      modelConfig: {
        transducer: { encoder: request.paths.encoder, decoder: request.paths.decoder, joiner: request.paths.joiner },
        modelType: 'nemo_transducer',
        tokens: request.paths.tokens,
        numThreads: request.threads,
        provider,
        debug: 0,
      },
      decodingMethod: 'greedy_search',
    }),
  );
  decode = samples => {
    const stream = addon.createOfflineStream(recognizer);
    addon.acceptWaveformOffline(stream, { sampleRate: SPEECH_SAMPLE_RATE, samples });
    addon.decodeOfflineStream(recognizer, stream);
    return heardOf(JSON.parse(addon.getOfflineStreamResultAsJson(stream)) as { text?: unknown });
  };
  await loadVad(await readPinned(request.files['ort-wasm']), await readPinned(request.files.vad));
  // The native engine's memory is the process's growth while it loaded (a worker shares its process's resident size).
  heapBytes = Math.max(0, process.memoryUsage().rss - before);
  return performance.now() - started;
}

/** Reads one pack, hashing what it reads, and unpacks it: the library is only ever handed bytes, never a path. */
async function addPack(models: TinyModels, pack: Extract<SpeechRequest, { kind: 'pack' }>['pack']): Promise<void> {
  const [model, finder] = [await readPinned(pack.model), await readPinned(pack.finder)];
  models.add(
    pack.languages,
    Bun.gunzipSync(model as Uint8Array<ArrayBuffer>),
    Bun.gunzipSync(finder as Uint8Array<ArrayBuffer>),
  );
}

async function loadTiny(request: Extract<SpeechRequest, { kind: 'load'; engine: 'tiny' }>): Promise<number> {
  const started = performance.now();
  const before = process.memoryUsage().rss;
  const models = new TinyModels(openTiny(request.library), request.threads);
  await addPack(models, request.pack);
  await loadVad(await readPinned(request.files['ort-wasm']), await readPinned(request.files.vad));
  tiny = models;
  decode = (samples, language) => models.hear(samples, language ?? 'en');
  heapBytes = Math.max(0, process.memoryUsage().rss - before);
  return performance.now() - started;
}

const KWS_FEATURE_DIM = 80;
/** What the spotter fires on: the library's own thresholds, as measured on the AEC rig (docs/voice/host.md). */
const KWS_THRESHOLD = 0.25;
const KWS_SCORE = 1;

function loadKeywords(request: Extract<KeywordRequest, { kind: 'kws-load' }>): number {
  const started = performance.now();
  const addon = loadAddon(request.addon);
  const { paths } = request;
  const spotter = track(
    addon.createKeywordSpotter({
      featConfig: { sampleRate: SPEECH_SAMPLE_RATE, featureDim: KWS_FEATURE_DIM },
      modelConfig: {
        transducer: { encoder: paths.encoder, decoder: paths.decoder, joiner: paths.joiner },
        tokens: paths.tokens,
        numThreads: 1,
        provider: 'cpu',
        debug: 0,
      },
      maxActivePaths: 4,
      numTrailingBlanks: 1,
      keywordsScore: KWS_SCORE,
      keywordsThreshold: KWS_THRESHOLD,
      keywordsFile: paths.keywords,
    }),
  );
  spotting = { addon, spotter, keywords: request.keywords };
  return performance.now() - started;
}

/** Hears one stretch of a stream's audio: the keyword it ended on (the stream starts over after it: one keyword is one hit). */
function hearKeyword(key: number, samples: Float32Array): { keyword: string; agoS: number } | undefined {
  if (spotting === undefined) throw new Error('the keyword spotter is not loaded');
  const { addon, spotter, keywords } = spotting;
  let stream = keywordStreams.get(key);
  if (stream === undefined) {
    stream = { handle: addon.createKeywordStream(spotter, keywords), fed: 0 };
    keywordStreams.set(key, stream);
  }
  stream.fed += samples.length;
  addon.acceptWaveformOnline(stream.handle, { sampleRate: SPEECH_SAMPLE_RATE, samples });
  while (addon.isKeywordStreamReady(spotter, stream.handle)) {
    addon.decodeKeywordStream(spotter, stream.handle);
    const result = JSON.parse(addon.getKeywordResultAsJson(spotter, stream.handle)) as {
      keyword?: string;
      start_time?: number;
      timestamps?: number[];
    };
    if (result.keyword !== undefined && result.keyword !== '') {
      keywordStreams.delete(key);
      const onsetS = (result.start_time ?? 0) + (result.timestamps?.[0] ?? 0);
      return { keyword: result.keyword, agoS: Math.max(0, stream.fed / SPEECH_SAMPLE_RATE - onsetS) };
    }
  }
  return undefined;
}

function transcribe(
  samples: Float32Array,
  language: TinyLanguage | undefined,
): { text: string; decodeMs: number; words?: readonly HeardWord[] } {
  if (decode === undefined) throw new Error('the speech models are not loaded');
  const started = performance.now();
  const heard = decode(samples, language);
  return { ...heard, text: heard.text.trim(), decodeMs: performance.now() - started };
}

async function detect(samples: Float32Array): Promise<readonly { start: number; end: number }[]> {
  if (vad === undefined) throw new Error('the speech models are not loaded');
  const sampleRate = new ort.Tensor('int64', BigInt64Array.from([BigInt(SPEECH_SAMPLE_RATE)]), []);
  let state: ort.Tensor = new ort.Tensor('float32', new Float32Array(2 * 128), [2, 1, 128]);
  let context = new Float32Array(CONTEXT);
  const probabilities: number[] = [];
  for (let at = 0; at + VAD_CHUNK <= samples.length; at += VAD_CHUNK) {
    const input = new Float32Array(CONTEXT + VAD_CHUNK);
    input.set(context, 0);
    input.set(samples.subarray(at, at + VAD_CHUNK), CONTEXT);
    context = samples.slice(at + VAD_CHUNK - CONTEXT, at + VAD_CHUNK);
    const out = await vad.run({
      input: new ort.Tensor('float32', input, [1, CONTEXT + VAD_CHUNK]),
      state,
      sr: sampleRate,
    });
    state = out.stateN as ort.Tensor;
    probabilities.push((out.output?.data as Float32Array | undefined)?.[0] ?? 0);
  }
  return spansFromProbabilities(probabilities, samples.length);
}

/** The keyword thread's requests (the program is the same; a thread is loaded with the engine or with the spotter). */
function answerKeyword(request: Exclude<KeywordRequest, { kind: 'release' }>): KeywordReply {
  switch (request.kind) {
    case 'kws-load':
      return { id: request.id, ok: true, kind: 'kws-load', loadMs: loadKeywords(request) };
    case 'kws-feed': {
      const hit = hearKeyword(request.key, request.samples);
      return { id: request.id, ok: true, kind: 'kws-feed', ...(hit === undefined ? {} : { hit }) };
    }
    case 'kws-reset':
      keywordStreams.delete(request.key);
      return { id: request.id, ok: true, kind: 'kws-reset' };
  }
}

async function answer(request: SpeechRequest | KeywordRequest): Promise<SpeechReply | KeywordReply> {
  if (request.kind === 'kws-load' || request.kind === 'kws-feed' || request.kind === 'kws-reset')
    return answerKeyword(request);
  switch (request.kind) {
    case 'load': {
      const loadMs =
        request.engine === 'vad'
          ? await loadVadOnly(request)
          : request.engine === 'native'
            ? await loadNative(request)
            : request.engine === 'tiny'
              ? await loadTiny(request)
              : await loadWasm(request);
      return { id: request.id, ok: true, kind: 'load', loadMs, memoryMb: memoryMb() };
    }
    case 'probe':
      return { id: request.id, ok: true, kind: 'probe', version: String(loadAddon(request.addon).version) };
    case 'probe-tiny':
      openTiny(request.library);
      return { id: request.id, ok: true, kind: 'probe-tiny' };
    case 'pack':
      if (tiny === undefined) throw new Error('TinyASR is not loaded');
      await addPack(tiny, request.pack);
      return { id: request.id, ok: true, kind: 'pack' };
    case 'release':
      decode = undefined;
      tiny?.free();
      tiny = undefined;
      spotting = undefined;
      keywordStreams.clear();
      await collectNative();
      return { id: request.id, ok: true, kind: 'release' };
    case 'transcribe':
      return { id: request.id, ok: true, kind: 'transcribe', ...transcribe(request.samples, request.language) };
    case 'detect':
      return { id: request.id, ok: true, kind: 'detect', spans: await detect(request.samples) };
  }
}

self.onmessage = event => {
  const request = event.data;
  // `fyd --check` starts this thread with nothing granted and asks `{ probe: true }`: answering it proves the program
  // and both WebAssembly runtimes' JavaScript loaded in this binary, without touching a model.
  if ((request as { probe?: unknown }).probe === true) {
    (self as unknown as { postMessage(reply: unknown): void }).postMessage({ probe: true, ok: true });
    return;
  }
  // TinyASR's test and its further models are a probe and a load like the others (`native/install.ts` reads these words).
  const what = request.kind === 'probe-tiny' ? 'probe' : request.kind === 'pack' ? 'load' : request.kind;
  // A failure says what failed and nothing it held: an error here could carry decoded words.
  void answer(request).then(
    reply => self.postMessage(reply),
    (error: unknown) =>
      self.postMessage({
        id: request.id,
        ok: false,
        // Only a load or a probe says why: its error names a file or a runtime, never audio. A decode's could hold what was said.
        sentence: `The speech engine could not ${what}${['load', 'probe'].includes(what) ? `: ${String((error as Error)?.message ?? error).slice(0, 300)}` : ''}.`,
      }),
  );
};
