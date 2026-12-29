/**
 * MANUAL RIG (never in CI: not a `*.test.ts`): "from the line's text to the first sound", by part, on a real stream.
 *
 * The daemon's REAL `VoiceStream` with the REAL native speech engine and reply voice (voice host child process), a headless phone that
 * sends silence units every 40 ms (an open, quiet call) and one `speak` frame per trial, the moment the stream says Listening and the
 * reply voice is ready. Per trial it stamps: the frame sent, the reply voice called (the wait before the first call), the first piece
 * made (and what the host says it spent), the first piece encoded, and the first downlink unit holding sound. It also sums the idle
 * part of every later unit of the line (the "gap": 0 means the line played without a hole at real-time playback).
 *
 * Run it under `taskset -c <cores>`; `run.sh` does. Environment: RIG_N (trials per cell), RIG_CELLS (names, comma list), RIG_CPUS,
 * RIG_TAG, RIG_OUT, RIG_REPLY_THREADS (override of `replyNativeThreads`), FY_VOICE_ENGINE_DIR, FY_REPLY_VOICE_DIR, FY_NATIVE_LD.
 * Output: `$RIG_OUT/first-sound-<tag>-<cpus>.jsonl`, one line per trial.
 */
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { availableParallelism, loadavg } from 'node:os';
import { join } from 'node:path';
import type { SocketDownstream } from '@ferretry/kernel/contract';
import {
  UNIT_SAMPLES,
  decodeDownlinkUnit,
  encodeSpeakFrame,
  encodeUplinkUnit,
  type StreamSnapshot,
} from '../../../contract/index.ts';
import { VoiceHost, voiceHostCommand } from '../../../daemon/adapters/voice-host-client.ts';
import type { ReplyThread, SpeechThread } from '../../../daemon/lib/engine/ports.ts';
import { SpeechEngine } from '../../../daemon/lib/engine/engine.ts';
import { REPLY_FILES, replyNativeThreads } from '../../../daemon/lib/reply/catalog.ts';
import { splitForSpeech } from '../../../daemon/lib/reply/chunks.ts';
import { ReplyVoiceEngine } from '../../../daemon/lib/reply/engine.ts';
import { nativeTargetFor, type NativeParts } from '../../../daemon/lib/native/catalog.ts';
import { codecOverThread, type CodecPort, type OpusThread } from '../../../daemon/lib/stream/opus.ts';
import { VoiceStream } from '../../../daemon/lib/stream/session.ts';
import { processSpawn } from '../../support/daemon/process-spawn.ts';
import { openRealCodec } from '../../support/daemon/stream-codec.ts';
import { DiskFiles, nativeFor } from '../disk-files.ts';

const epoch = (): number => performance.timeOrigin + performance.now();
const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));
const OUT = process.env.RIG_OUT ?? '/home/kirin/rig-first-sound/out';
const CPUS = process.env.RIG_CPUS ?? String(availableParallelism());
const TAG = process.env.RIG_TAG ?? 'base';
const N = Number(process.env.RIG_N ?? '20');
const THREADS = process.env.RIG_REPLY_THREADS === undefined ? undefined : Number(process.env.RIG_REPLY_THREADS);
const COLD = process.env.RIG_COLD === '1';

/** Invented lines. w6/w12: the first (and only) piece has that many words; l12: a 12-word first sentence, then two more; w18: one long sentence with commas. */
const CELLS: Record<string, string> = {
  w4: 'I fixed it now.',
  w6: 'Okay, I will fix it now.',
  w9: 'I found the login redirect in the settings module.',
  w12: 'I found the login redirect in the settings module and fixed it.',
  l12: 'I found the login redirect in the settings module and fixed it. Then I ran the whole test suite again and everything passed. Nothing else broke.',
  w18: 'Okay, I found the login redirect in the settings module, so I fixed it and ran the whole test suite again, and it passed.',
};
const CELL_NAMES = (process.env.RIG_CELLS ?? 'w6,w12,l12,w18').split(',');

const realClockAfter = (delay: number, fn: () => void): (() => void) => {
  const timer = setTimeout(fn, delay);
  return () => clearTimeout(timer);
};
const realClock = {
  nowMs: () => performance.now(),
  every: (interval: number, fn: () => void) => {
    const timer = setInterval(fn, interval);
    return () => clearInterval(timer);
  },
  after: realClockAfter,
};
const afterClock = { after: (delay: unknown, fn: () => void) => realClockAfter(delay as number, fn) };

