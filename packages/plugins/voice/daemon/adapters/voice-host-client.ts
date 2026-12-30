import type { ChildHandle, Clock, SpawnPort } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import { fileURLToPath } from 'node:url';
import type { LetGo, RequestThread } from '../lib/engine/ports.ts';
import {
  type BulkFile,
  type BulkIdentity,
  BULK_CHUNK_BYTES,
  type HostCall,
  type HostProgram,
  PUT_WINDOW_CHUNKS,
} from '../lib/host/protocol.ts';
import { encodeFrameParts, FrameError, FrameReader } from '../lib/native/frames.ts';
import { ChildStopped, MadeRoom } from '../lib/native/stopped.ts';
import { hostDiagnostics, type DiagnosticLog } from './host-diagnostics.ts';
import { exitGrace, readHostPipe } from './host-pipe.ts';

/** The speech worker's program: a module of this package, embedded by name in a compiled `fyd` (manifest `workers`). */
export const SPEECH_WORKER_URL = new URL('../worker/speech.worker.ts', import.meta.url);
/** Google's speech program: held by the voice host, never run in the daemon; declared so a compiled `fyd` embeds it. */
export const GOOGLE_WORKER_URL = new URL('../worker/google.worker.ts', import.meta.url);
/** The reply voice's own program, so listening never waits for speaking. */
export const REPLY_WORKER_URL = new URL('../worker/reply.worker.ts', import.meta.url);
/** The bulk lane's program (hashing and writing model files). */
/** The sound codec's program (Opus, one thread per stream): held by the voice host. */
export const OPUS_WORKER_URL = new URL('../worker/opus.worker.ts', import.meta.url);
/** The speaker worker's program (voiceprints, on a thread of its own beside the speech worker): held by the voice host. */
export const SPEAKER_WORKER_URL = new URL('../worker/speaker.worker.ts', import.meta.url);
export const BULK_WORKER_URL = new URL('../worker/bulk.worker.ts', import.meta.url);
/** The voice host's program: the same module a compiled `fyd` embeds beside its entry as `voice-host.js`. */
export const VOICE_HOST_URL = new URL('../worker/voice-host.ts', import.meta.url);

/** The program a host child runs: the daemon's own executable, told to be the voice host. */
export interface HostCommand {
  readonly program: string;
  readonly args: readonly string[];
}

/**
 * What to run for THE voice host. From source the daemon's own runtime (`bun`) runs the module; compiled, the executable is `fyd`
 * itself and its `--plugin-child` mode runs the embedded program (`packages/core/kernel/host/plugin-child.ts`). Either way the
 * program is `process.execPath`, which the manifest's `$daemon` spawn permission allows only as `--plugin-child <program>`: the
 * compiled form passes the host's spawn guard, and the source form (a `bun` run of the module by path) does not, so a daemon run
 * from source is refused a host.
 */
export function voiceHostCommand(moduleUrl: string = import.meta.url): HostCommand {
  return moduleUrl.endsWith('.ts')
    ? { program: process.execPath, args: [fileURLToPath(VOICE_HOST_URL)] }
    : { program: process.execPath, args: ['--plugin-child', 'voice-host'] };
}

/**
 * A DEADLINE ON EVERY CALL. A call that has not answered by then is a stuck one: the turn fails with a sentence and the miss
 * is counted. They are generous next to what was measured (a Kokoro load 1.4-2 s, a 5 s decode 0.3 s, a line spoken in 0.5 s)
 * because the box may be loaded; they exist to bound a hang, not to race one. The bulk lane's are longer on purpose (a 700 MB
 * file on a slow disk) and its misses are not real-time misses.
 */
const DEADLINES_MS: Readonly<Record<string, number>> = {
  load: 180_000,
  probe: 30_000,
  transcribe: 120_000,
  // Google's stream: a push is a few hundred milliseconds of audio and a finish flushes one window, so a call that has not answered
  // in this long is stuck; the channel is ended and the turn lost, and the next turn starts a new one.
  push: 20_000,
  finish: 30_000,
  reset: 30_000,
  detect: 120_000,
  // A voiceprint of up to 30 s takes well under a second (15 ms per second of audio, measured); this only bounds a hang.
  embed: 20_000,
  speak: 60_000,
  'host.open': 15_000,
  'host.close': 15_000,
  // Real-time: one packet to a few frames; a call that has not answered in this long is stuck.
  'opus.open': 15_000,
  'opus.decode': 5_000,
  'opus.encode': 5_000,
  'bulk.hash': 900_000,
  'bulk.put.begin': 30_000,
  'bulk.put.chunk': 60_000,
  'bulk.put.end': 120_000,
  'bulk.put.abort': 30_000,
};
const DEFAULT_DEADLINE_MS = 60_000;

