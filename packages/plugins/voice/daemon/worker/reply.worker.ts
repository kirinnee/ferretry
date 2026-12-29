/**
 * THE REPLY VOICE'S WORKER: Kokoro-82M, spoken by sherpa-onnx. It is its own thread, apart from the speech worker, so a
 * person talking over a reply is heard while the reply is still being made. One thread in the voice host, opened on the
 * first use and ended after ten idle minutes (`daemon/lib/reply/engine.ts`).
 *
 * TWO ENGINES, ONE PROGRAM. The NATIVE engine (sherpa-onnx's own compiled library, loaded by path from the folder Install
 * put it in, `native-addon.ts`) is what runs wherever it loads: it makes speech about ten times faster than it is spoken
 * on 4 threads. The WebAssembly build is the fallback for a machine with no native build, or whose native library would
 * not start; the worker reads it itself, checked against its pin as it is read, and the glue is handed
 * those bytes instead of fetching them. The MODEL FILES are not sent to either: both read them from their paths in the
 * state folder, so a model is held once and not twice. NO NETWORK. A failure says what failed and never the text that was
 * being spoken.
 */
import initSherpa from 'sherpa-onnx/sherpa-onnx-wasm-nodejs.js';
import { createOfflineTts, type OfflineTts } from 'sherpa-onnx/sherpa-onnx-tts.js';
import { resample24to16 } from '../lib/reply/resample.ts';
import { stretched } from '../lib/reply/stretch.ts';
import type { ReplyReply, ReplyRequest } from '../lib/reply/protocol.ts';
import { readPinned } from './pinned.ts';
import { speakableText } from '../lib/reply/lexicon-extra.ts';
import { type ReplyLexicon, replyLexicon } from './reply-lexicon.ts';
import { collectNative, type Handle, loadAddon, type NativeAddon, track } from './native-addon.ts';
import { restingCpu } from './resting-threads.ts';

const MEMORY_UNIT = 1_048_576;

declare const self: {
  onmessage: ((event: { readonly data: ReplyRequest }) => void) | null;
  postMessage(reply: ReplyReply, transfer?: ArrayBuffer[]): void;
};

type Generate = (text: string, speaker: number, speed: number) => { samples: Float32Array; sampleRate: number };

let generate: Generate | undefined;
/** The lexicon each line is rewritten against, held while the voice is loaded (`lexicon-extra.ts`). */
let words: ReplyLexicon | undefined;
let heapBytes = 0;

async function loadWasm(request: Extract<ReplyRequest, { kind: 'load'; engine: 'wasm' }>): Promise<number> {
  const started = performance.now();
  words = await replyLexicon(request.paths.lexicon, request.paths.tokens);
  const lexicon = words.setting;
  const module = (await initSherpa({
    wasmBinary: await readPinned(request.runtime),
    // The loader asks where its file is even when it was handed the bytes: any name will do, nothing is opened.
    locateFile: (file: string) => file,
    print: () => undefined,
    printErr: () => undefined,
  })) as { readonly HEAPU8: { readonly length: number } };
  const tts: OfflineTts = createOfflineTts(module, {
    offlineTtsModelConfig: {
      offlineTtsKokoroModelConfig: {
        model: request.paths.model,
        voices: request.paths.voices,
        tokens: request.paths.tokens,
        lexicon,
        dataDir: '',
        lang: '',
        lengthScale: 1.0,
      },
      numThreads: 1,
      debug: 0,
      provider: 'cpu',
    },
    ruleFsts: '',
    ruleFars: '',
    maxNumSentences: 1,
  });
  generate = (text, speaker, speed) => tts.generate({ text, sid: speaker, speed });
  heapBytes = module.HEAPU8.length;
  return performance.now() - started;
}

