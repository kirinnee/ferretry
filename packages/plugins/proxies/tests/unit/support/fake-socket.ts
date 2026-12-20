import { Duplex } from 'node:stream';
import type { Socket } from 'node:net';

/**
 * A socket with no network: bytes the test hands in via {@link FakeSocket.push} come out of `data`, bytes the code under
 * test writes are kept in {@link FakeSocket.written}, and the idle timeout is recorded so a test fires it itself.
 */
export class FakeSocket extends Duplex {
  readonly written: Buffer[] = [];
  noDelay = false;
  timeoutMs: number | undefined;
  onTimeout: (() => void) | undefined;

  override _read(): void {}

  override _write(chunk: Buffer, _encoding: BufferEncoding, done: (error?: Error | null) => void): void {
    this.written.push(Buffer.from(chunk));
    done();
  }

  setTimeout(ms: number, callback?: () => void): this {
    this.timeoutMs = ms;
    this.onTimeout = ms > 0 ? callback : undefined;
    return this;
  }

  setNoDelay(value = true): this {
    this.noDelay = value;
    return this;
  }

  text(): string {
    return Buffer.concat(this.written).toString('latin1');
  }

  asSocket(): Socket {
    return this as unknown as Socket;
  }
}

/** Waits (by turning the event loop, never by time) until `done` holds; names what never happened when it does not. */
export async function until(done: () => boolean, what: string): Promise<void> {
  for (let turn = 0; turn < 1_000; turn += 1) {
    if (done()) return;
    await new Promise<void>(resolve => setImmediate(resolve));
  }
  throw new Error(`never happened: ${what}`);
}