/** How long a call of this kind may take before it is given up on. */
const deadlineOf = (kind: string): number => DEADLINES_MS[kind] ?? DEFAULT_DEADLINE_MS;

/** How many real-time calls in a row may miss their deadline before the whole host is restarted. */
export const MAX_REAL_TIME_MISSES = 3;

/** How long a host that was asked to end has before it is killed. */
const END_GRACE_MS = 2_000;

/** How long a new host waits for the one before it to be really gone (it is killed after {@link END_GRACE_MS}); then what waits is told. */
const GONE_WAIT_MS = 10_000;
/** And this long for its place to be made ready: a few calls of systemd, slow on a computer that is full. */
const PLACE_WAIT_MS = 20_000;

/** What the log says of a worker that ended by itself: these words and no others, whatever the host sent (its own go to the engine). */
const WORKER_STOPPED = 'its worker stopped';

/** A host with no engine open and no bulk work this long ends (its memory is the system's again). Not waited for when its last engine left for want of use. */
const HOST_IDLE_MS = 30_000;

/** The channel the bulk lane's calls are counted under (never a real-time miss). */
const BULK = 0;

interface Waiting {
  readonly channel: number;
  readonly resolve: (reply: never) => void;
  readonly reject: (error: Error) => void;
  readonly cancel: () => void;
  /** Its time begins: called once the process it is for was really started. */
  readonly arm: () => void;
}

const SIGNALS: Readonly<Record<number, string>> = {
  4: 'SIGILL',
  6: 'SIGABRT',
  7: 'SIGBUS',
  11: 'SIGSEGV',
};

const OUT_OF_MEMORY = 'it was ended by the system, probably for lack of memory';

/** What a host's exit says, in plain words (no signal names a person must decode alone). */
function endedWith(code: number | null): string {
  if (code === null) return 'it was ended by the system';
  // SIGKILL (137) is not a crash of the host's own: nothing in it faulted. The system ended it, and out of memory is the usual reason.
  if (code === 137) return OUT_OF_MEMORY;
  const signal = SIGNALS[code > 128 ? code - 128 : code];
  if (code > 128 && signal !== undefined) return `it crashed (${signal})`;
  return `it exited (code ${code})`;
}

export interface VoiceHostParts {
  readonly spawn: Pick<SpawnPort, 'start'>;
  readonly clock: Pick<Clock, 'after' | 'nowMs'>;
  readonly command: HostCommand;
  /**
   * Where one line goes for each engine that is let go and for each host that ends, and what the host prints on stdout and stderr, bounded,
   * as diagnostics. Without one nothing is said, and what is printed is read and dropped.
   */
  readonly log?: DiagnosticLog;
  /**
   * The slice this start goes in, made ready just now; `undefined` starts it as any child. A rejection is the one sentence why it must not
   * start. Asked before EACH start: the limits may have changed since the last.
   */
  readonly place?: () => Promise<string | undefined>;
  /** The system ended the host, and memory is the usual reason: counted by `room-keeper.ts`. Told before any engine is. */
  readonly ranOut?: () => void;
  /** Asked before a download starts or uses the host, and before a hash starts it; a rejection is the one sentence why not (`room-keeper.ts`). */
  readonly mayDownload?: () => Promise<void>;
  /** How long an unused host lives (a test shortens it). */
  readonly idleMs?: number;
}

/** What the daemon asks of the bulk lane. */
export interface BulkPort {
  /** Asked before a file is fetched: rejects in one sentence while the host must not be started for it. */
  may(): Promise<void>;
  /** Whether the file is exactly its pin, and (when it is) which file was hashed: a link at the name is refused, never followed. */
  hash(file: BulkFile): Promise<{ readonly matches: boolean; readonly identity?: BulkIdentity }>;
  /**
   * Writes `chunks` as the file (verified against its pin, atomically); says which file now holds the name. Rejects when it is not the pin.
   * A chunk is written to the host as the caller yielded it, not copied, and from then on it is the lane's: its memory is given back as soon
   * as the host has all of it ({@link letGo}), so do not use it after yielding it (a download body's chunks are fresh each time). At most
   * PUT_WINDOW_CHUNKS of 64 KiB are on the way unanswered, so the memory held is bounded.
   */
  put(file: BulkFile, chunks: AsyncIterable<Uint8Array>): Promise<BulkIdentity>;
}

/** One host process: its pipes, its frames and the calls waiting on it. A new one is made for each start. */
class HostProcess {
  readonly waiting = new Map<number, Waiting>();
  private next = 1;
  over = false;
  private wanted = false;
  /** Ended so that the ferrets keep their memory. */
  private forRoom = false;
  private cancelKill: (() => void) | undefined;
  /** Undefined while the host before this one is still ending: this one is not started yet, and what it is asked waits in {@link unsent}. */
  private child: ChildHandle | undefined;
  /** When the process was really started; `undefined` for one that never was. */
  startedMs: number | undefined;
  private readonly unsent: Uint8Array[] = [];
  /** Whether the process (and every one before it) has exited, and the moment it has: only then may the next one start. */
  isGone = false;
  readonly gone: Promise<void>;
  private setGone: () => void = () => undefined;