/** One voice host for the whole run, kept alive 30 s after its last channel closes like the daemon's. */
const hostPids: number[] = [];
const ld = process.env.FY_NATIVE_LD;
const host = new VoiceHost({
  spawn: processSpawn({ pids: hostPids }, ld === undefined ? {} : { LD_LIBRARY_PATH: ld }),
  clock: { nowMs: () => Date.now(), after: realClockAfter },
  command: voiceHostCommand(),
  idleMs: 30_000,
});
const channel = <C extends { readonly kind: string }, R extends { readonly ok: true }>(
  engine: 'speech' | 'reply' | 'opus',
) =>
  host.channel<C, R>(engine, engine === 'reply' ? 'reply voice' : engine === 'opus' ? 'sound codec' : 'speech engine');

const engineLog: { level: string; m: string; f: unknown }[] = [];
const threadsOf = (): number => THREADS ?? replyNativeThreads(availableParallelism(), process.arch);

async function startEngines(): Promise<{ speech: SpeechEngine; reply: ReplyVoiceEngine }> {
  const speech = new SpeechEngine({
    http: { request: async url => await fetch(url, { redirect: 'manual' }) },
    files: new DiskFiles(process.env.FY_VOICE_ENGINE_DIR ?? '/home/kirin/voice-models-native/parakeet-tdt-0.6b-v3'),
    native: nativeFor(undefined),
    clock: afterClock as never,
    machine: () => 'rig machine',
    start: () => channel('speech') as unknown as SpeechThread,
    log: {
      info: (m, f) => engineLog.push({ level: 'info', m, f }),
      warn: (m, f) => engineLog.push({ level: 'warn', m, f }),
    },
  });
  const native: NativeParts = {
    target: nativeTargetFor(process.platform, process.arch),
    threads: threadsOf,
    platform: `${process.platform}-${process.arch}`,
  };
  const reply = new ReplyVoiceEngine({
    native,
    http: { request: async (url, init) => await fetch(url, init) },
    files: new DiskFiles(process.env.FY_REPLY_VOICE_DIR ?? '/home/kirin/voice-models-native/kokoro-82m-int8'),
    clock: afterClock as never,
    machine: () => 'rig machine',
    start: () => channel('reply') as unknown as ReplyThread,
    log: {
      info: (m, f) => engineLog.push({ level: 'reply-info', m, f }),
      warn: (m, f) => engineLog.push({ level: 'reply-warn', m, f }),
    },
    catalog: REPLY_FILES,
  });
  await speech.install();
  await speech.settled();
  if ((await speech.view()).state !== 'ready')
    throw new Error(`speech not ready ${JSON.stringify(await speech.view())}`);
  await reply.install();
  await reply.settled();
  if ((await reply.view()).state !== 'ready') throw new Error(`reply not ready ${JSON.stringify(await reply.view())}`);
  if (COLD) {
    await speech.unload();
    await reply.unload();
    await sleep(1500);
  } else {
    await speech.transcribe(new Float32Array(16_000));
    await reply.warm();
  }
  return { speech, reply };
}

interface Call {
  startedAt: number;
  endedAt: number;
  words: number;
  speakMs: number;
  audioMs: number;
}

