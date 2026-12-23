/**
 * THROWAWAY TIMING RIG (research, never merged): "how long from the end of a sentence to the first spoken word?"
 *
 * A headless phone feeds a recorded sentence, one 40 ms Opus unit at a time in real time, into the daemon's REAL `VoiceStream`
 * with the REAL speech engine (native Parakeet, voice host child) and the REAL reply voice (Kokoro). The agent is a stand-in
 * that answers at once (the model column stays empty). No Chrome, no network: the phone is on another computer.
 *
 * Run the whole thing under `taskset -c <cores>` so the rig process and the voice host children share those cores.
 *
 *   RIG_MODE=clips  : make the three sentences with Kokoro (needs no pinning)
 *   RIG_MODE=times  : the trials (RIG_CPUS label, RIG_N trials per cell, RIG_SENTENCES, RIG_COLD=1 first call cold)
 *
 * Output: $RIG_OUT/trials.jsonl (one line per trial; every stamp), printed `TRIAL|` lines.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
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
import type { ReplyThread, SpeechThread } from '../../../daemon/lib/engine/ports.ts';
import { SpeechEngine } from '../../../daemon/lib/engine/engine.ts';
import { REPLY_FILES, replyNativeThreads } from '../../../daemon/lib/reply/catalog.ts';
import { ReplyVoiceEngine } from '../../../daemon/lib/reply/engine.ts';
import { nativeTargetFor, nativeThreads, type NativeParts } from '../../../daemon/lib/native/catalog.ts';
import { GOOGLE_MODEL, googleTargetFor } from '../../../daemon/lib/google/catalog.ts';
import type { GoogleThread } from '../../../daemon/lib/google/turns.ts';
import { VoiceStream } from '../../../daemon/lib/stream/session.ts';
import { openRealCodec, realCodecs } from '../../support/daemon/stream-codec.ts';
import { DiskFiles, liveHosts, nativeFor, nativeHost } from '../disk-files.ts';

const epoch = (): number => performance.timeOrigin + performance.now();
const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));
const MODE = process.env.RIG_MODE ?? 'times';
const OUT = process.env.RIG_OUT ?? '/home/kirin/rig-times/out';
const CLIPS = process.env.RIG_CLIPS ?? '/home/kirin/rig-times/clips2';
const CPUS = process.env.RIG_CPUS ?? String(availableParallelism());
const TAG = process.env.RIG_TAG ?? 'base';
const N = Number(process.env.RIG_N ?? '10');
const SENTENCES = (process.env.RIG_SENTENCES ?? '2,5,10').split(',').map(Number);
const COLD = process.env.RIG_COLD === '1';
const OVERLAP = process.env.RIG_OVERLAP === '1';
const GOOGLE = process.env.RIG_GOOGLE === '1';
const engineLog: { level: string; m: string; f: unknown }[] = [];
const afterClock = { after: (delay: unknown, fn: () => void) => realClockAfter(delay as number, fn) };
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

const TEXTS: Record<number, string> = {
  2: 'Please run the unit tests again now.',
  5: 'Please fix the login redirect, run the whole test suite again, and tell me which tests still fail.',
  10: 'Please fix the login redirect, then open the settings page and turn the reply speed down, and after that run the whole test suite again, and tell me which tests still fail before you commit anything.',
};
const REPLY_SHORT = 'Okay, I will fix it now.';
const REPLY_LONG =
  'Okay, I found the login redirect in the settings module and I am going to fix it now, then run the whole test suite again to check that nothing else broke.';
const REPLY_OVERLAP =
  'Here is a long answer that keeps the reply voice busy for a while. First I read the file. Then I changed the redirect. Then I ran the tests.';

/* ---------------------------------------------------------------- engines */