  constructor(
    private readonly parts: VoiceHostParts,
    private readonly events: {
      /** A real-time call of `channel` did not answer in time. Answers whether the host was ended because of it. */
      readonly missed: (channel: number, deadlineMs: number) => void;
      /** The host said a channel's worker ended on its own. */
      readonly channelEnded: (channel: number, sentence: string) => void;
      /** The process is over: why, or `undefined` when it was ended on purpose. */
      readonly ended: (reason: string | undefined) => void;
    },
    /** The host before this one, still ending: two never run at once, because the old one may still hold its models' memory. */
    private readonly before?: Promise<void>,
  ) {
    this.gone = new Promise(resolve => {
      this.setGone = () => {
        this.isGone = true;
        resolve();
      };
    });
    if (before === undefined && parts.place === undefined) this.start(undefined);
    else void this.prepare(before);
  }

  /** Waits for the host before this one to be gone, then for the place, and starts; each has its own time and its own sentence. */
  private async prepare(before: Promise<void> | undefined): Promise<void> {
    try {
      if (before !== undefined) {
        const cancel = this.within(GONE_WAIT_MS, 'the one before it did not end');
        await before;
        cancel();
      }
      // Given up on, or ended, while it waited: it never was a process.
      if (this.over) return this.setGone();
      const cancel = this.within(PLACE_WAIT_MS, 'this computer did not make its place ready in time');
      let slice: string | undefined;
      try {
        slice = await this.parts.place?.();
      } finally {
        cancel();
      }
      if (this.over) this.setGone();
      else this.startLate(slice);
    } catch (error) {
      this.finish(error instanceof Error ? error.message : String(error));
      this.setGone();
    }
  }

  /** The process, once it was really started and until it is over or being ended: nobody looks at one that is on its way out. */
  get pid(): number | undefined {
    return this.over || this.wanted ? undefined : this.child?.pid;
  }

  /** Resolves when no host is on its way out any more, this one or the one it waits for; `undefined` when none is. */
  get leaving(): Promise<void> | undefined {
    if (this.isGone) return undefined;
    if (this.over || this.wanted) return this.gone;
    return this.child === undefined ? this.before : undefined;
  }

  private within(ms: number, sentence: string): () => void {
    return this.parts.clock.after(milliseconds(ms), () => this.finish(sentence));
  }

  private start(slice: string | undefined): void {
    const { command, spawn } = this.parts;
    const child = spawn.start(command.program, [...command.args], {
      sealed: true,
      env: {},
      extraPipes: 1,
      ...(slice === undefined ? {} : { slice }),
    });
    this.child = child;
    this.startedMs = this.parts.clock.nowMs();
    void child.exited.then(this.setGone, this.setGone);
    this.read(child);
  }

  /** {@link start} once the host before is gone, with what was asked meanwhile. */
  private startLate(slice: string | undefined): void {
    try {
      this.start(slice);
      // Their time runs from here: a host that is still waiting for its place has not been asked anything.
      for (const pending of this.waiting.values()) pending.arm();
      for (const piece of this.unsent.splice(0)) this.child?.write(piece);
    } catch {
      this.fail('it could not be started');
      if (this.child === undefined) this.setGone();
    }
  }

  private finish(reason: string | undefined): void {
    if (this.over) return;
    this.over = true;
    this.unsent.length = 0;
    this.cancelKill?.();
    // The engines are told first, each in its own words (a channel rejects the calls it has waiting); what is left is the bulk lane's.
    this.events.ended(reason);
    const error =
      reason === undefined && this.forRoom
        ? new MadeRoom()
        : new ChildStopped(reason === undefined ? 'The voice host was stopped.' : `The voice host stopped: ${reason}.`);
    for (const [, pending] of this.waiting) {
      pending.cancel();
      pending.reject(error);
    }
    this.waiting.clear();
  }

  /** The host did something it must not, or is stuck: it is ended, and what waited on it is told why. */
  fail(why: string): void {
    this.finish(why);
    this.child?.kill('SIGKILL');
  }