async function trial(
  engines: { speech: SpeechEngine; reply: ReplyVoiceEngine },
  cell: string,
  index: number,
): Promise<Record<string, unknown>> {
  const class_ = 'clean' as const;
  const text = CELLS[cell] as string;
  const logs: { m: string; f: Record<string, unknown> }[] = [];
  let echo: string | undefined;
  let speakSentAt = 0;
  let listeningAt = 0;
  let replyReadyAt = 0;
  let firstSoundAt = 0;
  let lastAt = 0;
  const units: { at: number; ms: number; last: boolean }[] = [];
  const calls: Call[] = [];
  const encodes: { startedAt: number; endedAt: number }[] = [];
  const timedReply = new Proxy(engines.reply, {
    get(target, prop) {
      const value = Reflect.get(target, prop) as unknown;
      if (prop === 'speak')
        return async (piece: string) => {
          const startedAt = epoch();
          const made = await target.speak(piece);
          calls.push({
            startedAt,
            endedAt: epoch(),
            words: piece.split(/\s+/u).filter(w => w.length > 0).length,
            speakMs: made.speakMs,
            audioMs: Math.round(made.samples.length / 16),
          });
          return made;
        };
      return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
    },
  });
  // The sound codec as the daemon has it: a channel of the voice host (`60-stream.feature.ts`), so an encode does not block this thread.
  const real: CodecPort = {
    open: linkClass => codecOverThread(() => channel('opus') as unknown as OpusThread, linkClass),
  };
  const codecs: CodecPort = {
    open: linkClass => {
      const codec = real.open(linkClass);
      return {
        decode: async packets => await codec.decode(packets),
        encode: async samples => {
          const startedAt = epoch();
          const out = await codec.encode(samples);
          encodes.push({ startedAt, endedAt: epoch() });
          return out;
        },
        close: () => codec.close(),
      };
    },
  };
  const downstream: SocketDownstream = {
    send: frame => {
      const at = epoch();
      const bytes = frame as Uint8Array;
      const { snapshot, packets } = decodeDownlinkUnit(class_, bytes);
      const sn = snapshot as StreamSnapshot;
      echo = sn.nonce;
      if (sn.state === 'listening' && listeningAt === 0) listeningAt = at;
      if (sn.reply === 'ready' && replyReadyAt === 0) replyReadyAt = at;
      const samples = (sn.audio?.samples ?? 0) + (sn.audio?.next?.samples ?? 0);
      if (speakSentAt > 0 && packets.length > 0 && samples > 0) {
        if (firstSoundAt === 0) firstSoundAt = at;
        units.push({ at, ms: samples / 16, last: sn.audio?.last === true });
        if (sn.audio?.last === true && lastAt === 0) lastAt = at;
      }
      return bytes.byteLength;
    },
    close: () => undefined,
    bufferedBytes: () => 0,
  };
  const stream = new VoiceStream({
    engine: engines.speech,
    reply: timedReply,
    clock: realClock as never,
    codecs,
    downstream,
    streamId: `first-sound-${cell}-${index}`,
    nonce: () => Array.from(crypto.getRandomValues(new Uint8Array(8)), b => b.toString(16).padStart(2, '0')).join(''),
    send: async () => ({ ok: true }),
    mayChat: () => true,
    resolveFerret: async reference => reference,
    recordSent: () => undefined,
    claimFerret: () => () => undefined,
    onEnd: () => undefined,
    log: { info: (m, f) => logs.push({ m, f: (f ?? {}) as Record<string, unknown> }) },
  });
  const openedAt = epoch();
  await stream.open();
  stream.fromClient(
    JSON.stringify({
      t: 'start',
      v: 2,
      codec: 'opus',
      class: class_,
      purpose: 'chat',
      ferretId: 'rig-ferret',
      reply: 'machine',
      timeline: 1,
      behind: 1,
    }),
  );
  const silence = openRealCodec('clean').encode(new Int16Array(UNIT_SAMPLES));
  const t0 = epoch();
  let n = 0;
  const loadStart = loadavg()[0];
  let phase = 0;
  let spoke = false;
  const deadline = t0 + (COLD ? 180_000 : 60_000);
  while (epoch() < deadline) {
    const now = epoch();
    const due = Math.floor((now - t0) / 40) + 1;
    while (n < due) {
      stream.fromClient(encodeUplinkUnit(class_, { packet: silence, control: 'none', echo }));
      n += 1;
    }
    if (!spoke && listeningAt > 0 && replyReadyAt > 0) {
      // A random wait, so the line lands anywhere inside the stream's 200 ms tick.
      if (phase === 0) phase = now + 300 + Math.random() * 200;
      if (now >= phase) {
        spoke = true;
        speakSentAt = epoch();
        stream.fromClient(encodeSpeakFrame({ t: 'speak', id: 1, text }));
      }
    }
    if (lastAt > 0 && now - lastAt > 300) break;
    await sleep(Math.max(1, t0 + n * 40 - epoch()));
  }
  stream.close();
  const loadEnd = loadavg()[0];
  const first = calls[0];
  const encoded = encodes.find(e => first !== undefined && e.startedAt >= first.endedAt - 1);
  // A hole: the part of each unit before the line's last that is not sound (a unit is 200 ms; a short one or a missing one is silence).
  const body = units.filter(u => !u.last);
  const gapMs = body.reduce((sum, u) => sum + Math.max(0, 200 - u.ms), 0);
  const ticksMissing =
    units.length < 2
      ? 0
      : Math.max(
          0,
          Math.round(((units.at(-1) as { at: number }).at - (units[0] as { at: number }).at) / 200) -
            (units.length - 1),
        );
  const refused = logs.filter(l => /refused|failed|dropped/u.test(l.m)).map(l => l.m);
  return {
    kind: 'trial',
    tag: TAG,
    cpus: CPUS,
    cell,
    index,
    cold: COLD,
    ok: firstSoundAt > 0 && first !== undefined,
    pieces: calls.length,
    firstPieceWords: first?.words,
    firstPieceAudioMs: first?.audioMs,
    // The parts, from the frame reaching the stream to the first unit holding sound:
    a_lineToCallMs: first === undefined ? undefined : Math.round(first.startedAt - speakSentAt),
    b_callMs: first === undefined ? undefined : Math.round(first.endedAt - first.startedAt),
    b_hostSynthMs: first === undefined ? undefined : Math.round(first.speakMs),
    c_encodeMs:
      first === undefined || encoded === undefined ? undefined : Math.round(encoded.endedAt - encoded.startedAt),
    d_toFirstUnitMs:
      first === undefined || encoded === undefined || firstSoundAt === 0
        ? undefined
        : Math.round(firstSoundAt - encoded.endedAt),
    totalMs: firstSoundAt > 0 ? Math.round(firstSoundAt - speakSentAt) : undefined,
    secondPieceCallMs: calls[1] === undefined ? undefined : Math.round(calls[1].endedAt - calls[1].startedAt),
    secondPieceWords: calls[1]?.words,
    gapMs: Math.round(gapMs),
    ticksMissing,
    units: units.length,
    openToListeningMs: listeningAt > 0 ? Math.round(listeningAt - openedAt) : undefined,
    openToReplyReadyMs: replyReadyAt > 0 ? Math.round(replyReadyAt - openedAt) : undefined,
    loadStart,
    loadEnd,
    refused,
  };
}

