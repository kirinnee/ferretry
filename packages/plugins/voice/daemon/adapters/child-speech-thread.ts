import type { ChildHandle, Clock, SpawnPort } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import type { RequestThread } from '../lib/engine/ports.ts';
import { encodeFrame, FrameError, FrameReader } from '../lib/native/frames.ts';
import { hostDiagnostics, type DiagnosticLog } from './host-diagnostics.ts';
import { exitGrace, readHostPipe } from './host-pipe.ts';
import { ChildStopped } from '../lib/native/stopped.ts';

/** The program a host child runs: the daemon's own executable, told which engine's worker to hold. */
export interface HostCommand {
  readonly program: string;
  readonly args: readonly string[];
}

export interface ChildThreadParts {
  readonly spawn: Pick<SpawnPort, 'start'>;
  readonly clock: Pick<Clock, 'after'>;
  readonly command: HostCommand;
  /** What the host is called in a sentence ("speech engine", "reply voice"). */
  readonly words: string;
  /** Where what the host prints on stdout and stderr goes, bounded, as diagnostics. Without one it is read and dropped. */
  readonly log?: DiagnosticLog;
}

/**
 * A DEADLINE ON EVERY CALL. A native call that has not answered by then is a stuck one: the host is killed rather than
 * waited on, and the turn fails with a sentence. They are generous next to what was measured (a Kokoro load 1.4-2 s, a
 * 5 s decode 0.3 s, a line spoken in 0.5 s) because the box may be loaded; they exist to bound a hang, not to race one.
 */
const DEADLINES_MS: Readonly<Record<string, number>> = {
  load: 180_000,
  probe: 30_000,
  transcribe: 120_000,
  // Google's stream: a push is a few hundred milliseconds of audio and a finish flushes one window, so a call that has not answered
  // in this long is stuck; the host is ended and the turn lost, and the next turn starts a new one.
  push: 20_000,
  finish: 30_000,
  reset: 30_000,
  detect: 120_000,
  speak: 60_000,
};
const DEFAULT_DEADLINE_MS = 60_000;

/** How long a call of this kind may take before its thread is given up on (the native host's and the worker thread's alike). */
export const deadlineOf = (kind: string): number => DEADLINES_MS[kind] ?? DEFAULT_DEADLINE_MS;

/** How long a host that was asked to end has before it is killed. */
const END_GRACE_MS = 2_000;

interface Waiting {
  readonly resolve: (reply: never) => void;
  readonly reject: (error: Error) => void;
  readonly cancel: () => void;
}

const SIGNALS: Readonly<Record<number, string>> = {
  4: 'SIGILL',
  6: 'SIGABRT',
  7: 'SIGBUS',
  11: 'SIGSEGV',
};

/** What a host's exit says, in plain words (no signal names a person must decode alone). */
function endedWith(code: number | null): string {
  if (code === null) return 'it was ended by the system';
  // SIGKILL (137) is not a crash of the host's own: nothing in it faulted. The system ended it, and out of memory is the usual reason.
  if (code === 137) return 'it was ended by the system, probably for lack of memory';
  const signal = SIGNALS[code > 128 ? code - 128 : code];
  if (code > 128 && signal !== undefined) return `it crashed (${signal})`;
  return `it exited (code ${code})`;
}

/**
 * ONE NATIVE ENGINE'S HOST: a child process of the daemon that holds the engine's worker (and so the native library), spoken
 * to in frames: requests on its stdin, answers on its own descriptor (fd 3), never on stdout. A fault inside sherpa-onnx or onnxruntime ends that child and nothing else: every
 * call waiting on it fails with {@link ChildStopped} and a plain sentence, and the engine starts a new one at its next use.
 *
 * - SEALED, env `{}`: the host sees the nine names a sealed child inherits and nothing else, so no `LD_LIBRARY_PATH` or
 *   `DYLD_*` of the daemon's reaches the loader (the library finds its two neighbours by its own run-path).
 * - NO ORPHANS: the host reads its stdin and ends when it closes, so a daemon that is killed outright takes it along; an
 *   ordinary end is `terminate` (SIGTERM, then SIGKILL after a short grace), and a deadline or a frame it cannot read kills it.
 * - STDOUT AND STDERR ARE NOT PROTOCOL. A native library prints on both whenever it likes, so the frames have a descriptor
 *   of their own and whatever the host prints is only a diagnostic: read so its pipe never fills, and given to the log
 *   bounded (`host-diagnostics.ts`). Only bytes that are not a frame ON THE FRAME DESCRIPTOR end the host.
 */
