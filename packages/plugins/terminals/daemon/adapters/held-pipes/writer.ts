import type { ChildHandle, SpawnPort } from '@ferretry/kernel/contract';
import { Buffer } from 'node:buffer';
import { Outbox, type OutboxLimits } from '../../lib/held-pipes/outbox.ts';
import { LineCursor } from '../../lib/held-pipes/line-cursor.ts';
import { drain, pumpLines } from '../../lib/held-pipes/pump.ts';
import { WRITER_PROGRAM } from './writer-program.ts';

export class WriterRefused extends Error {
  constructor(readonly why: 'gone' | 'busy' | 'too-large' | 'writer-busy') {
    super(`the held pipe's writer refused: ${why}`);
    this.name = 'WriterRefused';
  }
}

/** Nonblocking FIFO worker, exec'd by flock: cancellation kills the lock holder itself, never just a wrapper. */
export class HeldWriter {
  readonly #child: ChildHandle;
  readonly #outbox: Outbox;
  readonly ready: Promise<boolean>;
  #gone = false;
  #ready = false;
  #resolve!: (ready: boolean) => void;
  #queue: { bytes: Uint8Array; sent: number }[] = [];
  #inflight = 0;

  constructor(spawn: SpawnPort, lock: string, pipe: string, limits: OutboxLimits, executable: string) {
    this.#outbox = new Outbox(limits);
    this.ready = new Promise(resolve => {
      this.#resolve = resolve;
    });
    this.#child = spawn.start(
      'flock',
      [
        '--exclusive',
        '--nonblock',
        '--conflict-exit-code',
        '73',
        '--no-fork',
        lock,
        executable,
        '--config=/dev/null',
        '--no-env-file',
        '--cwd=/',
        '--eval',
        WRITER_PROGRAM,
        pipe,
      ],
      { env: { BUN_BE_BUN: '1', BUN_OPTIONS: '', NODE_OPTIONS: '' } },
    );
    void this.#child.exited.then(() => {
      this.#gone = true;
      this.#outbox.doubt();
      this.#resolve(false);
    });
    void drain(this.#child.stderr);
    void pumpLines(
      this.#child.stdout,
      new LineCursor(0, 32),
      {
        lines: bytes => {
          for (const word of new TextDecoder().decode(bytes).trim().split('\n')) {
            if (word === 'ready' && !this.#ready) {
              this.#ready = true;
              this.#resolve(true);
            } else if (this.#ready && /^\d+$/u.test(word)) {
              try {
                const count = Number(word);
                if (count > this.#inflight) throw new Error('invalid drain acknowledgement');
                this.#outbox.drain(count);
                this.#inflight -= count;
                if (this.#inflight === 0) {
                  const head = this.#queue[0];
                  if (head !== undefined && head.sent === head.bytes.length) this.#queue.shift();
                  this.#flush();
                }
              } catch {
                this.close();
              }
            } else this.close();
          }
        },
        tooLong: () => this.close(),
      },
      () => this.#gone,
    );
  }

  send(chunk: string | Uint8Array): void {
    if (this.#gone) throw new WriterRefused('gone');
    if (!this.#ready) throw new WriterRefused('writer-busy');
    const size = typeof chunk === 'string' ? Buffer.byteLength(chunk, 'utf8') : chunk.byteLength;
    if (size === 0) return;
    const offered = this.#outbox.offer(size);
    if (offered !== 'accepted') throw new WriterRefused(offered);
    const bytes = typeof chunk === 'string' ? new TextEncoder().encode(chunk) : chunk.slice();
    this.#queue.push({ bytes, sent: 0 });
    this.#flush();
  }

  /** One atomic pipe-sized chunk, with no second one until this chunk's FIFO drain is acknowledged. */
  #flush(): void {
    if (this.#gone || this.#inflight > 0) return;
    const head = this.#queue[0];
    if (head === undefined) return;
    const piece = head.bytes.subarray(head.sent, head.sent + 4096);
    this.#inflight = piece.length;
    try {
      this.#child.write(piece);
      head.sent += piece.length;
    } catch {
      this.#outbox.doubt();
      this.close();
      throw new WriterRefused('gone');
    }
  }

  close(): void {
    if (this.#gone) return;
    this.#gone = true;
    this.#outbox.doubt();
    this.#queue = [];
    this.#resolve(false);
    this.#child.kill('SIGTERM');
  }
}
