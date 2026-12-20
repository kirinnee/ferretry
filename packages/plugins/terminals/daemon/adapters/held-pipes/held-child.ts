import type { Clock, FerretId, SpawnPort } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import type { HeldPipe, HeldPipeLimits } from '../../../contract/held-pipes.ts';
import { HELD_FILES } from '../../lib/held-pipes/launch-line.ts';
import type { HeldFiles } from './files.ts';
import { Follower } from './follower.ts';
import { HeldWriter, WriterRefused } from './writer.ts';

/** What proves a pid is still the process that was started, and signals it only then. */
export interface ProcessProof {
  /** An opaque start mark of the live process, or nothing when none lives (the same process always answers the same mark). */
  startOf(pid: number): Promise<number | undefined>;
  /** Signals the pid. Never throws: a process that ended between the proof and the signal is simply not there. */
  signal(pid: number, signal: 'SIGTERM' | 'SIGKILL'): void;
}

export interface HeldChildDeps {
  readonly spawn: SpawnPort;
  readonly clock: Clock;
  readonly files: HeldFiles;
  readonly proof: ProcessProof;
  readonly limits: HeldPipeLimits;
  /** Whether the child's pane (the session its shell lives in) is still there. Total: a tmux that cannot answer has no pane. */
  readonly paneAlive: () => Promise<boolean>;
  /** Ends the child's pane (the session it lives in). Never rejects. */
  readonly endPane: () => Promise<void>;
}

/** How long, once the child ended, its last output may take to arrive before it is let go. */
const DRAIN_BOUND_MS = 2_000;
const DRAIN_STEP_MS = 10;

/**
 * ONE HELD CHILD, as a handle. Its streams are the pipe's two ends, its end is the exit status its shell wrote, and it can be let go
 * (`detach`) without ending it, so the next daemon takes it over. Everything that could tear a message is the pieces': a single
 * writer under a lock, a reader that hands on whole lines and counts only those.
 */
export class HeldChild implements HeldPipe {
  readonly stdout: ReadableStream<Uint8Array>;
  readonly stderr: ReadableStream<Uint8Array>;
  readonly pipes: readonly number[] = [];
  readonly exited: Promise<number | null>;
  readonly #follower: Follower;
  readonly #writer: HeldWriter | undefined;
  #out: ReadableStreamDefaultController<Uint8Array> | undefined;
  #err: ReadableStreamDefaultController<Uint8Array> | undefined;
  #resolve!: (status: number | null) => void;
  readonly #cancelWatch: () => void;
  #ended = false;

