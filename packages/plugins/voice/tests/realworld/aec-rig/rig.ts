/**
 * THE AEC RIG: the SHIPPED voice mode (`VoiceModeSlot` with the browser's own microphone and `<audio>` output, the page's own
 * canceller and barge-in rule) in a real headful Chrome, with the daemon's REAL speech engine, Kokoro and `VoiceStream` behind it
 * (`voice-rig/world.ts`). The reply it plays goes through the operating system's loop (`audio-loop.ts`: a private PulseAudio whose
 * speaker comes straight back as the microphone), so the browser's echo cancellation is ON and has real work to do. Optionally a
 * PERSON's clip is played into the same loop at a known moment. From the page's own stamps it counts, per run (`score.ts`):
 * false pauses and cuts the echo caused, and for a person talking over the reply, missed barge-ins and the time to pause and to cut.
 * A recorder on the private speaker's monitor proves the reply was really HEARD (a muted reply that is only scheduled scores nothing).
 */
import { appendFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { splitForSpeech } from '../../../daemon/lib/reply/chunks.ts';
import { type Engines, type StreamLog, buildScene, startBridge, startEngines } from '../voice-rig/world.ts';
import type { StreamParts } from '../../../daemon/lib/stream/session.ts';
import { type Loop, type Tools, startLoop } from './audio-loop.ts';
import { startLoad } from './load.ts';
import {
  CELLS,
  type Cell,
  type CellSummary,
  type PageStamps,
  MONITOR_WINDOW_MS,
  type RunScore,
  renderTable,
  scoreRun,
  summarizeCell,
  windowRms,
} from './score.ts';

/** The reply, one `<voice>` line each: the first word alone, then the rest (the reply of 3423's echo gate, so the two are comparable). */
const STANDARD_REPLY = [
  'Welcome!',
  'I looked at the login redirect and found the bug.',
  'The session cookie was written after the redirect, so the page never saw it.',
  'I moved the write before the redirect, and the tests pass now.',
] as const;
const RATE = 16_000;

/** KWS spike: 6 s of music with no speech (chords on a beat, a noise hi-hat), about as loud as a voice clip. */
function musicClip(): Float32Array {
  const out = new Float32Array(RATE * 6);
  const chords = [
    [261.6, 329.6, 392],
    [220, 261.6, 329.6],
    [174.6, 220, 261.6],
    [196, 246.9, 293.7],
  ];
  let seed = 7;
  for (let i = 0; i < out.length; i += 1) {
    const t = i / RATE;
    const chord = chords[Math.floor(t / 1.5) % chords.length] ?? [];
    const beat = t % 0.5;
    let v = 0;
    for (const f of chord) v += Math.sin(2 * Math.PI * f * t) + 0.3 * Math.sin(4 * Math.PI * f * t);
    v *= 0.12 * (0.6 + 0.4 * Math.exp(-beat * 6));
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    const noise = (seed / 0x7fffffff) * 2 - 1;
    v += 0.15 * noise * Math.exp(-((t + 0.25) % 0.5) * 40);
    v += 0.4 * Math.sin(2 * Math.PI * 55 * t) * Math.exp(-beat * 10);
    out[i] = Math.max(-1, Math.min(1, v * 0.6));
  }
  return out;
}
/** The lines the cell's reply is spoken in. */
const replyOf = (cell: Cell): readonly string[] => cell.reply ?? STANDARD_REPLY;
const replyMsOf = (shared: { readonly replyMs: ReadonlyMap<string, number> }, cell: Cell): number =>
  shared.replyMs.get(replyOf(cell).join('|')) ?? 0;
/** How loud the person is, against the clip's own level (`FY_VOICE_AEC_PERSON_GAIN`; 3423's echo gate uses 0.5). */
const PERSON_GAIN = Number(process.env.FY_VOICE_AEC_PERSON_GAIN ?? '0.5');
/** The control run: a person alone, to read how long the loop and the page take to carry a sound (not a cell of the matrix). */
const CONTROL: Cell = { id: 'control', words: 'Stop.', atS: 3 };

/** The first second (ms) a 20 ms window of `samples` is at the barge-in floor: where the clip's sound really starts. */
function onsetMs(samples: Float32Array): number {
  const window = 320;
  for (let at = 0; at + window <= samples.length; at += window) {
    let energy = 0;
    for (let index = at; index < at + window; index += 1) energy += (samples[index] as number) ** 2;
    if (Math.sqrt(energy / window) >= 0.02) return (at / RATE) * 1000;
  }
  return 0;
}

interface RunRecord {
  readonly cell: string;
  readonly run: number;
  readonly score: RunScore;
  readonly raw: {
    readonly page: PageStamps;
    readonly sent: readonly { at: number; message: string }[];
    /** The private speaker's monitor, as the RMS of each 100 ms window from `monitorStartAt`. */
    readonly monitor: readonly number[];
    readonly monitorStartAt: number;
  };
  readonly nominalAt: number | undefined;
}

export interface RigOptions {
  /** Parts the rig's stream is given besides its own (the speaker lock's embedder, to measure the cells with the lock on). */
  readonly streamParts?: Partial<StreamParts>;
  readonly tools: Tools;
  readonly runs: number;
  readonly cells: readonly string[] | undefined;
  readonly out: string;
  /** Self-test of the gate: mutes every media element in the page, so the reply is scheduled and played but never reaches the speaker. */
  readonly muteReply?: boolean;
  readonly log: (message: string) => void;
}

export interface RigResult {
  readonly cells: readonly CellSummary[];
  readonly table: string;
  readonly records: readonly RunRecord[];
  /** ms from the control person's nominal first sound to the first loud unit the phone sent (the rig's own constant). */
  readonly loopMs: number | undefined;
  readonly failures: readonly string[];
}

interface Shared {
  readonly engines: Engines;
  readonly bridge: ReturnType<typeof startBridge>;
  readonly loop: Loop;
  readonly tools: Tools;
  readonly clips: ReadonlyMap<string, { readonly samples: Float32Array; readonly onsetMs: number }>;
  /** How long each reply runs (ms), by the reply's lines joined: the standard one and any cell's own. */
  readonly replyMs: ReadonlyMap<string, number>;
  readonly muteReply: boolean;
  readonly log: (message: string) => void;
}

const epoch = (): number => performance.timeOrigin + performance.now();
const sleepUntil = async (at: number): Promise<void> => {
  const wait = at - epoch();
  if (wait > 0) await Bun.sleep(wait);
};

/**
 * `FY_VOICE_AEC_LOG`: a file the rig appends one JSON line to for everything the machine's stream logs (`voice.stream.dropped`
 * and the rest: codes and counts, never a word) and every `[voice-mode]` line the page writes (`words not acted on: …`), each with
 * its run. It is how a missed stop is read: dropped and why, held, sent as words, or heard and not acted on by the page.
 */
const LOG_FILE = process.env.FY_VOICE_AEC_LOG;
function writeLog(run: string, entry: Record<string, unknown>): void {
  if (LOG_FILE !== undefined) appendFileSync(LOG_FILE, `${JSON.stringify({ at: Date.now(), run, ...entry })}\n`);
}
/** The run the machine's stream is serving now (one page at a time). */
let currentRun = '';
const streamLog: StreamLog = (message, fields) => writeLog(currentRun, { machine: message, ...fields });

/**
 * The reply voice serves every piece from memory once it has made it. On this box Kokoro makes sound about 2.7 times slower than
 * real time (the stream's `spoke` log: 7.4 s for 2.7 s of audio), so without this only a reply's FIRST piece played and the page
 * then waited in silence: a person 5.5 s in met no reply, and their "Stop." was an ordinary turn. Every piece of every reply is made
 * once before the runs ({@link prewarm}), so the page hears the reply as one continuous run, as a phone does from a faster machine.
 * What this leaves out: synthesis speed itself, and a late piece's gap, are not what this rig measures. Returns the misses so far.
 */
function cacheSpeech(engines: Engines): () => number {
  const made = new Map<string, ReturnType<Engines['reply']['speak']>>();
  const speak = engines.reply.speak.bind(engines.reply);
  let misses = 0;
  (engines.reply as { speak: typeof speak }).speak = (text: string) => {
    let hit = made.get(text);
    if (hit === undefined) {
      misses += 1;
      hit = speak(text);
      made.set(text, hit);
      // A failed make is not kept: the next ask tries again.
      hit.catch(() => made.delete(text));
    }
    return hit;
  };
  return () => misses;
}

/** Makes every piece the stream will ask for (it splits a line as `splitForSpeech` does); returns the replies' lengths (ms). */
async function prewarm(engines: Engines, replies: readonly (readonly string[])[]): Promise<Map<string, number>> {
  const lengths = new Map<string, number>();
  for (const reply of replies) {
    let seconds = 0;
    for (const line of reply)
      for (const piece of splitForSpeech(line)) seconds += (await engines.reply.speak(piece)).samples.length / RATE;
    lengths.set(reply.join('|'), seconds * 1000 + 4_000);
  }
  return lengths;
}

/** One run: a fresh Chrome profile, voice mode on, the reply spoken, and (when the cell has one) the person's clip at its moment. */
async function onePage(shared: Shared, cell: Cell, tag: string, withReply: boolean): Promise<RunRecord> {
  const stopLoad = cell.load === true ? await startLoad(shared.log) : undefined;
  try {
    return await loadedPage(shared, cell, tag, withReply);
  } finally {
    stopLoad?.();
  }
}

async function loadedPage(shared: Shared, cell: Cell, tag: string, withReply: boolean): Promise<RunRecord> {
  const { bridge, loop, tools } = shared;
  currentRun = tag;
  const stamps = bridge.begin(`aec-${tag}`);
  (globalThis as unknown as { __rigConfig: string }).__rigConfig = JSON.stringify({
    ws: `ws://127.0.0.1:${String(bridge.port)}/stream`,
    transcript: `http://127.0.0.1:${String(bridge.port)}/transcript`,
  });
  const clip = cell.words === undefined ? undefined : shared.clips.get(cell.words);
  const play = clip === undefined ? undefined : await loop.person(clip.samples);
  const recorder = loop.record();
  const browser = await chromium.launch({
    executablePath: tools.chrome,
    headless: false,
    env: loop.env,
    ignoreDefaultArgs: ['--mute-audio'],
    args: [
      '--no-sandbox',
      '--use-fake-ui-for-media-stream',
      '--autoplay-policy=no-user-gesture-required',
      '--window-size=600,900',
    ],
  });
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    if (shared.muteReply)
      await context.addInitScript(() => {
        const play = HTMLMediaElement.prototype.play;
        HTMLMediaElement.prototype.play = function mutedPlay(this: HTMLMediaElement) {
          this.muted = true;
          return play.call(this);
        };
      });
    // Counts only: how often the page made a new microphone reader and switched its track off, and the system's own mutes.
    await context.addInitScript(() => {
      const mic = { readers: 0, offs: 0, systemMutes: 0 };
      (globalThis as unknown as { __mic: typeof mic }).__mic = mic;
      const make = BaseAudioContext.prototype.createScriptProcessor;
      BaseAudioContext.prototype.createScriptProcessor = function counted(...args) {
        mic.readers += 1;
        return make.apply(this, args);
      };
      const enabled = Object.getOwnPropertyDescriptor(MediaStreamTrack.prototype, 'enabled');
      if (enabled?.set !== undefined)
        Object.defineProperty(MediaStreamTrack.prototype, 'enabled', {
          ...enabled,
          set(this: MediaStreamTrack, on: boolean) {
            if (!on) mic.offs += 1;
            enabled.set?.call(this, on);
          },
        });
      const ask = MediaDevices.prototype.getUserMedia;
      MediaDevices.prototype.getUserMedia = async function asked(...args) {
        const got = await ask.apply(this, args);
        for (const track of got.getTracks()) track.addEventListener('mute', () => { mic.systemMutes += 1; });
        return got;
      };
    });
    const tab = await context.newPage();
    tab.on('console', message => {
      if (message.text().startsWith('[voice-mode]')) writeLog(tag, { page: message.text() });
    });
    tab.on('console', message => {
      if (message.type() === 'error' || message.type() === 'warning') console.log(`AECCON|${message.type()}|${message.text().slice(0, 200)}`);
    });
    tab.on('pageerror', error => console.log(`AECCON|pageerror|${String(error).slice(0, 200)}`));
    await tab.goto(`http://127.0.0.1:${String(bridge.port)}/`);
    await tab.locator('[data-fake-composer]').waitFor({ state: 'visible' });
    await tab.locator('[data-voice-mode-start]').click();
    await tab
      .locator('[data-voice-mode-controls]')
      .waitFor({ state: 'visible', timeout: 40_000 })
      .catch(async (error: unknown) => {
        console.log(`AECDIAG|${(await tab.evaluate(() => document.body.innerText).catch(() => '?')).replaceAll('\n', ' / ').slice(0, 500)}`);
        throw error;
      });
    // The stream is open and the microphone is carrying: let the listening settle before anything is said.
    await Bun.sleep(1_500);
    const opened = epoch();
    let replyAt: number | undefined;
    if (withReply) {
      bridge.agentSays(
        replyOf(cell)
          .map(line => `<voice>${line}</voice>`)
          .join('\n'),
      );
      for (let tick = 0; tick < 90_000 / 30 && replyAt === undefined; tick += 1) {
        replyAt =
          ((await tab.evaluate(() => {
            const log = (
              globalThis as unknown as { __rig: { audio: { kind: string; at: number; heardAt?: number }[] } }
            ).__rig;
            const start = log.audio.find(entry => entry.kind === 'start');
            return start === undefined ? null : (start.heardAt ?? start.at);
          })) as number | null) ?? undefined;
        if (replyAt === undefined) await Bun.sleep(30);
      }
      if (replyAt === undefined) throw new Error('the reply never played');
    }
    let nominalAt: number | undefined;
    if (play !== undefined && clip !== undefined && cell.atS !== undefined) {
      // The person's first SOUND (not the clip's first sample) lands `atS` after the reply's first sound.
      const target = (replyAt ?? opened) + cell.atS * 1000;
      const press = async (): Promise<number> => {
        await tab.locator('[data-voice-mode-controls] button[aria-pressed]').first().click();
        return (await tab.evaluate(() => (globalThis as unknown as { __pressed: number }).__pressed)) as number;
      };
      let unmute: Promise<number> | undefined;
      if (cell.unmuteMs !== undefined) {
        await tab.evaluate(() => {
          document.addEventListener('click', event => { (globalThis as unknown as { __pressed: number }).__pressed = performance.timeOrigin + event.timeStamp; }, true);
        });
        await sleepUntil(target - 3_000 - cell.unmuteMs);
        await press();
        await sleepUntil(target - cell.unmuteMs - 25);
        unmute = press();
      }
      await sleepUntil(target - clip.onsetMs - 4);
      nominalAt = play().spawnedAt + clip.onsetMs;
      if (unmute !== undefined) {
        const pressedAt = await unmute;
        const state = await tab.locator('[data-voice-mode-controls] button[aria-pressed]').first().getAttribute('aria-pressed');
        console.log(`MUTECELL|${cell.id}|${tag}|the sound came ${Math.round(nominalAt - pressedAt)} ms after the press|muted now: ${state}`);
      }
    }
    const endAt =
      nominalAt === undefined
        ? (replyAt ?? opened) + replyMsOf(shared, cell)
        : Math.min((replyAt ?? opened) + replyMsOf(shared, cell), nominalAt + 7_500);
    await sleepUntil(endAt + 300);
    const page = (await tab.evaluate(() => {
      const rig = (globalThis as unknown as { __rig: { uplink: unknown; audio: unknown } }).__rig;
      const aec = (globalThis as unknown as { __aec: { output: unknown; cuts: unknown } }).__aec;
      return { uplink: rig.uplink, audio: rig.audio, output: aec.output, cuts: aec.cuts };
    })) as PageStamps;
    await tab
      .locator('[data-voice-mode-start]')
      .click({ timeout: 5_000 })
      .catch(() => undefined);
    if (cell.words !== undefined && nominalAt !== undefined) {
      const heard = await tab.evaluate(() => (globalThis as unknown as { __heard?: string[] }).__heard ?? []);
      const texts = [...new Set(heard.map(line => { const w = JSON.parse(line) as { text?: string; final?: boolean }; return `${w.text ?? '?'}${w.final === true ? ' (final)' : ''}`; }))];
      console.log(`MIC|${cell.id}|${tag}|${JSON.stringify(await tab.evaluate(() => (globalThis as unknown as { __mic?: unknown }).__mic ?? null))}`);
      console.log(`SENT|${cell.id}|${tag}|${JSON.stringify(stamps.sent.filter(x => x.at > (nominalAt as number)).map(x => x.message.slice(-300)))}`);
      const cut = (page.cuts as { at: number }[]).find(c => c.at > (nominalAt as number));
      console.log(`STOPTRY|${cell.id}|${tag}|cut: ${cut === undefined ? 'NO' : `${Math.round(cut.at - nominalAt)} ms`}|heard: ${texts.join(' > ').slice(0, 160) || '(nothing)'}|sent on: ${stamps.sent.filter(x => x.at > (nominalAt as number)).map(x => x.message).join(' / ').slice(0, 80)}|load ${(await Bun.file('/proc/loadavg').text()).split(' ')[0]}`);
    }
    const recording = await recorder.stop();
    const monitor = {
      startAt: recording.startedAt,
      windows: windowRms(recording.samples, recording.rate, MONITOR_WINDOW_MS),
    };
    const score = scoreRun({
      page,
      sent: stamps.sent,
      monitor,
      ...(nominalAt === undefined ? {} : { person: { nominalAt } }),
      endAt,
    });
    return {
      cell: cell.id,
      run: Number(tag.split('-').at(-1)),
      score,
      raw: {
        page,
        sent: stamps.sent.map(({ at, message }) => ({ at, message })),
        monitor: monitor.windows.map(rms => Math.round(rms * 10_000) / 10_000),
        monitorStartAt: monitor.startAt,
      },
      nominalAt,
    };
  } finally {
    await recorder.stop().catch(() => undefined);
    await browser.close();
  }
}