async function startEngines(warm: boolean): Promise<{ speech: SpeechEngine; reply: ReplyVoiceEngine }> {
  const speechNative = {
    ...nativeFor(undefined),
    threads: () => (process.env.RIG_SPEECH_THREADS === undefined ? nativeThreads(availableParallelism()) : Number(process.env.RIG_SPEECH_THREADS)),
  };
  const speech = new SpeechEngine({
    http: { request: async url => await fetch(url, { redirect: 'manual' }) },
    files: new DiskFiles(process.env.FY_VOICE_ENGINE_DIR ?? '/home/kirin/voice-models-native/parakeet-tdt-0.6b-v3'),
    native: speechNative,
    clock: afterClock as never,
    machine: () => 'rig machine',
    start: () => nativeHost('speech') as SpeechThread,
    log: {
      info: (m, f) => engineLog.push({ level: 'info', m, f }),
      warn: (m, f) => engineLog.push({ level: 'warn', m, f }),
    },
    ...(GOOGLE
      ? {
          google: { target: googleTargetFor(process.platform, process.arch), model: GOOGLE_MODEL, platform: `${process.platform}-${process.arch}` },
          startGoogle: () => nativeHost('google') as GoogleThread,
        }
      : {}),
  });
  const native: NativeParts = {
    target: nativeTargetFor(process.platform, process.arch),
    threads: () => replyNativeThreads(availableParallelism()),
    platform: `${process.platform}-${process.arch}`,
  };
  const reply = new ReplyVoiceEngine({
    native,
    http: { request: async (url, init) => await fetch(url, init) },
    files: new DiskFiles(process.env.FY_REPLY_VOICE_DIR ?? '/home/kirin/voice-models-native/kokoro-82m-int8'),
    clock: afterClock as never,
    machine: () => 'rig machine',
    start: () => nativeHost('reply') as ReplyThread,
    log: {
      info: (m, f) => engineLog.push({ level: 'reply-info', m, f }),
      warn: (m, f) => engineLog.push({ level: 'reply-warn', m, f }),
    },
    catalog: REPLY_FILES,
  });
  await speech.install();
  await speech.settled();
  if ((await speech.view()).state !== 'ready') throw new Error(`speech not ready ${JSON.stringify(await speech.view())}`);
  await reply.install();
  await reply.settled();
  if ((await reply.view()).state !== 'ready') throw new Error(`reply not ready ${JSON.stringify(await reply.view())}`);
  if (warm) {
    await speech.transcribe(new Float32Array(16_000));
    await reply.warm();
  } else {
    // A cold first call must really load: the installer's own self-test may have left models in memory.
    await speech.unload();
    await reply.unload();
    await sleep(1500);
  }
  return { speech, reply };
}

/* ---------------------------------------------------------------- clips */

interface Clip {
  readonly seconds: number;
  readonly packets: Uint8Array[];
  /** Index of the last unit holding speech (RMS over the threshold). */
  readonly lastLoudUnit: number;
  readonly speechSeconds: number;
}

const rms = (pcm: Int16Array): number => {
  let e = 0;
  for (const s of pcm) e += (s / 32768) ** 2;
  return Math.sqrt(e / Math.max(1, pcm.length));
};