  private read(child: ChildHandle): void {
    const frameFd = child.pipes[0];
    if (frameFd === undefined) throw new Error('The voice host could not be given a pipe for its answers.');
    const diagnostics = hostDiagnostics(this.parts.log, child);
    // THE EXIT WAITS FOR THE FRAMES. A host may write whole answers and exit at once; they sit in the pipe, and a child's exit
    // must not reject a call whose answer is already there. So the exit and the end of the frame stream are settled together:
    // the buffered frames are read to the end first, then what is still waiting is told how the host ended.
    const reader = new FrameReader();
    let exit: { readonly code: number | null } | { readonly failed: true } | undefined;
    let framesEnded = false;
    let exitKnown: () => void = () => undefined;
    const exitSeen = new Promise<void>(resolve => (exitKnown = resolve));
    const settle = (): void => {
      if (this.over || exit === undefined || !framesEnded) return;
      if (this.wanted) this.finish(undefined);
      else this.finish('failed' in exit ? 'it stopped unexpectedly' : endedWith(exit.code));
    };
    void (async () => {
      try {
        for await (const chunk of readHostPipe(frameFd, () => this.over)) {
          for (const { message } of reader.push(chunk)) this.onMessage(message);
        }
      } catch (error) {
        if (error instanceof FrameError) this.fail('it sent something that could not be read');
      }
      // The frame descriptor's one release: the reader has returned, so no read is in flight on the number and it is safe to
      // free (on a runtime that closes it at finalization instead, the child handle makes this a no-op).
      child.closePipes();
      framesEnded = true;
      if (this.over) return;
      // The answer stream ended. A host that ended it by dying is explained by its exit, which follows within a moment.
      if (exit === undefined && !this.wanted) await Promise.race([exitSeen, exitGrace()]);
      if (this.over) return;
      // Still running, and nothing more can come (or only half an answer did): what waits is told now, not at its deadline.
      if (exit === undefined && !this.wanted)
        this.fail(reader.incomplete ? 'it sent an answer that was cut short' : 'it closed the pipe its answers go on');
      else settle();
      // The child handle stays reachable until the last read: a runtime that closes the descriptor at finalization must not do it early.
      void child.pid;
    })();
    // The host's stdout and stderr are read so their pipes never fill; they are diagnostics and nothing else.
    for (const stream of ['stdout', 'stderr'] as const) {
      void (async () => {
        try {
          for await (const chunk of child[stream]) diagnostics.push(stream, chunk);
        } catch {
          // closed
        }
        diagnostics.end(stream);
      })();
    }
    void child.exited.then(
      code => {
        exit = { code };
        exitKnown();
        settle();
      },
      () => {
        exit = { failed: true };
        exitKnown();
        settle();
      },
    );
  }

  private onMessage(message: unknown): void {
    const reply = message as { id?: unknown; ok?: unknown; sentence?: unknown; kind?: unknown; ch?: unknown };
    if (reply.kind === 'host.ended' && typeof reply.ch === 'number') {
      this.events.channelEnded(reply.ch, typeof reply.sentence === 'string' ? reply.sentence : WORKER_STOPPED);
      return;
    }
    if (typeof reply.id !== 'number') return;
    const pending = this.waiting.get(reply.id);
    if (pending === undefined) return;
    this.waiting.delete(reply.id);
    pending.cancel();
    if (reply.ok === true) pending.resolve(message as never);
    else pending.reject(new Error(typeof reply.sentence === 'string' ? reply.sentence : 'The voice host failed.'));
  }

  call(channel: number, request: object & { readonly kind: string }): Promise<never> {
    return new Promise((resolve, reject) => {
      if (this.over || this.wanted) {
        reject(this.forRoom ? new MadeRoom() : new ChildStopped('The voice host stopped.'));
        return;
      }
      const id = this.next++;
      let frame: Uint8Array[];
      try {
        frame = encodeFrameParts({ ...request, id, ...(channel === BULK ? {} : { ch: channel }) });
      } catch (error) {
        reject(error instanceof Error ? error : new Error(String(error)));
        return;
      }
      const deadline = deadlineOf(request.kind);
      const missed = (): void => {
        const pending = this.waiting.get(id);
        if (pending === undefined) return;
        // Only this call is given up on; what happens to the channel (or the host) is for the owner of the miss to say.
        this.waiting.delete(id);
        pending.reject(
          new ChildStopped(
            `The voice host did not answer in ${Math.round(deadline / 1000)} seconds, so it was stopped.`,
          ),
        );
        this.events.missed(channel, deadline);
      };
      let cancel: (() => void) | undefined;
      const arm = (): void => {
        cancel = this.parts.clock.after(milliseconds(deadline), missed);
      };
      this.waiting.set(id, {
        channel,
        resolve: resolve as (reply: never) => void,
        reject,
        cancel: () => cancel?.(),
        arm,
      });
      try {
        if (this.child === undefined) this.unsent.push(...frame);
        else {
          arm();
          for (const piece of frame) this.child.write(piece);
        }
      } catch {
        this.fail('it could not be written to');
      }
    });
  }

  /** Rejects every call waiting on one channel (the channel ended; the host did not). */
  rejectChannel(channel: number, error: Error): void {
    for (const [id, pending] of this.waiting) {
      if (pending.channel !== channel) continue;
      pending.cancel();
      pending.reject(error);
      this.waiting.delete(id);
    }
  }

