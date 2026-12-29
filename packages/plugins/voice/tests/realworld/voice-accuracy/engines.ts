/** The daemon's REAL speech engine and reply voice, from PRIVATE folders (see ./private-engines.ts), never the shared cache. */
import { availableParallelism } from 'node:os';
import type { ReplyThread, SpeechThread } from '../../../daemon/lib/engine/ports.ts';
import { SpeechEngine } from '../../../daemon/lib/engine/engine.ts';
import { replyNativeThreads, REPLY_FILES } from '../../../daemon/lib/reply/catalog.ts';
import { ReplyVoiceEngine } from '../../../daemon/lib/reply/engine.ts';
import { nativeTargetFor, type NativeParts } from '../../../daemon/lib/native/catalog.ts';
import { DiskFiles, nativeFor, nativeHost } from '../disk-files.ts';
import { allocatePrivateEngineDirs } from './private-engines.ts';

const afterClock = {
  after: (delay: unknown, fn: () => void) => {
    const timer = setTimeout(fn, delay as number);
    return () => clearTimeout(timer);
  },
};
const quiet = { info: () => undefined, warn: () => undefined };

export async function startSpeechOnly(): Promise<SpeechEngine> {
  allocatePrivateEngineDirs();
  const speech = new SpeechEngine({
    http: { request: async url => await fetch(url, { redirect: 'manual' }) },
    files: new DiskFiles(process.env.FY_VOICE_ENGINE_DIR ?? ''),
    native: nativeFor(process.env.FY_STT_ENGINE),
    clock: afterClock as never,
    machine: () => 'accuracy machine',
    start: () => nativeHost('speech') as SpeechThread,
    log: quiet,
  });
  await speech.install();
  await speech.settled();
  const view = await speech.view();
  if (view.state !== 'ready') throw new Error(`the speech engine is not ready: ${JSON.stringify(view)}`);
  await speech.transcribe(new Float32Array(16_000));
  return speech;
}

export async function startReplyOnly(): Promise<ReplyVoiceEngine> {
  allocatePrivateEngineDirs();
  const native: NativeParts = {
    target: process.env.FY_REPLY_ENGINE === 'wasm' ? undefined : nativeTargetFor(process.platform, process.arch),
    threads: () => replyNativeThreads(availableParallelism(), process.arch),
    platform: `${process.platform}-${process.arch}`,
  };
  const reply = new ReplyVoiceEngine({
    native,
    http: { request: async (url, init) => await fetch(url, init) },
    files: new DiskFiles(process.env.FY_REPLY_VOICE_DIR ?? ''),
    clock: afterClock as never,
    machine: () => 'accuracy machine',
    start: () => nativeHost('reply') as ReplyThread,
    log: quiet,
    catalog: REPLY_FILES,
  });
  await reply.install();
  await reply.settled();
  const view = await reply.view();
  if (view.state !== 'ready') throw new Error(`the reply voice is not ready: ${JSON.stringify(view)}`);
  await reply.warm();
  return reply;
}