/* ---------------------------------------------------------------- hearing: what the reply voice costs a sentence heard at the same time */

const HEARD_TEXT = 'Please fix the login redirect, run the whole test suite again, and tell me which tests still fail.';
const OVER_TEXT =
  'Here is a long answer that keeps the reply voice busy for a while. First I read the file. Then I changed the redirect. Then I ran the tests.';

interface Clip {
  readonly packets: Uint8Array[];
  readonly lastLoudUnit: number;
}

/** A sentence the reply voice itself made (about 5 s), as the opus packets a phone would send, then 40 s of silence. */
async function makeClip(reply: ReplyVoiceEngine): Promise<Clip> {
  const spoken = await reply.speak(HEARD_TEXT);
  const body = Int16Array.from(spoken.samples, x => Math.max(-32768, Math.min(32767, Math.round(x * 32767))));
  const pcm = new Int16Array(Math.round(16_000 * 0.4) + body.length);
  pcm.set(body, Math.round(16_000 * 0.4));
  const codec = openRealCodec('clean');
  const packets: Uint8Array[] = [];
  let lastLoudUnit = 0;
  for (let i = 0; i < Math.ceil(pcm.length / UNIT_SAMPLES); i += 1) {
    const frame = new Int16Array(UNIT_SAMPLES);
    frame.set(pcm.subarray(i * UNIT_SAMPLES, (i + 1) * UNIT_SAMPLES));
    let e = 0;
    for (const s of frame) e += (s / 32768) ** 2;
    if (Math.sqrt(e / UNIT_SAMPLES) >= 0.02) lastLoudUnit = i;
    packets.push(codec.encode(frame));
  }
  for (let i = 0; i < 1000; i += 1) packets.push(codec.encode(new Int16Array(UNIT_SAMPLES)));
  codec.close();
  return { packets, lastLoudUnit };
}

/**
 * One sentence heard (`over`: while a long reply is being made, started 400 ms before the sentence). The stand-in agent only records
 * the message. Parts as the stream logs them: the pause noticed, the words ready, the message to the ferret.
 */
