/**
 * MANUAL RIG (never in CI: not a `*.test.ts`): "the spoken reply comes late and in pieces", measured at what the page PLAYS.
 *
 * The daemon's REAL `VoiceStream` with the real speech engine and reply voice (voice host child process, the sound codec in the host as the
 * daemon has it), a real headless Chrome running the SHIPPED voice mode, a shaped link in between (`../voice-rig/world.ts`), and a fake
 * agent that writes ONE row holding several `<voice>` lines at once (the text is there at once; the sound is what is measured).
 * Per run it writes one JSON line: the first sound after the text, the gaps (the page's `AudioBufferSourceNode.start` schedule: a gap is the
 * player having nothing to play for more than 30 ms while the reply is not over), the seconds of work for one second of speech, the engine that
 * spoke, the load of the machine, and the audio context's own clock against the wall clock (the sound that really comes out).
 *
 * Run it under `taskset` through `run.sh`. Environment: RIG_CELL (a name), RIG_RUNS, RIG_ENGINE (native|wasm: the REPLY voice), RIG_JITTER
 * (ms spread of the jitter model, `gaps.ts`), RIG_LOSS (probability per segment of a one second stall: the shaper's TCP model), RIG_RTT
 * (ms), RIG_STALL_MS and RIG_STALLS (the way of the sound is stopped for that many ms, that many times, each in the middle of a long line: the one
 * way to MAKE a hole when sound is sent ahead, `proof.sh`), RIG_OUT, RIG_SEED, RIG_MAX_S (longest session), FY_VOICE_ENGINE_DIR, FY_REPLY_VOICE_DIR, FY_NATIVE_LD.
 */
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { availableParallelism, homedir, loadavg, tmpdir } from 'node:os';
import { mkdtemp, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { LinkProfile } from '../../../../../../scripts/test/shaper/index.ts';
import { StreamStartSchema } from '../../../contract/index.ts';
import { VoiceHost, voiceHostCommand } from '../../../daemon/adapters/voice-host-client.ts';
import type { ReplyThread, SpeechThread } from '../../../daemon/lib/engine/ports.ts';
import { SpeechEngine } from '../../../daemon/lib/engine/engine.ts';
import { REPLY_FILES, replyNativeThreads } from '../../../daemon/lib/reply/catalog.ts';
import { splitForSpeech } from '../../../daemon/lib/reply/chunks.ts';
import { ReplyVoiceEngine } from '../../../daemon/lib/reply/engine.ts';
import { nativeTargetFor, type NativeParts } from '../../../daemon/lib/native/catalog.ts';
import { codecOverThread, type CodecPort, type OpusThread } from '../../../daemon/lib/stream/opus.ts';
import { processSpawn } from '../../support/daemon/process-spawn.ts';
import { DiskFiles, nativeFor } from '../disk-files.ts';
import { readPcm, wavOf } from '../voice-rig/clip.ts';
import { buildScene, epoch, runPage, startBridge, startLinks, type Engines } from '../voice-rig/world.ts';
import { clockStalls, gapsOf, jitterOf, seeded, selfCheck, type Start } from './gaps.ts';

if (process.argv.includes('--self-check')) {
  selfCheck();
  process.exit(0);
}

const CELL = process.env.RIG_CELL ?? 'cell';
const RUNS = Number(process.env.RIG_RUNS ?? '3');
const WASM = process.env.RIG_ENGINE === 'wasm';
const JITTER = Number(process.env.RIG_JITTER ?? '0');
const LOSS = Number(process.env.RIG_LOSS ?? '0');
const RTT = Number(process.env.RIG_RTT ?? '0');
const SEED = Number(process.env.RIG_SEED ?? '1');
/** The way of the sound stops for this long (ms) … */
const STALL_MS = Number(process.env.RIG_STALL_MS ?? '0');
/** … this many times, the first after STALL_FIRST_UNIT sound units went out and then one every STALL_EVERY_UNITS (a unit is 200 ms of sound). */
const STALLS = Number(process.env.RIG_STALLS ?? '0');
const STALL_FIRST_UNIT = 40;
const STALL_EVERY_UNITS = 60;
const MAX_S = Number(process.env.RIG_MAX_S ?? '300');
const OUT = process.env.RIG_OUT ?? `${tmpdir()}/voice-breaks`;
const CLIP = join(import.meta.dir, '../dev/speed-bench/clip-5s.wav');

/** Invented lines, about 40 seconds of speech in all (the rig prints the real seconds). All written to the transcript at once. */
const LINES = [
  'I looked at the failing login test and found the cause.',
  'The page moved on before the session was saved, because a callback was missing an await.',
  'I added the await, then I ran the whole test suite again to be sure nothing else broke.',
  'All of the tests pass now, including the two that were flaky yesterday, and the build is green.',
  'I also tidied the error message, so the next person sees a clear reason when a sign in fails.',
  'Nothing else needs your attention, so I will leave the change ready for you to review whenever you like.',
  'If you would like, I can also write a short note for the pull request that explains what changed and why it mattered.',
  'That is everything for now, so I will wait here until you tell me what to do next.',
];
const EXPECTED_PIECES = LINES.reduce((sum, line) => sum + splitForSpeech(line).length, 0);

const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));
const afterClock = {
  after: (delay: unknown, fn: () => void) => {
    const timer = setTimeout(fn, delay as number);
    return () => clearTimeout(timer);
  },
};

