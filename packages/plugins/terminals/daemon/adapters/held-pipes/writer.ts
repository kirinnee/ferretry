import { Buffer } from 'node:buffer';
import type { Clock } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import type { HeldDetach } from '../../../contract/held-pipes.ts';
import { Outbox, type OutboxLimits } from '../../lib/held-pipes/outbox.ts';
import { closeSync, constants, fstatSync, openSync, writeSync } from '../host/fs.ts';

export class WriterRefused extends Error {
  constructor(readonly why: 'gone' | 'busy' | 'too-large') {
    super(`the held pipe's writer refused: ${why}`);
    this.name = 'WriterRefused';
  }
}

export interface WriterTimings {
  /** The wait before looking again at a full pipe: starts at the first, doubles up to the second, back after any write. */
  readonly retryMinMs: number;
  readonly retryMaxMs: number;
  /** What one turn hands to the kernel before it gives the event loop back (an argument for tests). Absent: 256 KiB. */
  readonly turnBytes?: number;
}

/** One thing to write. The fence is not a caller's message, so the outbox never counts it. */
interface Item {
  readonly bytes: Uint8Array;
  sent: number;
  readonly counted: boolean;
}

/** What one `write(2)` on the non-blocking descriptor said. */
type Step = { readonly wrote: number } | 'full' | 'broken';

/** The bytes one turn of the loop may hand to the kernel before it gives the thread back (a fast reader never starves the loop). */
const TURN_BYTES = 256 * 1024;
const CALL_BYTES = 64 * 1024;

/**
 * The daemon's own writer into an agent's input pipe. It lives in the daemon because the daemon already holds `run/daemon.lock` for its
 * whole life (a second daemon on one home is refused), so no other process of ours writes this pipe: no lock file and no helper process
 * per ferret. The pipe is opened `O_NONBLOCK | O_NOFOLLOW` and must be a FIFO; a full pipe never blocks anything, the writer looks
 * again after a growing wait. A newline FENCE goes first: a daemon killed in the middle of a line leaves half a line in the pipe, and
 * the fence turns it into one bad line instead of gluing it to the next message.
 */
export class HeldWriter {
  readonly #outbox: Outbox;
  #fd: number | undefined;
  #queue: Item[];
  #timer: (() => void) | undefined;
  #wait: number;
  #finishing = false;
  #waiters: (() => void)[] = [];

  private constructor(
    fd: number,
    private readonly clock: Clock,
    private readonly timings: WriterTimings,
    limits: OutboxLimits,
    fence: boolean,
  ) {
    this.#fd = fd;
    this.#queue = fence ? [{ bytes: new Uint8Array([10]), sent: 0, counted: false }] : [];
    this.#outbox = new Outbox(limits);
    this.#wait = timings.retryMinMs;
  }

  /**
   * Opens the pipe, or answers undefined when nobody holds it (the agent and its holder are gone) or it is not a real pipe.
   * `fence`: a newline goes first, on a REATTACH (a daemon that died mid-line left half a line). The pipe of a first start is new and
   * clean, and an agent that dislikes an empty line never sees one.
   */
  static open(
    path: string,
    clock: Clock,
    timings: WriterTimings,
    limits: OutboxLimits,
    fence: boolean,
  ): HeldWriter | undefined {
    let fd: number | undefined;
    try {
      fd = openSync(path, constants.O_WRONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
      if (!fstatSync(fd).isFIFO()) throw new Error('not a pipe');
      const writer = new HeldWriter(fd, clock, timings, limits, fence);
      writer.#pump();
      return writer;
    } catch {
      if (fd !== undefined) closeSync(fd);
      return undefined;
    }
  }

  send(chunk: string | Uint8Array): void {
    if (this.#fd === undefined || this.#finishing) throw new WriterRefused('gone');
    const size = typeof chunk === 'string' ? Buffer.byteLength(chunk, 'utf8') : chunk.byteLength;
    if (size === 0) return;
    const offered = this.#outbox.offer(size);
    if (offered !== 'accepted') throw new WriterRefused(offered === 'busy' ? 'busy' : 'too-large');
    this.#queue.push({
      bytes: typeof chunk === 'string' ? new TextEncoder().encode(chunk) : chunk.slice(),
      sent: 0,
      counted: true,
    });
    this.#pump();
  }

  /** One non-blocking `write(2)`: bytes taken, "the pipe is full", or "the pipe is broken". */
  #step(item: Item): Step {
    const fd = this.#fd;
    if (fd === undefined) return 'broken';
    try {
      return { wrote: writeSync(fd, item.bytes, item.sent, Math.min(item.bytes.length - item.sent, CALL_BYTES)) };
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      return code === 'EAGAIN' || code === 'EWOULDBLOCK' || code === 'EINTR' ? 'full' : 'broken';
    }
  }

  /** Writes as much as the pipe takes now (bounded per turn), then looks again later: never waits on the pipe. */
  #pump(): void {
    if (this.#timer !== undefined || this.#fd === undefined) return;
    let budget = this.timings.turnBytes ?? TURN_BYTES;
    while (budget > 0) {
      const head = this.#queue[0];
      if (head === undefined) {
        this.#settled();
        return;
      }
      const step = this.#step(head);
      if (step === 'broken') {
        this.close();
        return;
      }
      if (step === 'full') {
        this.#later(this.#wait);
        this.#wait = Math.min(this.timings.retryMaxMs, this.#wait * 2);
        return;
      }
      this.#wait = this.timings.retryMinMs;
      head.sent += step.wrote;
      budget -= step.wrote;
      if (head.counted) this.#outbox.drain(step.wrote);
      if (head.sent === head.bytes.length) this.#queue.shift();
    }
    this.#later(0);
  }

  #later(delayMs: number): void {
    this.#timer = this.clock.after(milliseconds(delayMs), () => {
      this.#timer = undefined;
      this.#pump();
    });
  }

  /** A line begun is a message with some bytes written and some not. */
  #begun(): boolean {
    const head = this.#queue[0];
    return head !== undefined && head.sent > 0 && head.sent < head.bytes.length;
  }

  #settled(): void {
    for (const wake of this.#waiters.splice(0)) wake();
  }

  /**
   * Stops taking messages and FINISHES the line it has begun, for at most `limitMs`; says whether a line stayed torn and how many
   * accepted messages were never begun (they are dropped, never half sent).
   */
  async finish(limitMs: number): Promise<HeldDetach> {
    this.#finishing = true;
    const head = this.#queue[0];
    const keep = this.#begun() && head !== undefined ? [head] : [];
    const unsent = this.#queue.filter(item => item.counted && !keep.includes(item)).length;
    this.#queue = keep;
    if (keep.length > 0) {
      await new Promise<void>(resolve => {
        const stop = this.clock.after(milliseconds(limitMs), resolve);
        this.#waiters.push(() => {
          stop();
          resolve();
        });
        this.#pump();
      });
    }
    const torn = this.#begun();
    this.close();
    return { torn, unsent };
  }

  close(): void {
    this.#timer?.();
    this.#timer = undefined;
    this.#outbox.doubt();
    this.#queue = [];
    const fd = this.#fd;
    this.#fd = undefined;
    if (fd !== undefined) closeSync(fd);
    this.#settled();
  }
}