  async terminate(room = false): Promise<void> {
    if (this.over) return;
    this.wanted = true;
    this.forRoom = room;
    const { child } = this;
    if (child !== undefined) {
      child.kill('SIGTERM');
      this.cancelKill = this.parts.clock.after(milliseconds(END_GRACE_MS), () => child.kill('SIGKILL'));
      await child.exited.catch(() => undefined);
    }
    this.finish(undefined);
  }
}

interface ChannelState {
  readonly number: number;
  readonly program: HostProgram;
  readonly words: string;
  /** Undefined while it waits for a used host to go ({@link VoiceHost.settled}): it was not opened yet. */
  process: HostProcess | undefined;
  readonly ended: ((stopped?: string) => void)[];
  /** Resolves when the host has opened it; rejects when it could not. */
  ready: Promise<void>;
  over: boolean;
  /** Why it ended, when that was not on purpose. */
  reason?: string | undefined;
  wanted: boolean;
  openedMs: number;
  /** Why its engine let it go, once it did. */
  why?: LetGo | undefined;
}

/**
 * Gives a used chunk's memory back NOW. Left to the garbage collector it stays: the collector's patience grows with everything the program
 * holds, so a daemon of some hundred MB let hundreds of MB of a fast download lie about, for many seconds after its last byte. Only a chunk
 * that is the whole of its buffer is let go: another one may share its memory with the next. Where the runtime cannot, the collector does it.
 */
function letGo(chunk: Uint8Array): void {
  const { buffer } = chunk;
  if (!(buffer instanceof ArrayBuffer) || chunk.byteLength !== buffer.byteLength) return;
  try {
    buffer.transfer(0);
  } catch {
    // A runtime without `transfer`, or memory something still reads: it stays until the collector comes, as before.
  }
}

/**
 * THE DAEMON'S END OF THE VOICE HOST: ONE child process for the whole machine, started at the first use, that holds every
 * engine, each on a CHANNEL of its own ({@link channel}). It is only a thin client: frames in, frames out, a deadline and a size
 * cap on every call; no audio, no model and no hash is handled on the daemon's thread.
 *
 * - SEALED, env `{}`: the host sees the nine names a sealed child inherits and nothing else.
 * - NO ORPHANS: the host reads its stdin and ends when it closes, so a daemon that is killed outright takes it along; an
 *   ordinary end is `terminate` (SIGTERM, then SIGKILL after a short grace), and a frame it cannot read kills it.
 * - STDOUT AND STDERR ARE NOT PROTOCOL: a native library prints on both whenever it likes, so the frames have a descriptor of
 *   their own and whatever the host prints is only a diagnostic, given to the log bounded (`host-diagnostics.ts`).
 * - A CALL THAT MISSES ITS DEADLINE fails with a sentence, and its channel is ended (the engine starts a new one at its next
 *   use: the 3-crash rule is per engine, because each engine sees its own channel end). {@link MAX_REAL_TIME_MISSES} such
 *   misses in a row, across engines, restart the whole host. A bulk call's miss ends only that call.
 * - A host that dies (a fault, the system's out-of-memory kill) ends every channel at once, each with the same sentence, and
 *   the next use starts a new host. The daemon is not touched.
 * - A host with nothing open is ended, so an idle machine holds none: AT ONCE when its last engine left because nobody used it, because an
 *   Install's own proof was over or because another model was picked (the next call comes right behind it, and would load on top of what the
 *   one before left), after {@link HOST_IDLE_MS} otherwise. At once, because an engine that
 *   leaves gives back only a part of its memory: a load into the same host came on top of 1.4 GB that the ones before had left there (measured,
 *   three loads: 2.1, 2.6, 3.1 GB). A use while it is still ending waits for a new one.
 * - WHAT IS LET GO IS SAID, once each: every engine (which one, why, after how many seconds, how many are still open) and every host. A host
 *   that stays is then explained by the log: the engine with no such line is the one that holds it.
 * - NEVER TWO AT ONCE. However a host ends, the next one is started only when it has really exited (the old one may still hold hundreds
 *   of MB): what is asked meanwhile waits, and is told after {@link GONE_WAIT_MS} if the old one will not go.
 */
export class VoiceHost {
  private process: HostProcess | undefined;
  /** The newest host made, also once it is on its way out: the next one starts only when it is gone. */
  private last: HostProcess | undefined;
  /** The daemon is stopping: no new host is started any more. */
  private stopping = false;
  private readonly channels = new Map<number, ChannelState>();
  private nextChannel = 1;
  private misses = 0;
  private bulkBusy = 0;
  /** Downloads open (begun, not yet ended or aborted): the host is busy for all of them, also while the network is slow. */
  private putsOpen = 0;
  /** The last engine left for want of use, after an Install's proof or for another pick: what it leaves in the host's memory goes only with the host, so it ends as soon as nothing is open, also when a download was still open then. */
  private spent = false;
  private cancelIdle: (() => void) | undefined;
  /** Everybody who waits for a host to go waits together. */
  private settling: Promise<{ readonly downloading: boolean }> | undefined;
  /** The used host a download kept longer than anybody waited: it is worked in after all. */
  private outlasted: HostProcess | undefined;