const spoke: { at: number; engine: string; seconds: number; audioSeconds: number }[] = [];
const hostPids: number[] = [];
const ld = process.env.FY_NATIVE_LD;
const host = new VoiceHost({
  spawn: processSpawn({ pids: hostPids }, ld === undefined ? {} : { LD_LIBRARY_PATH: ld }),
  clock: { nowMs: () => Date.now(), after: (delay, fn) => afterClock.after(delay, fn) },
  command: voiceHostCommand(),
  idleMs: 30_000,
});
const channel = <C extends { readonly kind: string }, R extends { readonly ok: true }>(
  engine: 'speech' | 'reply' | 'opus',
) =>
  host.channel<C, R>(engine, engine === 'reply' ? 'reply voice' : engine === 'opus' ? 'sound codec' : 'speech engine');

async function startEngines(): Promise<Engines> {
  const speech = new SpeechEngine({
    http: { request: async url => await fetch(url, { redirect: 'manual' }) },
    files: new DiskFiles(
      process.env.FY_VOICE_ENGINE_DIR ?? join(homedir(), 'voice-models-native/parakeet-tdt-0.6b-v3'),
    ),
    native: nativeFor(undefined),
    clock: afterClock as never,
    machine: () => 'rig machine',
    start: () => channel('speech') as unknown as SpeechThread,
    log: { info: () => undefined, warn: () => undefined },
  });
  const native: NativeParts = {
    target: WASM ? undefined : nativeTargetFor(process.platform, process.arch),
    threads: () => replyNativeThreads(availableParallelism(), process.arch),
    platform: `${process.platform}-${process.arch}`,
  };
  const reply = new ReplyVoiceEngine({
    native,
    http: { request: async (url, init) => await fetch(url, init) },
    files: new DiskFiles(process.env.FY_REPLY_VOICE_DIR ?? join(homedir(), 'voice-models-native/kokoro-82m-int8')),
    clock: afterClock as never,
    machine: () => 'rig machine',
    start: () => channel('reply') as unknown as ReplyThread,
    log: {
      info: (message, fields) => {
        if (message === 'voice.reply.spoke')
          spoke.push({
            at: epoch(),
            engine: String(fields?.engine),
            seconds: Number(fields?.seconds),
            audioSeconds: Number(fields?.audioSeconds),
          });
      },
      warn: message => process.stderr.write(`reply warn: ${message}\n`),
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
  await speech.transcribe(new Float32Array(16_000));
  await reply.warm();
  return {
    speech,
    reply,
    stop: async () => {
      await speech.unload();
      await reply.unload();
    },
  };
}

/** The sound codec as the daemon has it: a channel of the voice host, so an encode does not block this thread. */
const codecs: CodecPort = {
  open: linkClass => codecOverThread(() => channel('opus') as unknown as OpusThread, linkClass),
};

/**
 * How fast this process answers a request while a call runs (a stand-in for the daemon's answer to `GET /v1/sessions`: the same event loop, a
 * real HTTP round trip over loopback every 100 ms). The stand-in is the rig process itself, which runs at its own priority, as the daemon does.
 */
function startPing(): () => { n: number; p50: number; p95: number; max: number } {
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('ok') });
  const latencies: number[] = [];
  let live = true;
  void (async () => {
    while (live) {
      const began = performance.now();
      await fetch(`http://127.0.0.1:${String(server.port)}/ping`)
        .then(response => response.text())
        .catch(() => undefined);
      latencies.push(performance.now() - began);
      await sleep(100);
    }
  })();
  return () => {
    live = false;
    server.stop(true);
    const sorted = [...latencies].sort((a, b) => a - b);
    const at = (share: number): number =>
      Math.round((sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))] ?? 0) * 10) / 10;
    return { n: sorted.length, p50: at(0.5), p95: at(0.95), max: at(1) };
  };
}