/** Runs the matrix `options.runs` times over, one round at a time (so a drifting box hits every cell alike). */
export async function runRig(options: RigOptions): Promise<RigResult> {
  const { log } = options;
  const work = await mkdtemp(join(tmpdir(), 'ferretry-aec-rig-'));
  await mkdir(options.out, { recursive: true });
  log('engines: install + load');
  const engines = await startEngines();
  const misses = cacheSpeech(engines);
  let loop: Loop | undefined;
  let bridge: ReturnType<typeof startBridge> | undefined;
  try {
    const scene = await buildScene(work, import.meta.dir);
    bridge = startBridge(engines, scene, undefined, streamLog, options.streamParts);
    loop = await startLoop(options.tools);
    const asked = CELLS.filter(cell => options.cells === undefined || options.cells.includes(cell.id));
    // The reply's length (made piece by piece, as the stream will ask for it, and kept), and each person's clip, at their level.
    const replyMs = await prewarm(engines, [...new Set(asked.map(replyOf))]);
    const clips = new Map<string, { samples: Float32Array; onsetMs: number }>();
    // The first three of a fixed list whose "Stop." the speech engine reads right in the quiet, picked before any try.
    const slots: Float32Array[] = [];
    for (const id of [11, 16, 21, 26, 5, 14]) {
      if (slots.length === 3) break;
      const said = await engines.speakAs('Stop.', id);
      const quiet = new Float32Array(said.length + 16_000);
      quiet.set(Float32Array.from(said, sample => sample * PERSON_GAIN), 8_000);
      const read = (await engines.speech.transcribe(quiet)).text.trim();
      const right = /^stop[.!]?$/i.test(read);
      const sum = new Bun.CryptoHasher('sha256').update(new Uint8Array(said.buffer)).digest('hex').slice(0, 10);
      console.log(`VOICE|${String(id)}|${String(Math.round(said.length / 16))} ms|read in the quiet: ${read}|${right ? `taken as ${String(slots.length + 1)}` : 'left out'}|${sum}`);
      if (right) slots.push(said);
    }
    for (const cell of [...asked, CONTROL]) {
      if (cell.words === undefined || clips.has(cell.words)) continue;
      const slot = /#(\d)$/.exec(cell.words)?.[1];
      if (slot !== undefined && slots[Number(slot) - 1] === undefined) continue;
      const heard = slot !== undefined ? (slots[Number(slot) - 1] as Float32Array) : cell.words === '#music' ? musicClip() : (await engines.reply.speak(cell.words)).samples;
      const samples = Float32Array.from(heard, sample => sample * PERSON_GAIN);
      clips.set(cell.words, { samples, onsetMs: onsetMs(samples) });
    }
    const warmed = misses();
    const shared: Shared = {
      engines,
      bridge,
      loop,
      tools: options.tools,
      clips,
      replyMs,
      muteReply: options.muteReply === true,
      log,
    };
    const wanted = CELLS.filter(cell => options.cells === undefined || options.cells.includes(cell.id));
    const records: RunRecord[] = [];
    const failures: string[] = [];
    const save = async (): Promise<void> => {
      await writeFile(join(options.out, 'raw.json'), JSON.stringify(records));
    };
    let loopMs: number | undefined;
    log('control: a person alone, to time the loop');
    try {
      const control = await onePage(shared, CONTROL, 'control-0', false);
      loopMs = control.score.heardMs;
      log(
        `control: first loud unit ${loopMs === undefined ? 'never' : `${String(Math.round(loopMs))} ms`} after the nominal first sound`,
      );
    } catch (failure) {
      failures.push(`control: ${failure instanceof Error ? failure.message : String(failure)}`);
    }
    for (let run = 1; run <= options.runs; run += 1) {
      for (const cell of wanted) {
        log(`run ${String(run)}/${String(options.runs)}: ${cell.id}`);
        try {
          const record = await onePage(shared, cell, `${cell.id}-${String(run)}`, true);
          records.push(record);
          const s = record.score;
          log(
            `  pauses ${String(s.falsePauses)}, cuts ${String(s.falseStops)}, echo turns ${String(s.falseSends)}, echo ${s.echoDb?.toFixed(1) ?? '?'} dBFS, pieces made late ${String(misses() - warmed)}` +
              (cell.words === undefined
                ? ''
                : `, pause ${s.pauseMs === undefined ? 'MISSED' : `${String(Math.round(s.pauseMs))} ms`}, cut ${s.stopMs === undefined ? 'none' : `${String(Math.round(s.stopMs))} ms`}`),
          );
          await save();
        } catch (failure) {
          failures.push(
            `${cell.id} run ${String(run)}: ${failure instanceof Error ? failure.message : String(failure)}`,
          );
          log(`  FAILED: ${failures.at(-1) as string}`);
        }
      }
    }
    const summaries = wanted.map(cell =>
      summarizeCell(
        cell.id,
        records.filter(record => record.cell === cell.id).map(record => record.score),
      ),
    );
    const table = renderTable(summaries);
    await writeFile(
      join(options.out, 'results.json'),
      JSON.stringify({ runs: options.runs, personGain: PERSON_GAIN, loopMs, cells: summaries, failures }, null, 2),
    );
    await writeFile(join(options.out, 'results.md'), `${table}\n`);
    return { cells: summaries, table, records, loopMs, failures };
  } finally {
    bridge?.stop();
    await loop?.stop();
    await engines.stop();
    await rm(work, { recursive: true, force: true });
  }
}