  constructor(private readonly parts: VoiceHostParts) {}

  /** One engine's worker program in the host, as the engines drive a thread. */
  channel<Call extends { readonly kind: string }, Reply extends { readonly ok: true }>(
    program: HostProgram,
    words: string,
  ): RequestThread<Call, Reply> {
    const number = this.nextChannel++;
    const state: ChannelState = {
      number,
      program,
      words,
      process: undefined,
      ended: [],
      ready: Promise.resolve(),
      over: false,
      wanted: false,
      openedMs: this.parts.clock.nowMs(),
    };
    // Whoever comes first, also a sound codec that loads nothing: what is opened in a used host would keep it, and the models come behind.
    state.ready =
      this.kept === undefined
        ? this.openIn(this.ensure(), state)
        : this.settled().then(async () => {
            if (!state.over) await this.openIn(this.ensure(), state);
          });
    // A failed open is seen by the first call (or by nobody: an engine that never calls is not told twice).
    state.ready.catch(() => undefined);
    const stopped = (reason?: string): ChildStopped =>
      new ChildStopped(reason === undefined ? `The ${words} was stopped.` : `The ${words} stopped: ${reason}.`);
    return {
      call: async request => {
        if (state.over || state.wanted) throw new ChildStopped(`The ${words} stopped.`);
        try {
          await state.ready;
        } catch (error) {
          if (state.over)
            throw state.reason === undefined ? new ChildStopped(`The ${words} stopped.`) : stopped(state.reason);
          throw error;
        }
        if (state.over || state.wanted || state.process === undefined) throw new ChildStopped(`The ${words} stopped.`);
        const reply = (await state.process.call(number, request)) as Reply;
        // An answered real-time call is the host being alive: the misses are "in a row".
        this.misses = 0;
        return reply;
      },
      terminate: async why => {
        if (state.over || state.wanted) return;
        state.wanted = true;
        state.why = why;
        state.process?.rejectChannel(number, stopped());
        try {
          await state.process?.call(number, { kind: 'host.close' });
        } catch {
          // A host that is gone has nothing left open.
        }
        this.endChannel(state, undefined);
      },
      onEnd: listener => void state.ended.push(listener),
    };
  }

  private async openIn(proc: HostProcess, state: ChannelState): Promise<void> {
    this.cancelIdle?.();
    this.cancelIdle = undefined;
    this.spent = false;
    state.process = proc;
    state.openedMs = this.parts.clock.nowMs();
    // Asked before it counts as open: a host that breaks at this very write is told in the host's own words.
    const opened = proc.call(state.number, { kind: 'host.open', program: state.program } as HostCall);
    this.channels.set(state.number, state);
    await opened;
  }

  /** A host that is {@link spent} and runs only for an open download: nothing new is opened in it. */
  private get kept(): HostProcess | undefined {
    return this.spent && this.channels.size === 0 && this.outlasted !== this.process ? this.process : undefined;
  }

  /** The bulk lane: hashing and writing model files, on a thread of the host that no real-time call waits behind. */
  get bulk(): BulkPort {
    return {
      may: async () => await this.parts.mayDownload?.(),
      hash: async file => {
        // A file with no proof is hashed before a load asks for its memory, and that alone would start a host. A refusal rejects: the file is not bad.
        if (this.process === undefined) await this.parts.mayDownload?.();
        const reply = await this.bulkCall<{ matches: boolean; identity?: BulkIdentity }>({
          kind: 'bulk.hash',
          ...file,
        });
        return reply.matches === true && reply.identity !== undefined
          ? { matches: true, identity: reply.identity }
          : { matches: false };
      },
      put: async (file, chunks) => {
        // An open download keeps the host busy for ITS whole length: between two chunks the daemon may be waiting on the network
        // with no call in flight, and the idle timer must not end the host (and the half-written file) then.
        this.putsOpen += 1;
        this.bulkBusy += 1;
        this.cancelIdle?.();
        this.cancelIdle = undefined;
        try {
          return await this.putFile(file, chunks);
        } finally {
          this.putsOpen -= 1;
          this.bulkBusy -= 1;
          this.maybeIdle();
        }
      },
    };
  }