/**
 * The priority of every thread of one process, read back from /proc/<pid>/task/*\/stat (field 19, nice) and \/comm: how many threads of each name at
 * each level. This is the TRUE level, whatever the rig asked for (`setPriority(0)` from 10 is refused to a normal user and changes nothing).
 */
async function levelsOf(pid: number | undefined): Promise<string> {
  if (pid === undefined) return 'no pid';
  const count = new Map<string, number>();
  for (const tid of await readdir(`/proc/${String(pid)}/task`).catch(() => [])) {
    const stat = await readFile(`/proc/${String(pid)}/task/${tid}/stat`, 'utf8').catch(() => '');
    const comm = (await readFile(`/proc/${String(pid)}/task/${tid}/comm`, 'utf8').catch(() => '?')).trim();
    const nice = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[16];
    const key = `${comm}@${String(nice)}`;
    count.set(key, (count.get(key) ?? 0) + 1);
  }
  return [...count].map(([key, n]) => `${key}x${String(n)}`).join(' ');
}

/**
 * Whether the daemon's line says what the rig measured (the order's rule: the holes count the same, the longest within 50 ms). A call the line
 * says `not known` for does not agree. A pause (between lines) is counted by the page from when the line was sent less its own 150 ms lead, so the
 * rig's raw hole between two lines can differ from it; the numbers are printed side by side for a person to read.
 */
function agreeOf(
  line: Record<string, string | number | boolean> | undefined,
  count: number,
  longestMs: number,
  totalMs: number,
): AgreeVerdict | string {
  if (line === undefined) return 'no counts line from the daemon';
  const { gaps, pauses, longestGapMs, gapMs, pauseMs } = line;
  if (typeof gaps !== 'number' || typeof pauses !== 'number' || typeof longestGapMs !== 'number')
    return { known: false, sameCount: false, longestChecked: false, longestWithin50: false, totalWithin50: false };
  const daemonTotal = Number(gapMs) + Number(pauseMs);
  // The daemon's longest is the longest hole INSIDE a line; the rig's may be a pause between lines. So the longest is compared only when the daemon saw no pause.
  const longestChecked = pauses === 0;
  return {
    known: true,
    sameCount: gaps + pauses === count,
    longestChecked,
    longestWithin50: !longestChecked || Math.abs(longestGapMs - longestMs) <= 50,
    totalWithin50: Math.abs(daemonTotal - totalMs) <= 50 * Math.max(1, count),
  };
}

interface AgreeVerdict {
  readonly known: boolean;
  readonly sameCount: boolean;
  readonly longestChecked: boolean;
  readonly longestWithin50: boolean;
  readonly totalWithin50: boolean;
}

interface PageLog {
  audio: { kind: 'start' | 'stop'; at: number; heardAt?: number; seconds?: number }[];
  clock?: { w: number; c: number }[];
  lines: { at: number; id: string; what: string }[];
}