  /**
   * `live` is a child that has not ended: it gets a writer and a follower that keeps following. One that ended before this daemon
   * looked is only read to its end, so a restart loses none of what it said last.
   */
  constructor(
    private readonly deps: HeldChildDeps,
    private readonly ferret: FerretId,
    readonly pid: number,
    private readonly start: number | undefined,
    offset: number,
    live: boolean,
  ) {
    this.stdout = new ReadableStream<Uint8Array>({
      start: controller => {
        this.#out = controller;
      },
    });
    this.stderr = new ReadableStream<Uint8Array>({
      start: controller => {
        this.#err = controller;
      },
    });
    this.exited = new Promise<number | null>(resolve => {
      this.#resolve = resolve;
    });
    this.#follower = new Follower(
      deps.spawn,
      deps.files.path(ferret, HELD_FILES.output),
      offset,
      live,
      deps.limits.maxLineBytes,
      {
        lines: bytes => {
          this.#writer?.settle();
          this.#out?.enqueue(bytes);
        },
        // A child writing a line this long is not speaking our protocol: it is ended, and its exit is unknown.
        tooLong: () => {
          this.kill('SIGKILL');
          void this.#end(null);
        },
      },
    );
    if (live) {
      this.#writer = new HeldWriter(
        deps.spawn,
        deps.files.path(ferret, HELD_FILES.lock),
        deps.files.path(ferret, HELD_FILES.input),
        {
          maxBytes: deps.limits.maxOutboxBytes,
          maxMessages: deps.limits.maxOutboxMessages,
          maxMessageBytes: deps.limits.maxMessageBytes,
        },
      );
    }
    this.#cancelWatch = deps.clock.every(milliseconds(deps.limits.watchEveryMs), () => void this.#look());
    void this.#look();
  }

  offset(): number {
    return this.#follower.offset;
  }

  /** Never waits. Throws when the child is gone, the writer is gone, or the outbox is full. */
  write(chunk: string | Uint8Array): void {
    if (this.#ended || this.#writer === undefined) throw new WriterRefused('gone');
    this.#writer.send(chunk);
  }

  kill(signal?: string): void {
    void this.#signalChild(signal === 'SIGKILL' ? 'SIGKILL' : 'SIGTERM');
  }

  closePipes(): void {
    // no extra pipes
  }

  detach(): void {
    this.#cancelWatch();
    this.#follower.stop();
    this.#writer?.close();
    this.#closeStreams();
  }

  async stop(): Promise<void> {
    if (!this.#ended) {
      await this.#signalChild('SIGTERM');
      const gentle = await this.#within(this.exited, this.deps.limits.stopGraceMs);
      if (!gentle) {
        await this.#signalChild('SIGKILL');
        // The shell writes the status once it has collected the child: its pane is ended only after that.
        await this.#within(this.exited, this.deps.limits.stopGraceMs);
      }
    }
    await this.deps.endPane();
    this.detach();
  }

  async #signalChild(signal: 'SIGTERM' | 'SIGKILL'): Promise<void> {
    if (this.#ended || this.start === undefined) return;
    // Re-proved at the moment of signalling: a pid is reused once its process ends, and another process must never be hit.
    if ((await this.deps.proof.startOf(this.pid)) !== this.start) return;
    this.deps.proof.signal(this.pid, signal);
  }

  async #within(promise: Promise<unknown>, ms: number): Promise<boolean> {
    const stop = new AbortController();
    const timed = this.deps.clock.sleep(milliseconds(ms), stop.signal).then(
      () => false,
      () => false,
    );
    const done = await Promise.race([promise.then(() => true), timed]);
    stop.abort();
    return done;
  }

  async #look(): Promise<void> {
    if (this.#ended) return;
    const status = await this.deps.files.number(this.ferret, HELD_FILES.exit);
    if (status !== undefined) return await this.#end(status);
    if (this.start !== undefined && (await this.deps.proof.startOf(this.pid)) === this.start) return;
    // The child is gone. Its shell writes the status the moment it has collected it, so while the pane lives the status is coming.
    if (await this.deps.paneAlive()) return;
    // The pane is gone too: whatever the shell wrote, it wrote before it ended.
    const late = await this.deps.files.number(this.ferret, HELD_FILES.exit);
    await this.#end(late ?? null);
  }

  async #end(status: number | null): Promise<void> {
    if (this.#ended) return;
    this.#ended = true;
    this.#cancelWatch();
    await this.#drained();
    this.#follower.stop();
    this.#writer?.close();
    this.#closeStreams();
    this.#resolve(status);
  }

  /** Waits until the last whole line the child wrote has been handed on, for at most a short bound. */
  async #drained(): Promise<void> {
    for (let waited = 0; waited < DRAIN_BOUND_MS; waited += DRAIN_STEP_MS) {
      const size = await this.deps.files.outputSize(this.ferret);
      if (size === undefined || size <= this.#follower.offset + this.#follower.held) return;
      await this.deps.clock.sleep(milliseconds(DRAIN_STEP_MS));
    }
  }

  #closeStreams(): void {
    for (const controller of [this.#out, this.#err]) {
      try {
        controller?.close();
      } catch {
        // already closed
      }
    }
  }
}