function wavBytes(pcm: Int16Array): Uint8Array {
  const out = new Uint8Array(44 + pcm.length * 2);
  const v = new DataView(out.buffer);
  const t = (at: number, s: string): void => {
    for (let i = 0; i < s.length; i += 1) v.setUint8(at + i, s.charCodeAt(i));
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
  for (let i = 0; i < pcm.length; i += 1) v.setInt16(44 + i * 2, pcm[i] as number, true);
  return out;
}

function readWav(path: string): Int16Array {
  const b = readFileSync(path);
  const at = b.indexOf('data') + 8;
  return new Int16Array(b.buffer.slice(b.byteOffset + at, b.byteOffset + b.byteLength - ((b.byteLength - at) % 2)));
}

async function makeClips(): Promise<void> {
  mkdirSync(CLIPS, { recursive: true });
  const { reply } = await startEngines(true);
  for (const [seconds, text] of Object.entries(TEXTS)) {
    const spoken = await reply.speak(text);
    const lead = new Int16Array(Math.round(16_000 * 0.4));
    const body = Int16Array.from(spoken.samples, x => Math.max(-32768, Math.min(32767, Math.round(x * 32767))));
    const pcm = new Int16Array(lead.length + body.length);
    pcm.set(body, lead.length);
    writeFileSync(join(CLIPS, `s${seconds}.wav`), wavBytes(pcm));
    console.log(`CLIP|s${seconds}|${(pcm.length / 16000).toFixed(2)} s|speakMs ${Math.round(spoken.speakMs)}`);
  }
  await reply.unload();
  process.exit(0);
}

function loadClip(label: number): Clip {
  const pcm = readWav(join(CLIPS, `s${label}.wav`));
  const codec = openRealCodec('clean');
  const units = Math.ceil(pcm.length / UNIT_SAMPLES);
  const packets: Uint8Array[] = [];
  let lastLoudUnit = 0;
  let firstLoud = -1;
  for (let i = 0; i < units; i += 1) {
    const frame = new Int16Array(UNIT_SAMPLES);
    frame.set(pcm.subarray(i * UNIT_SAMPLES, (i + 1) * UNIT_SAMPLES));
    if (rms(frame) >= 0.02) {
      lastLoudUnit = i;
      if (firstLoud < 0) firstLoud = i;
    }
    packets.push(codec.encode(frame));
  }
  // Silence after the sentence: 40 s of it is more than any pause.
  for (let i = 0; i < 1000; i += 1) packets.push(codec.encode(new Int16Array(UNIT_SAMPLES)));
  codec.close();
  return { seconds: pcm.length / 16_000, packets, lastLoudUnit, speechSeconds: (lastLoudUnit - firstLoud + 1) * 0.04 };
}

/* ---------------------------------------------------------------- /proc readers */

interface ThreadCpu {
  readonly name: string;
  readonly ticks: number;
}
interface ProcCpu {
  readonly name: string;
  readonly total: number;
  readonly rssMb: number;
  readonly threads: Map<number, ThreadCpu>;
}
const readProc = (pid: number): ProcCpu | undefined => {
  try {
    const threads = new Map<number, ThreadCpu>();
    let total = 0;
    for (const tid of readdirSync(`/proc/${pid}/task`)) {
      try {
        const stat = readFileSync(`/proc/${pid}/task/${tid}/stat`, 'utf8');
        const open = stat.indexOf('(');
        const close = stat.lastIndexOf(')');
        const rest = stat.slice(close + 2).split(' ');
        const ticks = Number(rest[11]) + Number(rest[12]);
        threads.set(Number(tid), { name: stat.slice(open + 1, close), ticks });
        total += ticks;
      } catch {
        // thread gone
      }
    }
    const status = readFileSync(`/proc/${pid}/status`, 'utf8');
    const rss = /VmRSS:\s+(\d+) kB/u.exec(status);
    const cmd = readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').slice(0, 3).join(' ').slice(0, 60);
    return { name: cmd, total, rssMb: rss === null ? 0 : Math.round(Number(rss[1]) / 1024), threads };
  } catch {
    return undefined;
  }
};
const tree = (): Map<number, ProcCpu> => {
  const out = new Map<number, ProcCpu>();
  for (const pid of [process.pid, ...liveHosts()]) {
    const p = readProc(pid);
    if (p !== undefined) out.set(pid, p);
  }
  return out;
};
const cpuList = (): number[] => {
  const status = readFileSync('/proc/self/status', 'utf8');
  const m = /Cpus_allowed_list:\s+(\S+)/u.exec(status);
  const out: number[] = [];
  for (const part of (m?.[1] ?? '0').split(',')) {
    const [a, b] = part.split('-').map(Number);
    for (let i = a as number; i <= (b ?? a ?? 0); i += 1) out.push(i);
  }
  return out;
};
const MASK = cpuList();
/** Busy, idle and steal jiffies of the cores this process may use (the whole machine's view: other people's work included). */
const coreTimes = (): { busy: number; idle: number; steal: number } => {
  let busy = 0;
  let idle = 0;
  let steal = 0;
  for (const line of readFileSync('/proc/stat', 'utf8').split('\n')) {
    const m = /^cpu(\d+) (.*)$/u.exec(line);
    if (m === null || !MASK.includes(Number(m[1]))) continue;
    const f = (m[2] as string).split(' ').map(Number);
    idle += (f[3] ?? 0) + (f[4] ?? 0);
    steal += f[7] ?? 0;
    busy += f.slice(0, 8).reduce((a, b) => a + b, 0) - (f[3] ?? 0) - (f[4] ?? 0);
  }
  return { busy, idle, steal };
};
const psi = (): string => {
  try {
    return readFileSync('/proc/pressure/cpu', 'utf8').split('\n')[0] ?? '';
  } catch {
    return '';
  }
};
interface Snap {
  at: number;
  procs: Map<number, ProcCpu>;
  cores: { busy: number; idle: number; steal: number };
}
const snap = (): Snap => ({ at: epoch(), procs: tree(), cores: coreTimes() });
/** CPU seconds per process and thread deltas between two snaps, and how many threads did real work (at least 50 ms). */
function delta(a: Snap, b: Snap): Record<string, unknown> {
  const out: Record<string, unknown> = { wallMs: Math.round(b.at - a.at) };
  const per: Record<string, unknown> = {};
  let mine = 0;
  for (const [pid, after] of b.procs) {
    const before = a.procs.get(pid);
    const cpuS = (after.total - (before?.total ?? 0)) / 100;
    mine += cpuS;
    const busyThreads: string[] = [];
    for (const [tid, t] of after.threads) {
      const was = before?.threads.get(tid)?.ticks ?? 0;
      if (t.ticks - was >= 5) busyThreads.push(`${t.name}:${((t.ticks - was) / 100).toFixed(2)}`);
    }
    per[`${pid === process.pid ? 'rig' : 'host'}:${pid}`] = {
      cpuS: Number(cpuS.toFixed(2)),
      rssMb: after.rssMb,
      threadsTotal: after.threads.size,
      threadsBusy: busyThreads.length,
      busy: busyThreads.slice(0, 10),
    };
  }
  const coreBusyS = (b.cores.busy - a.cores.busy) / 100;
  const coreIdleS = (b.cores.idle - a.cores.idle) / 100;
  out.procs = per;
  out.myCpuS = Number(mine.toFixed(2));
  out.coresBusyS = Number(coreBusyS.toFixed(2));
  out.coresIdleS = Number(coreIdleS.toFixed(2));
  // What the cores did that is NOT this rig's own tree: other people's work (a busy server) shows up here.
  out.othersCpuS = Number(Math.max(0, coreBusyS - mine).toFixed(2));
  out.stealS = Number(((b.cores.steal - a.cores.steal) / 100).toFixed(2));
  return out;
}

/* ---------------------------------------------------------------- one trial */

interface TrialResult {
  readonly [k: string]: unknown;
}

async function trial(
  engines: { speech: SpeechEngine; reply: ReplyVoiceEngine },
  clip: Clip,
  label: number,
  index: number,
  replyKind: 'short' | 'long',
  cold: boolean,
  overlap: boolean,
): Promise<TrialResult> {
  const class_ = 'clean' as const;
  const logs: { at: number; m: string; f: Record<string, unknown> }[] = [];
  const stamps: Record<string, number> = {};
  let echo: string | undefined;
  let speakSentAt = 0;
  let firstSoundAt = 0;
  let listeningAt = 0;
  let replyReadyAt = 0;
  let sentAt = 0;
  let workingAt = 0;
  let sentMessage = false;
  let stream!: VoiceStream;
  const replyText = overlap ? REPLY_OVERLAP : replyKind === 'short' ? REPLY_SHORT : REPLY_LONG;
  const sendSpeak = (text: string): void => {
    speakSentAt = epoch();
    stream.fromClient(encodeSpeakFrame({ t: 'speak', id: 1, text }));
  };
  // The reply voice as the stream calls it, timed: when each piece was asked for, when it came back, and what the host says it spent.
  const speaks: { startedAt: number; endedAt: number; words: number; speakMs: number; audioMs: number }[] = [];
  const timedReply = new Proxy(engines.reply, {
    get(target, prop) {
      const value = Reflect.get(target, prop) as unknown;
      if (prop === 'speak')
        return async (text: string) => {
          const startedAt = epoch();
          const made = await target.speak(text);
          speaks.push({
            startedAt,
            endedAt: epoch(),
            words: text.split(/\s+/u).filter(w => w.length > 0).length,
            speakMs: made.speakMs,
            audioMs: Math.round(made.samples.length / 16),
          });
          return made;
        };
      return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
    },
  });
  const downstream: SocketDownstream = {
    send: frame => {
      const at = epoch();
      const bytes = frame as Uint8Array;
      const { snapshot, packets } = decodeDownlinkUnit(class_, bytes);
      const snap_ = snapshot as StreamSnapshot;
      echo = snap_.nonce;
      if (snap_.state === 'listening' && listeningAt === 0) listeningAt = at;
      if (snap_.state === 'working' && workingAt === 0) workingAt = at;
      if (snap_.reply === 'ready' && replyReadyAt === 0) replyReadyAt = at;
      if (speakSentAt > 0 && firstSoundAt === 0 && packets.length > 0 && (snap_.audio?.samples ?? 0) > 0)
        firstSoundAt = at;
      return bytes.byteLength;
    },
    close: () => undefined,
    bufferedBytes: () => 0,
  };
  const openedAt = epoch();
  stream = new VoiceStream({
    engine: engines.speech,
    reply: timedReply,
    clock: realClock as never,
    codecs: realCodecs(),
    downstream,
    streamId: `times-${label}-${index}`,
    nonce: () => Array.from(crypto.getRandomValues(new Uint8Array(8)), b => b.toString(16).padStart(2, '0')).join(''),
    send: async (_ferret, message, sendId) => {
      sentAt = epoch();
      sentMessage = true;
      // The stand-in agent answers at once: the reply line is spoken the moment the message is in.
      if (!overlap) sendSpeak(replyText);
      stamps.messageChars = message.length;
      void sendId;
      return { ok: true };
    },
    mayChat: () => true,
    resolveFerret: async reference => reference,
    recordSent: () => undefined,
    claimFerret: () => () => undefined,
    onEnd: () => undefined,
    log: { info: (m, f) => logs.push({ at: epoch(), m, f: (f ?? {}) as Record<string, unknown> }) },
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
  let clipStartUnit = -1;
  let lastLoudSentAt = 0;
  let clipFeedStartAt = 0;
  let maxLateMs = 0;
  const startSnap = snap();
  let hearStartSnap: Snap | undefined;
  let hearEndSnap: Snap | undefined;
  let replyStartSnap: Snap | undefined;
  let replySnapEnd: Snap | undefined;
  const loadStart = loadavg()[0];
  const deadline = t0 + (cold ? 180_000 : 90_000);
  let overlapSpoke = false;
  while (epoch() < deadline) {
    const now = epoch();
    // Start the sentence 0.5 s after "Listening" and (for a real reply voice) after the reply voice says ready.
    if (clipStartUnit < 0 && listeningAt > 0 && replyReadyAt > 0 && now - Math.max(listeningAt, replyReadyAt) >= 500) {
      if (overlap && !overlapSpoke) {
        overlapSpoke = true;
        sendSpeak(replyText);
        await sleep(400); // the reply voice has started working; the sentence begins now
      }
      clipStartUnit = n;
      clipFeedStartAt = epoch();
      hearStartSnap = snap();
    }
    const due = Math.floor((now - t0) / 40) + 1;
    while (n < due) {
      const k = clipStartUnit < 0 ? -1 : n - clipStartUnit;
      const packet = k >= 0 && k < clip.packets.length ? (clip.packets[k] as Uint8Array) : silence;
      const late = epoch() - (t0 + n * 40);
      if (late > maxLateMs) maxLateMs = late;
      stream.fromClient(encodeUplinkUnit(class_, { packet, control: 'none', echo }));
      if (k === clip.lastLoudUnit) lastLoudSentAt = epoch();
      n += 1;
    }
    if (sentMessage && hearEndSnap === undefined) {
      hearEndSnap = snap();
      replyStartSnap = hearEndSnap;
      if (overlap) replyStartSnap = hearEndSnap;
    }
    if (replySnapEnd === undefined && (overlap ? sentMessage && epoch() - sentAt >= 1500 : firstSoundAt > 0 && epoch() - firstSoundAt >= 1500)) {
      replySnapEnd = snap();
      break;
    }
    await sleep(Math.max(1, t0 + n * 40 - epoch()));
  }
  const endSnap = snap();
  stream.close();
  const loadEnd = loadavg()[0];
  const sentLog = logs.find(l => l.m === 'voice.stream.sent');
  const f = (sentLog?.f ?? {}) as Record<string, number>;
  const other = logs.filter(l => /turn_failed|dropped|held|cancel|echo|fragment|refused|failed/u.test(l.m)).map(l => l.m);
  const total = sentAt > 0 && lastLoudSentAt > 0 ? sentAt - lastLoudSentAt : undefined;
  const parts = {
    s1_endNoticed: f.pauseLagMs === undefined ? undefined : f.pauseLagMs + (f.behindMs ?? 0),
    s2_wordsReady: f.flushMs,
    s3_message: f.proofMs === undefined ? undefined : f.proofMs + (f.sendMs ?? 0),
  };
  return {
    kind: 'trial',
    tag: TAG,
    cpus: CPUS,
    cores: MASK.length,
    cold,
    overlap,
    sentence: label,
    speechSeconds: Number(clip.speechSeconds.toFixed(2)),
    index,
    replyKind: overlap ? 'overlap-long' : replyKind,
    ok: sentMessage && firstSoundAt > 0,
    total_lastWordToMessageMs: total === undefined ? undefined : Math.round(total),
    ...Object.fromEntries(Object.entries(parts).map(([k, v]) => [k, v === undefined ? undefined : Math.round(v)])),
    sendAfterEndOfSpeechMs: total === undefined ? undefined : Math.round(total),
    s5_speakFrameToFirstSoundMs: firstSoundAt > 0 && speakSentAt > 0 ? Math.round(firstSoundAt - speakSentAt) : undefined,
    lastWordToFirstSoundMs:
      firstSoundAt > 0 && lastLoudSentAt > 0 && !overlap ? Math.round(firstSoundAt - lastLoudSentAt) : undefined,
    openToListeningMs: listeningAt > 0 ? Math.round(listeningAt - openedAt) : undefined,
    openToReplyReadyMs: replyReadyAt > 0 ? Math.round(replyReadyAt - openedAt) : undefined,
    workingAfterLastWordMs: workingAt > 0 && lastLoudSentAt > 0 ? Math.round(workingAt - lastLoudSentAt) : undefined,
    logFields: f,
    otherEvents: other,
    reply1: speaks[0] === undefined || speakSentAt === 0 ? undefined : {
      pieces: speaks.length,
      firstPieceWords: speaks[0].words,
      firstPieceAudioMs: speaks[0].audioMs,
      waitBeforeFirstCallMs: Math.round(speaks[0].startedAt - speakSentAt),
      callMs: Math.round(speaks[0].endedAt - speaks[0].startedAt),
      hostSynthMs: Math.round(speaks[0].speakMs),
      callOverheadMs: Math.round(speaks[0].endedAt - speaks[0].startedAt - speaks[0].speakMs),
      afterCallToFirstSoundMs: firstSoundAt > 0 ? Math.round(firstSoundAt - speaks[0].endedAt) : undefined,
      secondPieceCallMs: speaks[1] === undefined ? undefined : Math.round(speaks[1].endedAt - speaks[1].startedAt),
    },
    rigLateMaxMs: Math.round(maxLateMs),
    loadStart,
    loadEnd,
    psiStart: undefined,
    hear:
      hearStartSnap !== undefined && hearEndSnap !== undefined ? delta(hearStartSnap, hearEndSnap) : undefined,
    reply:
      replyStartSnap !== undefined && replySnapEnd !== undefined ? delta(replyStartSnap, replySnapEnd) : undefined,
    whole: delta(startSnap, endSnap),
    clipFeedStartAt,
  };
}

/* ---------------------------------------------------------------- main */

async function main(): Promise<void> {
  mkdirSync(OUT, { recursive: true });
  const file = join(OUT, `trials-${TAG}-${CPUS}.jsonl`);
  const write = (row: object): void => {
    appendFileSync(file, `${JSON.stringify(row)}\n`);
    console.log(`TRIAL|${JSON.stringify(row).slice(0, 900)}`);
  };
  write({
    kind: 'setup',
    tag: TAG,
    cpus: CPUS,
    mask: MASK,
    availableParallelism: availableParallelism(),
    speechThreads: nativeThreads(availableParallelism()),
    replyThreads: replyNativeThreads(availableParallelism()),
    loadavg: loadavg(),
    psi: psi(),
    at: new Date().toISOString(),
    cold: COLD,
    google: GOOGLE,
    nativeLd: process.env.FY_NATIVE_LD ?? null,
  });
  if (!SENTENCES.concat(5).every(x => existsSync(join(CLIPS, `s${x}.wav`)))) {
    const made = Bun.spawn([process.execPath, import.meta.path], { env: { ...process.env, RIG_MODE: 'clips' }, stdout: 'inherit', stderr: 'inherit' });
    await made.exited;
  }
  const clips = new Map<number, Clip>(SENTENCES.concat(5).map(s => [s, loadClip(s)]));
  const engines = await startEngines(!COLD);
  const kinds = async (when: string): Promise<void> => {
    const sv = await engines.speech.view();
    const rv = await engines.reply.view();
    write({ kind: 'engines', when, speech: sv.runtime, speechLoaded: sv.loaded, reply: rv.runtime, replyLoaded: rv.loaded, replySelfTest: rv.selfTest });
  };
  await kinds('after start');
  if (COLD) {
    // The first call after a start: the models load while the call opens. Same 5 s sentence, then everything is warm.
    write({ ...(await trial(engines, clips.get(5) as Clip, 5, 0, 'short', true, false)), first: true });
  }
  for (const s of SENTENCES) {
    for (let i = 0; i < N; i += 1) {
      const replyKind = i % 2 === 0 ? 'short' : 'long';
      write(await trial(engines, clips.get(s) as Clip, s, i, replyKind, false, false));
      await sleep(1500);
    }
  }
  if (OVERLAP) {
    for (let i = 0; i < Math.min(N, 5); i += 1) {
      write(await trial(engines, clips.get(5) as Clip, 5, i, 'long', false, true));
      await sleep(1500);
    }
  }
  for (const pid of liveHosts()) {
    try {
      const maps = readFileSync(`/proc/${pid}/maps`, 'utf8');
      const libs = [...new Set(maps.split('\n').map(l => l.split(/\s+/u).at(-1) ?? '').filter(p => /\.so/u.test(p)))];
      write({
        kind: 'maps',
        pid,
        egl: libs.filter(p => /EGL|GLES|mesa|glvnd/iu.test(p)),
        mediapipe: libs.filter(p => /mediapipe/iu.test(p)),
        sherpa: libs.filter(p => /sherpa|onnxruntime/iu.test(p)).map(p => p.split('/').at(-1)),
        libs: libs.length,
      });
    } catch {
      // host gone
    }
  }
  await kinds('end');
  write({ kind: 'engine', view: JSON.stringify(await engines.speech.view()).slice(0, 1500), log: JSON.stringify(engineLog.filter(e => e.level !== 'info')).slice(0, 3000), replyInfo: JSON.stringify(engineLog.filter(e => e.level === 'reply-info')).slice(0, 1500) });
  write({ kind: 'end', loadavg: loadavg(), psi: psi(), at: new Date().toISOString() });
  await engines.speech.unload();
  await engines.reply.unload();
  process.exit(0);
}

async function probe(): Promise<void> {
  const { speech, reply } = await startEngines(true);
  console.log('PROBE|speech view', JSON.stringify(await speech.view()).slice(0, 2500));
  console.log('PROBE|reply view', JSON.stringify(await reply.view()).slice(0, 2500));
  console.log('PROBE|engineLog', JSON.stringify(engineLog).slice(0, 2500));
  const t = await speech.transcribe(new Float32Array(16_000 * 3));
  console.log('PROBE|transcribe 3 s silence', JSON.stringify(t).slice(0, 300));
  for (const pid of liveHosts()) {
    const maps = readFileSync(`/proc/${pid}/maps`, 'utf8');
    const libs = [...new Set(maps.split('\n').map(l => l.split(/\s+/u).at(-1) ?? '').filter(p => /\.(so|node)/u.test(p)))];
    console.log(`PROBE|host ${pid} libs`, JSON.stringify(libs).slice(0, 2500));
  }
  process.exit(0);
}
/** Per-thread CPU of every process in the tree between two moments, as one line per thread that used at least 2% of a core. */
function threadCensus(a: Map<number, ProcCpu>, b: Map<number, ProcCpu>, wallS: number): string[] {
  const lines: string[] = [];
  let total = 0;
  for (const [pid, after] of b) {
    const before = a.get(pid);
    const rows: { tid: number; name: string; pct: number }[] = [];
    let sum = 0;
    for (const [tid, t] of after.threads) {
      const was = before?.threads.get(tid)?.ticks ?? 0;
      const used = (t.ticks - was) / 100;
      sum += used;
      if (used / wallS >= 0.02) rows.push({ tid, name: t.name, pct: Math.round((used / wallS) * 100) });
    }
    total += sum;
    rows.sort((x, y) => x.tid - y.tid);
    lines.push(`  ${pid === process.pid ? 'rig' : 'host'} ${pid}: ${after.threads.size} threads, ${(sum / wallS).toFixed(2)} cores busy; ${rows.length} threads ≥2%: ${rows.map(r => `${r.name}#${r.tid - (after.threads.keys().next().value as number)}=${r.pct}%`).join(' ')}`);
  }
  lines.unshift(`  all: ${(total / wallS).toFixed(2)} cores busy over ${wallS.toFixed(1)} s`);
  return lines;
}

async function census(): Promise<void> {
  const engines = await startEngines(true);
  console.log('CENSUS|engines speech=' + JSON.stringify((await engines.speech.view()).runtime).slice(0, 400) + ' reply=' + JSON.stringify((await engines.reply.view()).runtime).slice(0, 400));
  const say = (m: string): void => console.log(`CENSUS|${m}`);
  const phase = async (name: string, ms: number): Promise<void> => {
    const a = tree();
    const t = epoch();
    await sleep(ms);
    const lines = threadCensus(a, tree(), (epoch() - t) / 1000);
    say(`${name}`);
    for (const l of lines) say(l);
  };
  say(`cores=${MASK.length} speechThreads=${nativeThreads(availableParallelism())} replyThreads=${replyNativeThreads(availableParallelism())} load=${loadavg().map(x => x.toFixed(1)).join(',')} google=${GOOGLE}`);
  await sleep(3000);
  await phase('A engines loaded, NO call open, 10 s', 10_000);
  const clip = loadClip(5);
  const logs: string[] = [];
  let echo: string | undefined;
  let sentAt = 0;
  let listening = false;
  let replyReady = false;
  let audioLast = false;
  let stream!: VoiceStream;
  const downstream: SocketDownstream = {
    send: frame => {
      const { snapshot } = decodeDownlinkUnit('clean', frame as Uint8Array);
      const sn = snapshot as StreamSnapshot;
      echo = sn.nonce;
      if (sn.state === 'listening') listening = true;
      if (sn.reply === 'ready') replyReady = true;
      if (sn.audio?.last === true) audioLast = true;
      return (frame as Uint8Array).byteLength;
    },
    close: () => undefined,
    bufferedBytes: () => 0,
  };
  stream = new VoiceStream({
    engine: engines.speech,
    reply: engines.reply,
    clock: realClock as never,
    codecs: realCodecs(),
    downstream,
    streamId: 'census',
    nonce: () => Array.from(crypto.getRandomValues(new Uint8Array(8)), b => b.toString(16).padStart(2, '0')).join(''),
    send: async () => {
      sentAt = epoch();
      stream.fromClient(encodeSpeakFrame({ t: 'speak', id: 1, text: REPLY_LONG }));
      return { ok: true };
    },
    mayChat: () => true,
    resolveFerret: async r => r,
    recordSent: () => undefined,
    claimFerret: () => () => undefined,
    onEnd: () => undefined,
    log: { info: (m, f) => logs.push(m + JSON.stringify(f ?? {})) },
  });
  await stream.open();
  stream.fromClient(JSON.stringify({ t: 'start', v: 2, codec: 'opus', class: 'clean', purpose: 'chat', ferretId: 'rig-ferret', reply: 'machine', timeline: 1, behind: 1 }));
  const silence = clip.packets[clip.packets.length - 1] as Uint8Array;
  let unit = 0;
  let mode: 'silence' | 'clip' = 'silence';
  let clipAt = 0;
  const t0 = epoch();
  let stop = false;
  const feeder = (async (): Promise<void> => {
    while (!stop) {
      const due = Math.floor((epoch() - t0) / 40) + 1;
      while (unit < due) {
        const k = mode === 'clip' ? unit - clipAt : -1;
        const packet = k >= 0 && k < clip.packets.length ? (clip.packets[k] as Uint8Array) : silence;
        stream.fromClient(encodeUplinkUnit('clean', { packet, control: 'none', echo }));
        unit += 1;
      }
      await sleep(Math.max(1, t0 + unit * 40 - epoch()));
    }
  })();
  while (!(listening && replyReady)) await sleep(100);
  await sleep(4000);
  await phase('B call OPEN and SILENT (silence units fed), 12 s', 12_000);
  const a = tree();
  const tStart = epoch();
  clipAt = unit;
  mode = 'clip';
  while (sentAt === 0 && epoch() - tStart < 40_000) await sleep(50);
  const speakWall = (sentAt - tStart) / 1000;
  const b = tree();
  say('C he is SPEAKING a 5 s sentence until the message is sent');
  for (const l of threadCensus(a, b, speakWall)) say(l);
  const a2 = tree();
  const t2 = epoch();
  while (!audioLast && epoch() - t2 < 40_000) await sleep(100);
  const answerWall = (epoch() - t2) / 1000;
  say('D the ferret ANSWERS (long reply line spoken, until its last sound)');
  for (const l of threadCensus(a2, tree(), answerWall)) say(l);
  await sleep(3000);
  await phase('E call open and SILENT again after the answer, 12 s', 12_000);
  stop = true;
  await feeder;
  stream.close();
  say('LOG ' + logs.filter(l => /spoke|sent|warm/u.test(l)).join(' ¦ ').slice(0, 800));
  await engines.speech.unload();
  await engines.reply.unload();
  process.exit(0);
}
if (MODE === 'census') await census();
else if (MODE === 'probe') await probe();
else if (MODE === 'clips') await makeClips();
else await main();