async function oneRun(
  engines: Engines,
  scene: { css: string; js: string },
  wavPath: string,
  index: number,
): Promise<Record<string, unknown>> {
  spoke.length = 0;
  const random = seeded(SEED * 1000 + index);
  const jitter = JITTER > 0 ? jitterOf(JITTER, random) : undefined;
  let lastPacketAt = 0;
  let packetFrames = 0;
  /** How many stops of the way this call has had so far. */
  let stallsDone = 0;
  /** Every downlink unit with sound as the machine sent it (epoch ms), for the three clocks of a gap: made, sent, played. */
  const sentUnits: { at: number; packets: number }[] = [];
  const streamLog: string[] = [];
  /** The daemon's own line of counts at the end of this call (`voice.stream.counts`), set when the stream ends. */
  let daemonCounts: Record<string, string | number | boolean> | undefined;
  const bridge = startBridge(
    engines,
    scene,
    undefined,
    (message, fields) => {
      if (message === 'voice.stream.counts' && fields !== undefined) daemonCounts = fields;
      if (streamLog.length < 40) streamLog.push(`${message} ${JSON.stringify(fields ?? {})}`.slice(0, 160));
    },
    { codecs },
    {
      ...(jitter === undefined && STALL_MS === 0
        ? {}
        : {
            hold: () => {
              const due =
                STALL_MS > 0 &&
                stallsDone < STALLS &&
                sentUnits.length >= STALL_FIRST_UNIT + stallsDone * STALL_EVERY_UNITS;
              if (due) stallsDone += 1;
              return (jitter?.() ?? 0) + (due ? STALL_MS : 0);
            },
          }),
      frame: ({ at, packets }) => {
        if (packets > 0) {
          lastPacketAt = at;
          packetFrames += 1;
          sentUnits.push({ at, packets });
        }
      },
    },
  );
  const profile: LinkProfile = { name: CELL, rttMs: RTT, kbps: 0, loss: LOSS };
  const links = startLinks(profile, bridge.port);
  const stamps = bridge.begin(`breaks-${CELL}-${String(index)}`);
  const loadStart = loadavg();
  const stopPing = startPing();
  let levels: string | undefined;
  let wroteAt = 0;
  try {
    const log = (await runPage({
      bridgePort: bridge.port,
      links,
      wavPath,
      seconds: MAX_S,
      endSettleMs: 1_500,
      onMicOpen: () => {
        void (async () => {
          while (stamps.firstUnitAt === undefined) await sleep(50);
          await sleep(10_000);
          wroteAt = epoch();
          bridge.agentSays(LINES.map(line => `<voice>${line}</voice>`).join('\n'));
        })();
      },
      until: async read => {
        const lastSpoke = spoke.at(-1)?.at ?? 0;
        // Every piece made, or (the daemon cut the lines another way than this file counted) nothing made for 20 s.
        const made = spoke.length >= EXPECTED_PIECES || (spoke.length > 0 && epoch() - lastSpoke > 20_000);
        if (wroteAt === 0 || !made) return false;
        const page = (await read()) as unknown as PageLog;
        levels ??= await levelsOf(hostPids.at(-1));
        const starts = page.audio.filter(entry => entry.kind === 'start');
        const end = Math.max(0, ...starts.map(s => (s.heardAt ?? 0) + (s.seconds ?? 0) * 1000));
        return starts.length > 0 && epoch() > end + 800 && epoch() - lastPacketAt > 2_500;
      },
    })) as unknown as PageLog;
    const starts: Start[] = log.audio
      .filter(entry => entry.kind === 'start' && entry.heardAt !== undefined)
      .map(entry => ({ at: entry.at, heardAt: entry.heardAt as number, seconds: entry.seconds ?? 0 }));
    const gaps = gapsOf(starts);
    // The raw clocks of this run, for a gap to be read as made late, sent late or played late (not printed: pulled from the run folder).
    writeFileSync(
      join(OUT, `detail-${CELL}-${String(index)}.json`),
      JSON.stringify({ wroteAt, speakAt: stamps.speakFrameAt, spoke, sent: sentUnits, audio: log.audio }),
    );
    for (let waited = 0; daemonCounts === undefined && waited < 10_000; waited += 250) await sleep(250);
    const ping = stopPing();
    const speakAt = stamps.speakFrameAt[0];
    const workS = spoke.reduce((sum, piece) => sum + piece.seconds, 0);
    const audioS = spoke.reduce((sum, piece) => sum + piece.audioSeconds, 0);
    const stalls =
      gaps.firstHeardAt === undefined || gaps.lastEndAt === undefined
        ? undefined
        : clockStalls(log.clock ?? [], gaps.firstHeardAt, gaps.lastEndAt);
    return {
      cell: CELL,
      run: index,
      engine: spoke[0]?.engine ?? 'none',
      jitterMs: JITTER,
      stallMs: STALL_MS,
      stalls: stallsDone,
      loss: LOSS,
      rttMs: RTT,
      cpus: availableParallelism(),
      loadStart: loadStart.map(n => Math.round(n * 10) / 10),
      loadEnd: loadavg().map(n => Math.round(n * 10) / 10),
      pieces: spoke.length,
      expectedPieces: EXPECTED_PIECES,
      speechSeconds: Math.round(audioS * 10) / 10,
      workPerSecond: audioS > 0 ? Math.round((workS / audioS) * 100) / 100 : undefined,
      firstSoundAfterTextMs:
        gaps.firstHeardAt === undefined || wroteAt === 0 ? undefined : Math.round(gaps.firstHeardAt - wroteAt),
      firstSoundAfterSpeakMs:
        gaps.firstHeardAt === undefined || speakAt === undefined ? undefined : Math.round(gaps.firstHeardAt - speakAt),
      units: gaps.units,
      playedSpanS: Math.round(gaps.spanMs / 100) / 10,
      gapCount: gaps.count,
      gapsPerMinute: Math.round(gaps.perMinute * 10) / 10,
      longestGapMs: Math.round(gaps.longestMs),
      gapTotalMs: Math.round(gaps.totalMs),
      gapsMs: gaps.gaps.map(gap => Math.round(gap.ms)),
      // The daemon's line of counts beside the rig's own numbers above (gapCount, longestGapMs, gapTotalMs, counted from the page's `start` schedule):
      // the page counts gaps (inside a line) and pauses (between lines) apart, the rig does not know lines, so compare gaps + pauses with gapCount.
      daemonCounts,
      countsAgree: agreeOf(daemonCounts, gaps.count, gaps.longestMs, gaps.totalMs),
      packetFrames,
      clockStalls: stalls,
      pingMs: ping,
      levels: { rig: await levelsOf(process.pid), host: levels ?? 'not read' },
      linesSaid: log.lines.filter(line => line.what === 'said').length,
      lineOutcomes: log.lines.map(line => line.what).slice(0, 20),
      speakFrames: stamps.speakFrameAt.length,
      startFrame: spoke.length === 0 ? JSON.stringify(stamps.start[0]).slice(0, 300) : undefined,
      startCheck:
        spoke.length === 0 ? JSON.stringify(StreamStartSchema.safeParse(stamps.start[0])).slice(0, 400) : undefined,
      streamLog: spoke.length === 0 ? streamLog : undefined,
    };
  } finally {
    links.stop();
    bridge.stop();
  }
}