  private async putFile(file: BulkFile, chunks: AsyncIterable<Uint8Array>): Promise<BulkIdentity> {
    // One host from beginning to end: another one knows nothing of this file, and would only be started to say so.
    const host = this.ensure();
    const begun = await this.bulkCall<{ put: number }>({ kind: 'bulk.put.begin', ...file }, host);
    const inFlight: Promise<unknown>[] = [];
    try {
      for await (const chunk of chunks) {
        const parts: Promise<unknown>[] = [];
        for (let at = 0; at < chunk.byteLength; at += BULK_CHUNK_BYTES) {
          // A plain view, never `subarray`: a `Buffer` (what zlib gives) stays one there, and writes itself into a frame as text.
          const data = new Uint8Array(
            chunk.buffer,
            chunk.byteOffset + at,
            Math.min(BULK_CHUNK_BYTES, chunk.byteLength - at),
          );
          const sent = this.bulkCall({ kind: 'bulk.put.chunk', put: begun.put, data }, host);
          // An unanswered chunk that fails is seen at the next wait, never as an unhandled rejection.
          sent.catch(() => undefined);
          parts.push(sent);
          inFlight.push(sent);
          if (inFlight.length >= PUT_WINDOW_CHUNKS) await inFlight.shift();
        }
        // Only when EVERY part of it is answered. One that fails (the host ended, a deadline) may still lie in the pipe: nothing is let go then.
        Promise.all(parts).then(
          () => letGo(chunk),
          () => undefined,
        );
      }
      await Promise.all(inFlight);
      const ended = await this.bulkCall<{ identity: BulkIdentity }>({ kind: 'bulk.put.end', put: begun.put }, host);
      return ended.identity;
    } catch (error) {
      await Promise.allSettled(inFlight);
      await this.bulkCall({ kind: 'bulk.put.abort', put: begun.put }, host).catch(() => undefined);
      throw error;
    }
  }

  /** The process that runs now, if one does. */
  get pid(): number | undefined {
    return this.process?.pid;
  }

  /** What it holds open now; `staying`: without what is on its way out. */
  programs(staying = false): ReadonlySet<HostProgram> {
    return new Set([...this.channels.values()].filter(state => !(staying && state.wanted)).map(state => state.program));
  }

  /** Ends the host that runs now, in order, and every model with it; the next use starts another. `forFerrets`: said to an Install under way. */
  async letGo(forFerrets: boolean): Promise<void> {
    const proc = this.process;
    this.cancelIdle?.();
    this.cancelIdle = undefined;
    // Let go of first, as in {@link maybeIdle}: a use while it is still ending waits for a new host.
    this.process = undefined;
    await proc?.terminate(forFerrets);
  }

  /**
   * Waits until a host that is on its way out is really gone, so that what its models left is not counted against the next one; at once when
   * none is. One that is only {@link kept} by an open download is on its way out too. {@link GONE_WAIT_MS} at most: what asked then
   * looks at what is free as it is. Answers whether a download still keeps it then.
   */
  async settled(): Promise<{ readonly downloading: boolean }> {
    const leaving = this.last?.leaving ?? this.kept?.gone;
    if (leaving !== undefined)
      this.settling ??= this.leftInTime(leaving).finally(() => {
        this.settling = undefined;
      });
    return (
      (await this.settling) ?? {
        downloading: this.outlasted !== undefined && this.outlasted === this.process && this.putsOpen > 0,
      }
    );
  }

  private async leftInTime(leaving: Promise<void>): Promise<{ readonly downloading: boolean }> {
    const late = Promise.withResolvers<void>();
    const cancel = this.parts.clock.after(milliseconds(GONE_WAIT_MS), late.resolve);
    const inTime = await Promise.race([leaving.then(() => true), late.promise.then(() => false)]);
    cancel();
    const downloading = !inTime && this.putsOpen > 0;
    if (downloading) this.outlasted = this.process;
    return { downloading };
  }

  /** Ends the host (the daemon is stopping), and waits for one that was already ending. */
  async terminate(): Promise<void> {
    this.cancelIdle?.();
    this.cancelIdle = undefined;
    this.stopping = true;
    await this.process?.terminate();
    await this.last?.gone;
  }

  private async bulkCall<Answer extends object = object>(
    request: { readonly kind: string } & Readonly<Record<string, unknown>>,
    host?: HostProcess,
  ): Promise<Answer & { readonly ok: true }> {
    this.cancelIdle?.();
    this.cancelIdle = undefined;
    this.bulkBusy += 1;
    try {
      return (await (host ?? this.ensure()).call(BULK, request)) as Answer & { readonly ok: true };
    } finally {
      this.bulkBusy -= 1;
      this.maybeIdle();
    }
  }