async function loadNative(request: Extract<ReplyRequest, { kind: 'load'; engine: 'native' }>): Promise<number> {
  const started = performance.now();
  words = await replyLexicon(request.paths.lexicon, request.paths.tokens);
  const lexicon = words.setting;
  const before = process.memoryUsage().rss;
  const addon: NativeAddon = loadAddon(request.addon);
  const provider = await restingCpu(request.addon);
  const tts: Handle = track(
    addon.createOfflineTts({
      model: {
        kokoro: {
          model: request.paths.model,
          voices: request.paths.voices,
          tokens: request.paths.tokens,
          lexicon,
          dataDir: '',
          lengthScale: 1.0,
        },
        numThreads: request.threads,
        debug: false,
        provider,
      },
      maxNumSentences: 1,
    }),
  );
  generate = (text, speaker, speed) => addon.offlineTtsGenerate(tts, { text, sid: speaker, speed });
  // The native engine's memory is the process's growth while it loaded (a worker shares its process's resident size).
  heapBytes = Math.max(0, process.memoryUsage().rss - before);
  return performance.now() - started;
}

function speak(
  text: string,
  speaker: number,
  speed: number,
  stretch: number,
): { samples: Float32Array; speakMs: number; unspoken: number } {
  if (generate === undefined || words === undefined) throw new Error('the reply voice is not loaded');
  const started = performance.now();
  // Every word sherpa is given has sounds, or it would be skipped; and a line with no word at all is never handed to it,
  // because the native addon crashes the whole host on one (measured: "Kubernetes" alone, and an empty line).
  const line = speakableText(text, words.lexicon, words.channel);
  if (line.words === 0)
    return { samples: new Float32Array(0), speakMs: performance.now() - started, unspoken: line.unspoken };
  const made = generate(line.text, speaker, speed);
  // The model's own rate is 24 kHz; anything else would be resampled wrongly, so it is refused rather than guessed at.
  if (made.sampleRate !== 24_000) throw new Error('the reply voice answered at an unexpected sample rate');
  const samples = stretched(resample24to16(made.samples), stretch);
  return { samples, speakMs: performance.now() - started, unspoken: line.unspoken };
}

async function answer(request: ReplyRequest): Promise<{ reply: ReplyReply; transfer: ArrayBuffer[] }> {
  switch (request.kind) {
    case 'load': {
      const loadMs = request.engine === 'native' ? await loadNative(request) : await loadWasm(request);
      return {
        reply: { id: request.id, ok: true, kind: 'load', loadMs, memoryMb: Math.round(heapBytes / MEMORY_UNIT) },
        transfer: [],
      };
    }
    case 'probe':
      return {
        reply: { id: request.id, ok: true, kind: 'probe', version: String(loadAddon(request.addon).version) },
        transfer: [],
      };
    case 'release':
      generate = undefined;
      words = undefined;
      await collectNative();
      return { reply: { id: request.id, ok: true, kind: 'release' }, transfer: [] };
    case 'speak': {
      const made = speak(request.text, request.speaker, request.speed ?? 1, request.stretch ?? 1);
      return {
        reply: { id: request.id, ok: true, kind: 'speak', ...made },
        transfer: [made.samples.buffer as ArrayBuffer],
      };
    }
  }
}

self.onmessage = event => {
  const request = event.data;
  // `fyd --check` starts this thread with nothing granted and asks `{ probe: true }`: answering it proves the program
  // and the runtime's JavaScript loaded in this binary, without touching a model.
  if ((request as { probe?: unknown }).probe === true) {
    (self as unknown as { postMessage(reply: unknown): void }).postMessage({ probe: true, ok: true });
    return;
  }
  void answer(request).then(
    ({ reply, transfer }) => self.postMessage(reply, transfer),
    (error: unknown) =>
      self.postMessage({
        id: request.id,
        ok: false,
        // Only a load says why: its error names a file or a runtime, never speech. A speak's could hold the words.
        sentence: `The reply voice could not ${request.kind}${request.kind === 'speak' ? '' : `: ${String((error as Error)?.message ?? error).slice(0, 300)}`}.`,
      }),
  );
};

// RIG (throwaway): what this thread's own JavaScript holds, every 15 s.
setInterval(() => {
  try {
    const m = process.memoryUsage();
    (require('node:fs') as typeof import('node:fs')).appendFileSync('/tmp/ranee-js.' + process.pid, JSON.stringify({ who: 'reply.worker', at: Date.now(), total: m.heapTotal, used: m.heapUsed, external: m.external, buffers: m.arrayBuffers }) + '\n');
  } catch {}
}, 15_000).unref();
