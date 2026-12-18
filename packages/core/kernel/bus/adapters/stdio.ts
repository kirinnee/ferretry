import type { Cancel } from '../../contract/ports/clock.ts';
import type { ByteLink } from '../lib/framed.ts';

/** The part of a Node-style readable the bus uses (a child's `stdout`, a process's own `stdin`). */
export interface ReadableLike {
  on(event: 'data', listener: (chunk: Uint8Array) => void): unknown;
  on(event: 'close' | 'end', listener: () => void): unknown;
  off(event: 'data', listener: (chunk: Uint8Array) => void): unknown;
  off(event: 'close' | 'end', listener: () => void): unknown;
}

/** The part of a Node-style writable the bus uses (a child's `stdin`, a process's own `stdout`). */
export interface WritableLike {
  /** `false` means "above the high-water mark: wait for `drain`". The chunk is still taken. */
  write(chunk: Uint8Array): boolean;
  on(event: 'drain' | 'close', listener: () => void): unknown;
  off(event: 'drain' | 'close', listener: () => void): unknown;
  end(): unknown;
}

/**
 * A pair of stdio pipes as a byte link. A Node writable takes a chunk even when it answers `false`, so a write is
 * whole and, once it answered `false`, the link takes nothing more until `drain`: that is the backpressure the
 * transport's outbox is bounded by (S1: never a blocking write).
 */
export function stdioLink(input: ReadableLike, output: WritableLike): ByteLink {
  let blocked = false;
  const unblock = (): void => {
    blocked = false;
  };
  output.on('drain', unblock);
  return {
    write(bytes) {
      if (blocked) return 0;
      blocked = !output.write(bytes);
      return bytes.length;
    },
    onData(listener): Cancel {
      input.on('data', listener);
      return () => input.off('data', listener);
    },
    onWritable(listener): Cancel {
      output.on('drain', listener);
      return () => output.off('drain', listener);
    },
    onClose(listener): Cancel {
      input.on('close', listener);
      input.on('end', listener);
      output.on('close', listener);
      return () => {
        input.off('close', listener);
        input.off('end', listener);
        output.off('close', listener);
      };
    },
    close() {
      output.off('drain', unblock);
      output.end();
    },
  };
}
