/**
 * THE VOICE HOST: the ONE child process of the daemon that holds every voice engine (docs/voice/host.md). The daemon starts
 * it as `fyd --plugin-child voice-host` and speaks to it in frames (`lib/native/frames.ts`): requests arrive on stdin and
 * answers leave on fd 3 ({@link FRAME_FD}), a descriptor of their own. STDOUT AND STDERR ARE NOT PROTOCOL: a native library
 * prints on both whenever it likes (a partial line, binary junk), which on a shared stdout would be read as a broken frame.
 *
 * TWO LANES.
 * - REAL-TIME: this thread only relays. Each engine program (`speech.worker`, `reply.worker`, `google.worker`) runs on a
 *   worker thread of its own, opened and closed by the daemon on a channel number (`host.open` / `host.close`), so the
 *   speech engine, voice detection and the reply voice run side by side and one never waits for another's call.
 * - BULK: `bulk.worker` hashes model files and writes downloads, 64 KiB at a time, on a thread of its own. It shares no
 *   queue with the real-time workers, so a 700 MB hash is never a late decode.
 *
 * A fault inside sherpa-onnx or onnxruntime ends THIS process (all the engines in it): the daemon sees the exit, says so in a
 * plain sentence, and starts a new host at the next use. This thread does no native work, so it can always notice that its
 * stdin closed (the daemon ended, however it ended) and leave, taking every worker with it: a host cannot outlive the daemon.
 *
 * The same file is a declared worker program of the voice plugin (so a compiled `fyd` embeds it, and `fyd --check` proves it
 * is there): started as a worker thread it answers the check's probe and does nothing else.
 */
import { END_ORDER } from '@ferretry/std';
import { writeFileSync, writeSync } from 'node:fs';
import { setPriority } from 'node:os';
import { isMainThread } from 'node:worker_threads';
import { encodeFrame, FrameError, FrameReader } from '../lib/native/frames.ts';
import { HOST_PROGRAMS, type HostProgram } from '../lib/host/protocol.ts';

/** The descriptor the host's answers leave on: the daemon opens it as the child's extra pipe 0 (`extraPipes: 1`). */
const FRAME_FD = 3;

/**
 * What a Mac's host still asks for at its start: a little behind the daemon and the ferrets' work, nice only. On macOS a priority belongs to the
 * PROCESS, so the host cannot lower one lane alone; its own cure waits for a real Mac run (docs/voice/host.md). On LINUX the host lowers nothing:
 * a priority belongs to a thread there, the real-time lane (speaking, hearing, voice detection, Opus) stays at the level it was started with, and
 * only the bulk thread lowers itself when the host tells it to (`bulk.behind`, below).
 */
const MAC_HOST_NICE = 10;

/** The channel number the bulk lane answers under when it ends on its own. */
const BULK_CHANNEL = 0;

/**
 * How far the bulk lane stands behind the level the host was STARTED with, on Linux (`docs/voice/host.md`): a 700 MB hash or a download must not
 * run level with speech. THE HOST DECIDES, because it is its own process and may ask for the platform (`bulk.worker.ts` may not): it tells the lane
 * once, as the first message, and a Mac never sends it. The lane lowers only itself, and a normal process can never raise itself again.
 */
const BULK_BEHIND = 10;

/** One frame, whole, on the frame descriptor: a pipe that is full only means the daemon has not read yet, so wait and go on. */
function sendFrame(frame: Uint8Array): void {
  let written = 0;
  while (written < frame.byteLength) {
    try {
      written += writeSync(FRAME_FD, frame, written);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EAGAIN') throw error;
      Bun.sleepSync(1);
    }
  }
}

declare const self: {
  onmessage: ((event: { readonly data: unknown }) => void) | null;
  postMessage(message: unknown): void;
};

if (!isMainThread) {
  self.onmessage = () => self.postMessage({ probe: true, ok: true });
} else {
  void host();
}

const isProgram = (value: unknown): value is HostProgram => HOST_PROGRAMS.includes(value as HostProgram);