async function main(): Promise<void> {
  mkdirSync(OUT, { recursive: true });
  const file = join(OUT, `breaks-${CELL}.jsonl`);
  const work = await mkdtemp(join(tmpdir(), 'ferretry-voice-breaks-'));
  const clip = await readPcm(CLIP);
  const wavPath = join(work, 'mic.wav');
  await Bun.write(wavPath, wavOf(MAX_S, [{ at: 1, pcm: clip }]));
  console.log(
    `BREAKS|${CELL}|engine=${WASM ? 'wasm' : 'native'} jitter=${JITTER} loss=${LOSS} rtt=${RTT} cpus=${availableParallelism()} threads=${replyNativeThreads(availableParallelism(), process.arch)} load=${loadavg()
      .map(n => n.toFixed(1))
      .join(' ')} pieces=${EXPECTED_PIECES}`,
  );
  const engines = await startEngines();
  const scene = await buildScene(work, import.meta.dir);
  for (let index = 0; index < RUNS; index += 1) {
    const result = await oneRun(engines, scene, wavPath, index).catch((error: unknown) => ({
      cell: CELL,
      run: index,
      failed: error instanceof Error ? error.message : String(error),
    }));
    appendFileSync(file, `${JSON.stringify(result)}\n`);
    const line = JSON.stringify(result);
    for (let at = 0; at < line.length; at += 200)
      console.log(`RESULT|${CELL}|${String(index)}|${line.slice(at, at + 200)}`);
    await sleep(2_000);
  }
  await engines.stop();
  console.log(`BREAKS|${CELL}|done ${new Date().toISOString()}`);
  process.exit(0);
}

await main();
