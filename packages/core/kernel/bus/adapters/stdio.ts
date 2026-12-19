import type { Cancel } from '../../contract/ports/clock.ts';
import type { ByteLink } from '../lib/framed.ts';

/** The part of a Node-style readable the bus uses (a child's `stdout`, a process's own `stdin`). */
export interface ReadableLike {
  on(event: 'data', listener: (chunk: Uint8Array) => void): unknown;
  on(event: 'close' | 'end' | 'error', listener: () => void): unknown;
  off(event: 'data', listener: (chunk: Uint8Array) => void): unknown;
  off(event: 'close' | 'end', listener: () => void): unknown;
}

/** The part of a Node-style writable the bus uses (a child's `stdin`, a process's own `stdout`). */
export interface WritableLike {
  /** `false` means "above the high-water mark: wait for `drain`". The chunk is still taken. */
  write(chunk: Uint8Array): boolean;
  on(event: 'drain' | 'close' | 'error', listener: () => void): unknown;
  off(event: 'drain' | 'close', listener: () => void): unknown;
  end(): unknown;
}

/**
 * A pair of stdio pipes as a byte link. A Node writable takes a chunk even when it answers `false`, so a write is
 * whole and, once it answered `false`, the link takes nothing more until `drain`. Errors remain handled for the
 * streams' whole lifetime: a pending write can still emit EPIPE after the transport has cancelled its listeners.
 */
export function stdioLink(input: ReadableLike, output: WritableLike): ByteLink {
  const closers = new Set<() => void>();
  let closed = false;
  let blocked = false;
  const unblock = (): void => {
    blocked = false;
  };
  const finish = (): void => {
    if (closed) return;
    closed = true;
    output.off('drain', unblock);
    input.off('close', finish);
    input.off('end', finish);
    output.off('close', finish);
    const listeners = [...closers];
    closers.clear();
    for (const listener of listeners) listener();
    try {
      output.end();
    } catch {
      // A synchronous flush failure is the same close; both error handlers stay attached for late failures.
    }
  };
  input.on('error', finish);
  output.on('error', finish);
  input.on('close', finish);
  input.on('end', finish);
  output.on('close', finish);
  output.on('drain', unblock);
  return {
    write(bytes) {
      if (closed || blocked) return 0;
      try {
        blocked = !output.write(bytes);
        return bytes.length;
      } catch {
        finish();
        return 0;
      }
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
      closers.add(listener);
      // A pipe may fail between spawn and transport construction. Deliver that close after its constructor returns.
      if (closed)
        queueMicrotask(() => {
          if (closers.delete(listener)) listener();
        });
      return () => closers.delete(listener);
    },
    close: finish,
  };
}