async function host(): Promise<void> {
  // This child is sealed. The two names by which the kernel reached the user's systemd to start it in its slice end here.
  delete process.env.XDG_RUNTIME_DIR;
  delete process.env.DBUS_SESSION_BUS_ADDRESS;
  try {
    if (process.platform !== 'linux') setPriority(MAC_HOST_NICE);
  } catch {
    // A system that will not say is one that runs the host at its own priority: nothing to do about it.
  }
  try {
    // Out of memory, the computer ends speech first: it comes back at its next use (docs/ferret-limits.md, "Who is ended first").
    if (process.platform === 'linux') writeFileSync('/proc/self/oom_score_adj', String(END_ORDER.voice));
  } catch {
    // A sandbox that will not take it: the daemon already gave this child a number of its own.
  }
  const extension = import.meta.url.endsWith('.ts') ? 'ts' : 'js';
  const workers = new Map<number, Worker>();
  let bulk: Worker | undefined;

  const send = (message: unknown): void => {
    try {
      sendFrame(encodeFrame(message));
    } catch (error) {
      // The daemon's end is gone (EPIPE), or this answer is over the frame bound: either way nobody can use this host.
      process.stderr.write(
        `voice-host: could not send an answer (${error instanceof Error ? error.message : 'unknown'})\n`,
      );
      process.exit(66);
    }
  };
  /** A worker that ended on its own (an uncaught error in its program): its channel is told, the host and the others go on. */
  const ended = (channel: number, sentence: string): void => send({ kind: 'host.ended', ch: channel, sentence });
  const start = (program: string, channel: number): Worker => {
    const worker = new Worker(new URL(`./${program}.worker.${extension}`, import.meta.url));
    worker.onmessage = (event: MessageEvent) => send(event.data);
    worker.onerror = event => {
      event.preventDefault();
      if (channel === BULK_CHANNEL) bulk = undefined;
      else workers.delete(channel);
      ended(channel, 'its worker stopped');
    };
    return worker;
  };

  const reader = new FrameReader();
  const handle = (message: unknown, buffers: readonly ArrayBuffer[]): void => {
    const request = message as { id?: unknown; kind?: unknown; ch?: unknown; program?: unknown };
    if (typeof request.id !== 'number' || typeof request.kind !== 'string') return;
    const answer = (extra: Record<string, unknown>): void =>
      send({ id: request.id, ok: true, kind: request.kind, ...extra });
    const refuse = (sentence: string): void => send({ id: request.id, ok: false, sentence });
    if (request.kind === 'host.open') {
      if (typeof request.ch !== 'number' || request.ch <= BULK_CHANNEL || !isProgram(request.program)) {
        refuse('The voice host was asked for a program it does not have.');
        return;
      }
      if (workers.has(request.ch)) {
        refuse('The voice host was asked to open a channel twice.');
        return;
      }
      workers.set(request.ch, start(request.program, request.ch));
      answer({});
      return;
    }
    if (request.kind === 'host.close') {
      const worker = typeof request.ch === 'number' ? workers.get(request.ch) : undefined;
      if (typeof request.ch === 'number') workers.delete(request.ch);
      worker?.terminate();
      answer({});
      return;
    }
    if (request.kind.startsWith('bulk.')) {
      if (bulk === undefined) {
        bulk = start('bulk', BULK_CHANNEL);
        // Before the first real request: a worker's messages keep their order.
        if (process.platform === 'linux') bulk.postMessage({ kind: 'bulk.behind', by: BULK_BEHIND });
      }
      bulk.postMessage(message, [...buffers]);
      return;
    }
    const worker = typeof request.ch === 'number' ? workers.get(request.ch) : undefined;
    if (worker === undefined) {
      refuse('The voice host has no such engine open.');
      return;
    }
    // The channel is the daemon's own bookkeeping: the engine's worker is handed the request as its own program wrote it.
    const { ch: _channel, ...forwarded } = message as Record<string, unknown>;
    worker.postMessage(forwarded, [...buffers]);
  };

  try {
    for await (const chunk of Bun.stdin.stream()) {
      for (const { message, buffers } of reader.push(chunk)) handle(message, buffers);
    }
  } catch (error) {
    if (!(error instanceof FrameError)) throw error;
    process.exit(65);
  }
  // The daemon closed its end: it is gone, or it let this host go.
  process.exit(0);
}

// RIG (throwaway): what this thread's own JavaScript holds, every 15 s.
setInterval(() => {
  try {
    const m = process.memoryUsage();
    (require('node:fs') as typeof import('node:fs')).appendFileSync('/tmp/ranee-js.' + process.pid, JSON.stringify({ who: 'voice-host', at: Date.now(), total: m.heapTotal, used: m.heapUsed, external: m.external, buffers: m.arrayBuffers }) + '\n');
  } catch {}
}, 15_000).unref();