async function hearTrial(
  engines: { speech: SpeechEngine; reply: ReplyVoiceEngine },
  clip: Clip,
  over: boolean,
  index: number,
): Promise<Record<string, unknown>> {
  const class_ = 'clean' as const;
  const logs: { m: string; f: Record<string, unknown> }[] = [];
  let echo: string | undefined;
  let listeningAt = 0;
  let replyReadyAt = 0;
  let sentAt = 0;
  let speakAt = 0;
  let firstSoundAt = 0;
  const downstream: SocketDownstream = {
    send: frame => {
      const at = epoch();
      const bytes = frame as Uint8Array;
      const { snapshot, packets } = decodeDownlinkUnit(class_, bytes);
      const sn = snapshot as StreamSnapshot;
      echo = sn.nonce;
      if (sn.state === 'listening' && listeningAt === 0) listeningAt = at;
      if (sn.reply === 'ready' && replyReadyAt === 0) replyReadyAt = at;
      if (speakAt > 0 && firstSoundAt === 0 && packets.length > 0 && (sn.audio?.samples ?? 0) > 0) firstSoundAt = at;
      return bytes.byteLength;
    },
    close: () => undefined,
    bufferedBytes: () => 0,
  };
  const codecs: CodecPort = {
    open: linkClass => codecOverThread(() => channel('opus') as unknown as OpusThread, linkClass),
  };
  const stream = new VoiceStream({
    engine: engines.speech,
    reply: engines.reply,
    clock: realClock as never,
    codecs,
    downstream,
    streamId: `hear-${over ? 'over' : 'alone'}-${index}`,
    nonce: () => Array.from(crypto.getRandomValues(new Uint8Array(8)), b => b.toString(16).padStart(2, '0')).join(''),
    send: async () => {
      sentAt = epoch();
      return { ok: true };
    },
    mayChat: () => true,
    resolveFerret: async reference => reference,
    recordSent: () => undefined,
    claimFerret: () => () => undefined,
    onEnd: () => undefined,
    log: { info: (m, f) => logs.push({ m, f: (f ?? {}) as Record<string, unknown> }) },
  });
  await stream.open();
  stream.fromClient(
    JSON.stringify({
      t: 'start',
      v: 2,
      codec: 'opus',
      class: class_,
      purpose: 'chat',
      ferretId: 'rig-ferret',
      reply: 'machine',
      timeline: 1,
      behind: 1,
    }),
  );
  const silence = clip.packets[clip.packets.length - 1] as Uint8Array;
  const t0 = epoch();
  let n = 0;
  let clipStart = -1;
  let startAt = 0;
  let lastLoudAt = 0;
  const loadStart = loadavg()[0];
  while (epoch() < t0 + 60_000) {
    const now = epoch();
    if (startAt === 0 && listeningAt > 0 && replyReadyAt > 0) startAt = now + 500;
    if (clipStart < 0 && startAt > 0 && now >= startAt) {
      if (over) {
        speakAt = epoch();
        stream.fromClient(encodeSpeakFrame({ t: 'speak', id: 1, text: OVER_TEXT }));
        clipStart = n + 10; // the reply voice is working for 400 ms before the sentence begins
      } else clipStart = n;
    }
    const due = Math.floor((now - t0) / 40) + 1;
    while (n < due) {
      const k = clipStart < 0 ? -1 : n - clipStart;
      const packet = k >= 0 && k < clip.packets.length ? (clip.packets[k] as Uint8Array) : silence;
      stream.fromClient(encodeUplinkUnit(class_, { packet, control: 'none', echo }));
      if (k === clip.lastLoudUnit) lastLoudAt = epoch();
      n += 1;
    }
    if (sentAt > 0 && now - sentAt > (over ? 1500 : 300)) break;
    await sleep(Math.max(1, t0 + n * 40 - epoch()));
  }
  stream.close();
  const f = (logs.find(l => l.m === 'voice.stream.sent')?.f ?? {}) as Record<string, number>;
  return {
    kind: 'trial',
    tag: TAG,
    cpus: CPUS,
    cell: over ? 'hear-over' : 'hear-alone',
    index,
    ok: sentAt > 0 && lastLoudAt > 0,
    hearTotalMs: sentAt > 0 && lastLoudAt > 0 ? Math.round(sentAt - lastLoudAt) : undefined,
    endNoticedMs: f.pauseLagMs === undefined ? undefined : Math.round(f.pauseLagMs + (f.behindMs ?? 0)),
    wordsReadyMs: f.flushMs === undefined ? undefined : Math.round(f.flushMs),
    messageMs: f.proofMs === undefined ? undefined : Math.round(f.proofMs + (f.sendMs ?? 0)),
    replyFirstSoundMs: firstSoundAt > 0 && speakAt > 0 ? Math.round(firstSoundAt - speakAt) : undefined,
    loadStart,
    loadEnd: loadavg()[0],
  };
}