  private ensure(): HostProcess {
    if (this.process !== undefined && !this.process.over) return this.process;
    if (this.stopping) throw new ChildStopped('The voice host was stopped.');
    const told = Promise.withResolvers<string>();
    const proc: HostProcess = new HostProcess(
      this.parts,
      {
        missed: (channel, deadlineMs) => this.missed(proc, channel, deadlineMs),
        channelEnded: (channel, sentence) => {
          const state = this.channels.get(channel);
          if (state !== undefined && state.process === proc) this.endChannel(state, sentence, WORKER_STOPPED);
        },
        ended: reason => {
          if (this.process === proc) this.process = undefined;
          // First of all: the open calls are told why before their sound finds its codec gone.
          if (reason === OUT_OF_MEMORY) this.parts.ranOut?.();
          for (const state of [...this.channels.values()]) if (state.process === proc) this.endChannel(state, reason);
          told.resolve(reason ?? (this.stopping ? 'stopping' : 'idle'));
        },
      },
      this.last === undefined || this.last.isGone ? undefined : this.last.gone,
    );
    // Said when the PROCESS is gone and its memory with it, not when it is given up (a stuck one is killed only then); never for one that was not started.
    void Promise.all([told.promise, proc.gone]).then(([reason]) => {
      if (proc.startedMs === undefined) return;
      this.parts.log?.info('voice.host.ended', { reason, seconds: this.secondsSince(proc.startedMs) });
    });
    this.process = proc;
    this.last = proc;
    return proc;
  }

  /** A call missed its deadline. Bulk: that call only. Real-time: the channel ends, and the third in a row restarts the host. */
  private missed(proc: HostProcess, channel: number, deadlineMs: number): void {
    // A host already let go of says nothing about the one that works now.
    if (channel === BULK || proc !== this.process) return;
    this.misses += 1;
    const state = this.channels.get(channel);
    const sentence = `it did not answer in ${Math.round(deadlineMs / 1000)} seconds`;
    // While a download is open the host is not restarted for a late real-time call: that would end the install too (the channel is).
    if (this.misses >= MAX_REAL_TIME_MISSES && this.putsOpen === 0) {
      this.misses = 0;
      proc.fail(`${sentence}, three times in a row`);
      return;
    }
    if (state === undefined || state.process !== proc) return;
    proc.rejectChannel(channel, new ChildStopped(`The ${state.words} stopped: ${sentence}.`));
    // The worker is asked to end (best effort: the host may be stuck); the engine starts a new channel at its next use.
    void proc.call(channel, { kind: 'host.close' }).catch(() => undefined);
    this.endChannel(state, sentence);
  }

  /** `said` is the log's word for it, where `reason` is a sentence the host sent. */
  private endChannel(state: ChannelState, reason: string | undefined, said = reason): void {
    if (state.over) return;
    state.over = true;
    state.reason = reason;
    this.channels.delete(state.number);
    if (state.process === undefined) {
      // Never opened: no host has anything of it.
      this.tell(state, reason);
      return;
    }
    state.process.rejectChannel(
      state.number,
      new ChildStopped(
        reason === undefined ? `The ${state.words} was stopped.` : `The ${state.words} stopped: ${reason}.`,
      ),
    );
    this.parts.log?.info('voice.host.let_go', {
      engine: state.words,
      program: state.program,
      reason: said ?? state.why ?? (this.stopping ? 'stopping' : 'closed'),
      seconds: this.secondsSince(state.openedMs),
      open: this.channels.size,
    });
    // An engine that ended its own channel hears it too (with no reason): it clears what it held for it.
    this.tell(state, reason);
    this.spent = reason === undefined && (state.why === 'idle' || state.why === 'tested' || state.why === 'pick');
    this.maybeIdle();
  }

  /** Every listener of a channel hears its end: one that fails keeps neither the others from it nor the host from ending. */
  private tell(state: ChannelState, reason: string | undefined): void {
    for (const listener of state.ended)
      try {
        listener(reason);
      } catch {
        this.parts.log?.info('voice.host.listener_failed', { engine: state.words });
      }
  }

  private secondsSince(ms: number): number {
    return Math.round((this.parts.clock.nowMs() - ms) / 100) / 10;
  }

  /** Nothing is open any more: the host ends, at once when it is {@link spent}, else after its idle time. */
  private maybeIdle(): void {
    if (this.channels.size > 0 || this.bulkBusy > 0 || this.process === undefined || this.cancelIdle !== undefined)
      return;
    const proc = this.process;
    const end = (): void => {
      this.cancelIdle = undefined;
      if (this.channels.size > 0 || this.bulkBusy > 0 || this.process !== proc) return;
      // Let go of FIRST: it needs a moment to end, and a use in that moment waits for a new host instead of being told "it stopped".
      this.process = undefined;
      this.spent = false;
      proc.terminate().catch(() => undefined);
    };
    if (this.spent) end();
    else this.cancelIdle = this.parts.clock.after(milliseconds(this.parts.idleMs ?? HOST_IDLE_MS), end);
  }
}