export function startChildThread<Call extends { readonly kind: string }, Reply extends { readonly ok: true }>(
  parts: ChildThreadParts,
): RequestThread<Call, Reply> {
  const { clock, words } = parts;
  const child: ChildHandle = parts.spawn.start(parts.command.program, [...parts.command.args], {
    sealed: true,
    env: {},
    extraPipes: 1,
  });
  const frameFd = child.pipes[0];
  if (frameFd === undefined) throw new Error(`The ${words} could not be given a pipe for its answers.`);
  const diagnostics = hostDiagnostics(parts.log, child);
  const waiting = new Map<number, Waiting>();
  const ended: ((stopped?: string) => void)[] = [];
  let next = 1;
  let over = false;
  let wanted = false;
  let cancelKill: (() => void) | undefined;

  const finish = (reason: string | undefined): void => {
    if (over) return;
    over = true;
    cancelKill?.();
    const error = new ChildStopped(
      reason === undefined ? `The ${words} was stopped.` : `The ${words} stopped: ${reason}.`,
    );
    for (const [, pending] of waiting) {
      pending.cancel();
      pending.reject(error);
    }
    waiting.clear();
    for (const listener of ended) listener(reason);
  };
  /** The host did something it must not: it is ended, and what waited on it is told why. */
  const fail = (why: string): void => {
    finish(why);
    child.kill('SIGKILL');
  };

  // THE EXIT WAITS FOR THE FRAMES. A host may write whole answers and exit at once; they sit in the pipe, and a child's exit
  // must not reject a call whose answer is already there. So the exit and the end of the frame stream are settled together:
  // the buffered frames are read to the end first, then what is still waiting is told how the host ended.
  const reader = new FrameReader();
  let exit: { readonly code: number | null } | { readonly failed: true } | undefined;
  let framesEnded = false;
  let exitKnown: () => void = () => undefined;
  const exitSeen = new Promise<void>(resolve => (exitKnown = resolve));
  const settle = (): void => {
    if (over || exit === undefined || !framesEnded) return;
    if (wanted) finish(undefined);
    else finish('failed' in exit ? 'it stopped unexpectedly' : endedWith(exit.code));
  };
  void (async () => {
    try {
      for await (const chunk of readHostPipe(frameFd, () => over)) {
        for (const { message } of reader.push(chunk)) {
          const reply = message as { id?: unknown; ok?: unknown; sentence?: unknown };
          if (typeof reply.id !== 'number') continue;
          const pending = waiting.get(reply.id);
          if (pending === undefined) continue;
          waiting.delete(reply.id);
          pending.cancel();
          if (reply.ok === true) pending.resolve(message as never);
          else pending.reject(new Error(typeof reply.sentence === 'string' ? reply.sentence : `The ${words} failed.`));
        }
      }
    } catch (error) {
      if (error instanceof FrameError) fail('it sent something that could not be read');
    }
    // The frame descriptor's one release: the reader has returned, so no read is in flight on the number and it is safe to
    // free (on a runtime that closes it at finalization instead, the child handle makes this a no-op).
    child.closePipes();
    framesEnded = true;
    if (over) return;
    // The answer stream ended. A host that ended it by dying is explained by its exit, which follows within a moment.
    if (exit === undefined && !wanted) await Promise.race([exitSeen, exitGrace()]);
    if (over) return;
    // Still running, and nothing more can come (or only half an answer did): what waits is told now, not at its deadline.
    if (exit === undefined && !wanted)
      fail(reader.incomplete ? 'it sent an answer that was cut short' : 'it closed the pipe its answers go on');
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

  return {
    call: (request, transfer) =>
      new Promise((resolve, reject) => {
        void transfer;
        // From the moment it is asked to end (not only when it has exited) the host takes no new call: one accepted during the grace
        // would be answered by a host that is about to die, or hold a turn's words in one that is being killed.
        if (over || wanted) {
          reject(new ChildStopped(`The ${words} stopped.`));
          return;
        }
        // A native host frees everything when it ends, so there is nothing to collect: the answer is immediate.
        if (request.kind === 'release') {
          resolve({ id: 0, ok: true, kind: 'release' } as unknown as Reply);
          return;
        }
        const id = next++;
        let frame: Uint8Array;
        try {
          frame = encodeFrame({ ...request, id });
        } catch (error) {
          reject(error instanceof Error ? error : new Error(String(error)));
          return;
        }
        const deadline = deadlineOf(request.kind);
        const cancel = clock.after(milliseconds(deadline), () => {
          if (waiting.has(id)) fail(`it did not answer in ${Math.round(deadline / 1000)} seconds`);
        });
        waiting.set(id, { resolve: resolve as (reply: never) => void, reject, cancel });
        try {
          child.write(frame);
        } catch {
          fail('it could not be written to');
        }
      }),
    terminate: async () => {
      if (over) return;
      wanted = true;
      child.kill('SIGTERM');
      cancelKill = clock.after(milliseconds(END_GRACE_MS), () => child.kill('SIGKILL'));
      await child.exited.catch(() => undefined);
      finish(undefined);
    },
    onEnd: listener => void ended.push(listener),
  };
}