/** RIG_WAV=1: three invented sentences spoken as the daemon would say them (its pieces, joined with no gap), as one 16 kHz wav each, for a person's ear. */
async function wavs(engines: { reply: ReplyVoiceEngine }): Promise<void> {
  const SAMPLE_TEXTS = [
    'I found the login redirect in the settings module and fixed it, so the tests should pass now.',
    'Okay, the build failed because one dependency was missing from the lock file, so I added it again.',
    'Your three open pull requests are all green, and the oldest one is ready for you to merge today.',
  ];
  for (const [i, text] of SAMPLE_TEXTS.entries()) {
    const pieces = splitForSpeech(text);
    const parts: Int16Array[] = [];
    for (const piece of pieces) {
      const made = await engines.reply.speak(piece);
      parts.push(Int16Array.from(made.samples, x => Math.max(-32768, Math.min(32767, Math.round(x * 32767)))));
    }
    const pcm = new Int16Array(parts.reduce((sum, p) => sum + p.length, 0));
    let at = 0;
    for (const p of parts) {
      pcm.set(p, at);
      at += p.length;
    }
    const out = new Uint8Array(44 + pcm.length * 2);
    const v = new DataView(out.buffer);
    const t = (pos: number, str: string): void => {
      for (let k = 0; k < str.length; k += 1) v.setUint8(pos + k, str.charCodeAt(k));
    };
    t(0, 'RIFF');
    v.setUint32(4, 36 + pcm.length * 2, true);
    t(8, 'WAVEfmt ');
    v.setUint32(16, 16, true);
    v.setUint16(20, 1, true);
    v.setUint16(22, 1, true);
    v.setUint32(24, 16_000, true);
    v.setUint32(28, 32_000, true);
    v.setUint16(32, 2, true);
    v.setUint16(34, 16, true);
    t(36, 'data');
    v.setUint32(40, pcm.length * 2, true);
    for (let k = 0; k < pcm.length; k += 1) v.setInt16(44 + k * 2, pcm[k] as number, true);
    writeFileSync(join(OUT, `sentence${i + 1}-${TAG}.wav`), out);
    writeFileSync(join(OUT, `sentence${i + 1}-${TAG}.txt`), `${pieces.join(' | ')}\n`);
    console.log(
      `WAV|sentence${i + 1}-${TAG}|${(pcm.length / 16_000).toFixed(2)} s|pieces ${pieces.length}: ${pieces.map(p => p.split(' ').length).join('+')} words`,
    );
  }
}

async function main(): Promise<void> {
  mkdirSync(OUT, { recursive: true });
  const file = join(OUT, `first-sound-${TAG}-${CPUS}.jsonl`);
  const write = (row: object): void => {
    appendFileSync(file, `${JSON.stringify(row)}\n`);
    console.log(`TRIAL|${JSON.stringify(row).slice(0, 700)}`);
  };
  write({
    kind: 'setup',
    tag: TAG,
    cpus: CPUS,
    availableParallelism: availableParallelism(),
    replyThreads: threadsOf(),
    loadavg: loadavg(),
    at: new Date().toISOString(),
    cold: COLD,
    nativeLd: process.env.FY_NATIVE_LD ?? null,
  });
  const engines = await startEngines();
  const kinds = async (when: string): Promise<void> => {
    const sv = await engines.speech.view();
    const rv = await engines.reply.view();
    write({ kind: 'engines', when, speech: sv.runtime, reply: rv.runtime, replyLoaded: rv.loaded });
  };
  await kinds('after start');
  if (process.env.RIG_WAV === '1') {
    await wavs(engines);
    process.exit(0);
  }
  let clip: Clip | undefined;
  for (const cell of CELL_NAMES) {
    for (let i = 0; i < N; i += 1) {
      if (cell === 'hear-alone' || cell === 'hear-over') {
        clip ??= await makeClip(engines.reply);
        write(await hearTrial(engines, clip, cell === 'hear-over', i));
        await sleep(2500); // the reply of an overlap trial finishes
      } else write(await trial(engines, cell, i));
      await sleep(600);
    }
  }
  await kinds('end');
  write({ kind: 'end', loadavg: loadavg(), at: new Date().toISOString() });
  await engines.speech.unload();
  await engines.reply.unload();
  process.exit(0);
}
await main();
