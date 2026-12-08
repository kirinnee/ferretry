/**
 * Rows voice-6, voice-7 and voice-8: what the machine's main thread and memory cost while it carries streams, and the
 * existing dictation bench.
 *
 * voice-6 uses NO browser: two real `VoiceStream`s (the machine's maximum, D) are fed the clip in real time as units, the way
 * a phone sends it, and the loop meter reads this process's event loop through three windows: the streams alone, the streams
 * while the engine's OWN verify path (`unverified`, the one every load runs) hashes the encoder (its size is read from the engine catalog), and the streams while
 * a 20 MB tool result is appended to a transcript and a STAND-IN tail reader (the last 512 KiB window read and parsed line by line,
 * as the claude-code turn watch does every couple of seconds; the product reader is another package's, so it is not imported: G) reads it. THIS PROCESS STANDS IN FOR `fyd`: it also runs the bridge and the
 * recorder, so what it reads is an upper bound on what the stream code alone costs.
 */
import { appendFile, open, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { SocketDownstream } from '@ferretry/kernel/contract';
import { UNIT_SAMPLES, encodeUplinkUnit } from '../../../contract/index.ts';
import { ENGINE_FILES } from '../../../daemon/lib/engine/catalog.ts';
import { unverified } from '../../../daemon/lib/native/verify.ts';
import { VoiceStream } from '../../../daemon/lib/stream/session.ts';
import { DiskFiles, liveHosts } from '../disk-files.ts';
import { startLoopMeter, type LoopReading } from './loop-meter.ts';
import { newNonce, realClock, snapshotOf, type Engines } from './world.ts';

export interface LoadRows {
  readonly windows: Readonly<Record<string, LoopReading | { why: string }>>;
  /** How long each heavy job itself took (it must not stall the loop, so a long one is fine if the loop stayed free). */
  readonly jobMs: Readonly<Record<string, number>>;
  /** Streams that missed their 200 ms downlink tick by more than 1 s inside a window, per window (a stalled stream shows here). */
  readonly stalls: Readonly<Record<string, number>>;
  /** Downlink frames each stream got in a window against the ~5/s it should: a stream that ended or starved makes a window look perfect. */
  readonly frames: Readonly<Record<string, string>>;
}

/** The encoder's size in MB, from the catalog (the one fact), for the window's name. */
const encoderFile = ENGINE_FILES.find(file => file.role === 'encoder');
export const ENCODER_LABEL = `${encoderFile === undefined ? '?' : (encoderFile.bytes / 1_000_000).toFixed(0)} MB encoder`;

const sleep = (ms: number) => Bun.sleep(ms);

/** A phone: sends the clip (looped with 2 s gaps) as real-time units to its stream, and echoes the nonce. */
function phone(stream: VoiceStream, pcm: Int16Array, downstream: { echo: () => string | undefined }) {
  let at = 0;
  const gap = 32_000;
  const cycle = pcm.length + gap;
  const timer = setInterval(() => {
    const unit = new Int16Array(UNIT_SAMPLES);
    const start = at % cycle;
    if (start < pcm.length) unit.set(pcm.subarray(start, Math.min(pcm.length, start + UNIT_SAMPLES)));
    at += UNIT_SAMPLES;
    stream.fromClient(encodeUplinkUnit({ pcm: unit, control: 'none', echo: downstream.echo() }));
  }, 40);
  return () => clearInterval(timer);
}

export async function loadRows(options: {
  readonly engines: Engines;
  readonly clip: Int16Array;
  readonly work: string;
  /** Seconds each window lasts at least. */
  readonly windowS: number;
}): Promise<LoadRows> {
  const { engines, clip, work } = options;
  const windows: Record<string, LoopReading | { why: string }> = {};
  const jobMs: Record<string, number> = {};
  const stalls: Record<string, number> = {};
  const frames: Record<string, string> = {};
  const framesIn = [0, 0];
  const stops: (() => void)[] = [];
  const streams: VoiceStream[] = [];
  let lastFrame = performance.now();
  let worstGap = 0;
  const claimed = new Set<string>();
  try {
    for (const index of [0, 1]) {
      let echo: string | undefined;
      const downstream: SocketDownstream = {
        send: frame => {
          const at = performance.now();
          framesIn[index] = (framesIn[index] ?? 0) + 1;
          if (index === 0) {
            worstGap = Math.max(worstGap, at - lastFrame);
            lastFrame = at;
          }
          echo = snapshotOf(frame as Uint8Array).snapshot.nonce;
          return (frame as Uint8Array).byteLength;
        },
        close: () => undefined,
        bufferedBytes: () => 0,
      };
      const stream = new VoiceStream({
        engine: engines.speech,
        reply: engines.reply,
        clock: realClock as never,
        downstream,
        streamId: `load-${String(index)}`,
        nonce: newNonce,
        send: async () => ({ ok: true }),
        mayChat: () => true,
        resolveFerret: async reference => reference,
        recordSent: () => undefined,
        claimFerret: () => () => undefined,
        entry: {
          enter: ferret => !claimed.has(ferret) && !!claimed.add(ferret),
          leave: ferret => void claimed.delete(ferret),
        },
        onEnd: () => undefined,
        log: { info: () => undefined },
      });
      streams.push(stream);
      await stream.open();
      stream.fromClient(
        JSON.stringify({
          t: 'start',
          v: 1,
          purpose: 'chat',
          ferretId: `load-ferret-${String(index)}`,
          session: `vm-load-${String(index)}-session`,
          reply: 'machine',
        }),
      );
      stops.push(phone(stream, clip, { echo: () => echo }));
    }
    const measure = async (name: string, job: (() => Promise<void>) | undefined): Promise<void> => {
      worstGap = 0;
      framesIn.fill(0);
      const meter = startLoopMeter();
      const began = performance.now();
      try {
        if (job === undefined) await sleep(options.windowS * 1000);
        else {
          const done = job().then(() => {
            jobMs[name] = performance.now() - began;
          });
          // The window is the job, but never shorter than the idle window.
          await Promise.all([done, sleep(options.windowS * 1000)]);
        }
        // A throwing job costs its own window only (the reason is kept), never the windows that finished.
        windows[name] = meter.stop();
      } catch (failure) {
        meter.stop();
        windows[name] = { why: failure instanceof Error ? failure.message : String(failure) };
      }
      stalls[name] = Math.round(worstGap);
      const seconds = (performance.now() - began) / 1000;
      const expected = Math.floor(seconds * 5);
      const short = framesIn.findIndex(count => count < expected * 0.8);
      frames[name] =
        short === -1
          ? `ok (${framesIn.join(' and ')} of ~${String(expected)})`
          : `stream ${String(short)} got ${String(framesIn[short])} of ~${String(expected)}: ended or starved`;
    };
    await sleep(3_000);
    await measure('2 streams, idle', undefined);

    const encoder = ENGINE_FILES.find(file => file.role === 'encoder');
    const dir = process.env.FY_VOICE_ENGINE_DIR ?? '/tmp/claude-1000/vc-native-bench/real/speech';
    if (encoder === undefined)
      windows[`2 streams + ${ENCODER_LABEL} verify`] = { why: 'no encoder in the engine catalog' };
    else
      await measure(`2 streams + ${ENCODER_LABEL} verify`, async () => {
        // A fresh files object: its proof memo is empty, so the verify path reads and hashes the whole file, as at boot.
        const bad = await unverified(new DiskFiles(dir), [encoder]);
        if (bad.length > 0) throw new Error('the encoder on disk is not the pinned one');
      });

    const transcript = join(work, 'transcript.jsonl');
    const line = (text: string): string =>
      `${JSON.stringify({ type: 'user', uuid: crypto.randomUUID(), timestamp: new Date().toISOString(), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tool-1', content: text }] } })}\n`;
    await writeFile(transcript, line('x'.repeat(2_000)).repeat(20));
    // Built BEFORE the window: in production the harness CLI writes the transcript and `fyd` only reads it.
    const big = line('y'.repeat(20 * 1024 * 1024));
    await measure('2 streams + 20 MB tool result appended', async () => {
      await appendFile(transcript, big);
      // What the turn watch does after a growth bigger than its window: read the last 512 KiB and parse it, a few times.
      const window = 512 * 1024;
      for (let look = 0; look < 6; look += 1) {
        const size = (await stat(transcript)).size;
        const handle = await open(transcript, 'r');
        const bytes = new Uint8Array(Math.min(window, size));
        await handle.read(bytes, 0, bytes.length, size - bytes.length);
        await handle.close();
        // The window starts mid-record when the file is bigger than it: that first line is cut and dropped, the rest parsed.
        const text = new TextDecoder().decode(bytes);
        const lines = text.split('\n').slice(size > window ? 1 : 0);
        for (const line of lines) if (line.trim() !== '') JSON.parse(line);
        await sleep(500);
      }
    });
  } catch (failure) {
    // A setup that throws keeps every window that already finished, and says what stopped the rest.
    windows['(rig error)'] = { why: failure instanceof Error ? failure.message : String(failure) };
  } finally {
    for (const stop of stops) stop();
    for (const stream of streams) stream.close();
  }
  return { windows, jobMs, stalls, frames };
}

/** Resident memory of a pid in MB, from /proc (Linux); `undefined` where there is none. */
async function rssMb(pid: number): Promise<number | undefined> {
  try {
    const status = await readFile(`/proc/${String(pid)}/status`, 'utf8');
    const kb = /VmRSS:\s+(\d+) kB/u.exec(status)?.[1];
    return kb === undefined ? undefined : Number(kb) / 1024;
  } catch {
    return undefined;
  }
}

export interface MemoryRow {
  readonly rigMb: number;
  readonly hosts: readonly { readonly pid: number; readonly mb: number | undefined; readonly cmd: string }[];
}

/** voice-7: this process (standing in for `fyd`) against each speech/reply child host still running. */
export async function memoryNow(): Promise<MemoryRow> {
  const hosts = await Promise.all(
    liveHosts().map(async pid => ({
      pid,
      mb: await rssMb(pid),
      cmd: await readFile(`/proc/${String(pid)}/cmdline`, 'utf8').then(
        text => text.split('\0').slice(0, 4).join(' ').slice(-120),
        () => '?',
      ),
    })),
  );
  return { rigMb: process.memoryUsage().rss / 1024 / 1024, hosts };
}

/**
 * voice-8: the existing dictation speed bench, run headless as a subprocess when it can run (a built app and its models);
 * otherwise skipped, with the reason. It is never built or downloaded here.
 */
export async function dictationBench(
  appDist: string | undefined,
): Promise<{ readonly ran: boolean; readonly detail: string }> {
  const dist = appDist ?? process.env.FY_APP_DIST;
  if (dist === undefined)
    return {
      ran: false,
      detail:
        'skipped: needs a built app (set FY_APP_DIST, built by `bunx vite build` in packages/app) and its on-device models in the bench profile; the rig builds and downloads neither',
    };
  const script = join(import.meta.dir, '../dev/harness/stt-speed-bench.ts');
  const run = Bun.spawn([process.execPath, script, '--engines', 'parakeet-tdt-110m', '--warm', '3'], {
    env: { ...process.env, FY_APP_DIST: dist },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const timer = setTimeout(() => run.kill(), 600_000);
  const [out, err, code] = await Promise.all([
    new Response(run.stdout).text(),
    new Response(run.stderr).text(),
    run.exited,
  ]);
  clearTimeout(timer);
  return code === 0
    ? { ran: true, detail: out.trim().slice(-2_000) }
    : { ran: false, detail: `the bench exited ${String(code)}: ${(err || out).trim().slice(-400)}` };
}
