import type { ChildHandle, SpawnPort } from '@ferretry/kernel/contract';
import { Outbox, type OutboxLimits } from '../../lib/held-pipes/outbox.ts';
import { drain } from '../../lib/held-pipes/pump.ts';

/** The most seconds a new writer waits for the previous one's lock (a killed daemon's writer ends the moment its stdin closes). */
const LOCK_WAIT_SECONDS = 2;
/** What a new writer sends first: it ends whatever half line a killed predecessor left in the pipe, so the next message starts clean. */
const FENCE = '\n';

export class WriterRefused extends Error {
  constructor(readonly why: 'gone' | 'busy' | 'too-large') {
    super(`the held pipe's writer refused: ${why}`);
    this.name = 'WriterRefused';
  }
}

/**
 * THE ONE WRITER OF A HELD CHILD'S PIPE. The daemon never writes the pipe itself: a write to a full pipe blocks, and a blocking write
 * on the daemon's loop stalled it 3.7 s (spike S1). The write is a child of ours instead, `flock -x <lock> dd of=<pipe>`: it holds
 * the lock for as long as it lives (the kernel drops it when it dies), so two writers can never interleave a message above the
 * pipe's 4096-byte atomic write (418 of 16,000 messages were torn without it), and what blocks is that process, not the daemon.
 * `dd` writes each piece it reads whole and opens the pipe without creating it (`conv=nocreat`), so a pipe that went missing fails instead of becoming
 * a regular file the child would read as end-of-file at once.
 *
 * A message is handed over whole (`ChildHandle.write`), after the {@link FENCE}. `send` never waits: past the outbox bound it throws.
 */
export class HeldWriter {
  readonly #child: ChildHandle;
  readonly #outbox: Outbox;
  #gone = false;

  constructor(spawn: SpawnPort, lock: string, pipe: string, limits: OutboxLimits) {
    this.#outbox = new Outbox(limits);
    this.#child = spawn.start('flock', [
      '-x',
      '-w',
      String(LOCK_WAIT_SECONDS),
      lock,
      'dd',
      `of=${pipe}`,
      'conv=notrunc,nocreat',
      'bs=65536',
      'status=none',
    ]);
    void this.#child.exited.then(() => {
      this.#gone = true;
    });
    void drain(this.#child.stdout);
    void drain(this.#child.stderr);
    this.#child.write(FENCE);
  }

  /** Hands one whole message to the writer. Throws {@link WriterRefused} instead of waiting. */
  send(chunk: string | Uint8Array): void {
    if (this.#gone) throw new WriterRefused('gone');
    const size = typeof chunk === 'string' ? new TextEncoder().encode(chunk).byteLength : chunk.byteLength;
    const offered = this.#outbox.offer(size);
    if (offered !== 'accepted') throw new WriterRefused(offered);
    // A writer that died since the last look throws here (a broken pipe); the caller reads any throw as "not sent".
    this.#child.write(chunk);
  }

  /** The child answered, so what was handed over before is no longer in doubt. */
  settle(): void {
    this.#outbox.settle();
  }

  /** Ends the writer; the lock goes with it. A message it had not finished is a torn line the next writer's fence ends. */
  close(): void {
    this.#gone = true;
    this.#child.kill('SIGTERM');
  }
}
