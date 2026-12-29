/**
 * THE SPEAKER WORKER: one thread in the voice host that turns a stretch of 16 kHz speech into a voiceprint (NeMo TitaNet-small
 * through sherpa-onnx's native speaker-embedding extractor). It is a thread of its own, beside the speech worker, so a voiceprint
 * is computed WHILE Parakeet decodes and neither waits for the other. It is opened on first use and ended after the same idle
 * rule as the speech engine (`daemon/lib/speaker/embedder.ts`).
 *
 * NO NETWORK, NO WEBASSEMBLY: the native addon is loaded by path (`native-addon.ts`), and the model is read by this worker from the
 * path and pin it is told (`pinned.ts`: the bytes hashed as they are read, so what is checked is what is loaded). A machine with
 * no native build has no speaker recognition at all; the daemon says so before it ever opens this thread.
 *
 * A failure says what failed and never what was heard: an error here could carry audio, so a call other than a load answers one
 * fixed sentence.
 */
import {
  type SpeakerReply,
  type SpeakerRequest,
  SPEAKER_MAX_SAMPLES,
  SPEAKER_MIN_SAMPLES,
  SPEAKER_SAMPLE_RATE,
} from '../lib/speaker/protocol.ts';
import { collectNative, type Handle, loadAddon, type NativeAddon, track } from './native-addon.ts';
import { readPinned } from './pinned.ts';

declare const self: {
  onmessage: ((event: { readonly data: SpeakerRequest }) => void) | null;
  postMessage(reply: unknown): void;
};

let addon: NativeAddon | undefined;
let extractor: Handle | undefined;

async function load(request: Extract<SpeakerRequest, { kind: 'load' }>): Promise<number> {
  const started = performance.now();
  const native = loadAddon(request.addon);
  if (typeof native.createSpeakerEmbeddingExtractor !== 'function')
    throw new Error('the native speech engine does not have the speaker functions this version needs');
  // The model is hashed from the very bytes read (and refused unless it is the pin) before the extractor is told its path.
  await readPinned(request.model);
  addon = native;
  extractor = track(
    native.createSpeakerEmbeddingExtractor({
      model: request.model.path,
      numThreads: request.threads,
      debug: 0,
      provider: 'cpu',
    }),
  );
  return performance.now() - started;
}

/** The voiceprint of `samples` as a unit vector. */
function embed(samples: Float32Array): { embedding: Float32Array; embedMs: number } {
  if (addon === undefined || extractor === undefined) throw new Error('the speaker model is not loaded');
  if (samples.length < SPEAKER_MIN_SAMPLES || samples.length > SPEAKER_MAX_SAMPLES) throw new Error('bad length');
  const started = performance.now();
  const stream = addon.speakerEmbeddingExtractorCreateStream(extractor);
  addon.acceptWaveformOnline(stream, { sampleRate: SPEAKER_SAMPLE_RATE, samples });
  addon.inputFinished(stream);
  const raw = addon.speakerEmbeddingExtractorComputeEmbedding(extractor, stream, false);
  const embedding = Float32Array.from(raw);
  let sum = 0;
  for (const value of embedding) sum += value * value;
  const norm = Math.sqrt(sum);
  if (!(norm > 0) || !Number.isFinite(norm)) throw new Error('no voiceprint');
  for (let at = 0; at < embedding.length; at += 1) embedding[at] = (embedding[at] ?? 0) / norm;
  return { embedding, embedMs: performance.now() - started };
}

async function answer(request: SpeakerRequest): Promise<SpeakerReply> {
  switch (request.kind) {
    case 'load': {
      const loadMs = await load(request);
      const dim = addon !== undefined && extractor !== undefined ? addon.speakerEmbeddingExtractorDim(extractor) : 0;
      return { id: request.id, ok: true, kind: 'load', loadMs, dim };
    }
    case 'release':
      extractor = undefined;
      addon = undefined;
      await collectNative();
      return { id: request.id, ok: true, kind: 'release' };
    case 'embed': {
      const { embedding, embedMs } = embed(request.samples);
      return { id: request.id, ok: true, kind: 'embed', embedding, embedMs };
    }
  }
}

self.onmessage = event => {
  const request = event.data;
  // `fyd --check` starts this thread with nothing granted and asks `{ probe: true }`: answering it proves the program is in this binary.
  if ((request as { probe?: unknown }).probe === true) {
    self.postMessage({ probe: true, ok: true });
    return;
  }
  void answer(request).then(
    reply => self.postMessage(reply),
    (error: unknown) =>
      self.postMessage({
        id: request.id,
        ok: false,
        // Only a load says why: its error names a file or a library, never audio.
        sentence: `The speaker model could not ${request.kind}${request.kind === 'load' ? `: ${String((error as Error)?.message ?? error).slice(0, 300)}` : ''}.`,
      }),
  );
};

// RIG (throwaway): what this thread's own JavaScript holds, every 15 s.
setInterval(() => {
  try {
    const m = process.memoryUsage();
    (require('node:fs') as typeof import('node:fs')).appendFileSync('/tmp/ranee-js.' + process.pid, JSON.stringify({ who: 'speaker.worker', at: Date.now(), total: m.heapTotal, used: m.heapUsed, external: m.external, buffers: m.arrayBuffers }) + '\n');
  } catch {}
}, 15_000).unref();
