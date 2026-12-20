import type { ChildHandle, SpawnPort } from '@ferretry/kernel/contract';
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
                this.#outbox.drain(Number(word));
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
    const size = typeof chunk === 'string' ? new TextEncoder().encode(chunk).length : chunk.length;
    if (size === 0) return;
    const offered = this.#outbox.offer(size);
    if (offered !== 'accepted') throw new WriterRefused(offered);
    try {
      this.#child.write(chunk);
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
    this.#resolve(false);
    this.#child.kill('SIGTERM');
  }
}
