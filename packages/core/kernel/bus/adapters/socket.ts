import type { Cancel } from '../../contract/ports/clock.ts';
import type { ByteLink } from '../lib/framed.ts';

/** The part of a Bun socket the bus uses. `write` returns the bytes taken, which may be fewer than given. */
export interface SocketLike {
  write(bytes: Uint8Array): number;
  end(): unknown;
}

/** A socket as a byte link, plus the three feeds the owner of the socket's `handlers` calls (`data`, `drain`, `close`). */
export interface SocketLink extends ByteLink {
  readonly feed: {
    data(chunk: Uint8Array): void;
    drain(): void;
    close(): void;
  };
}

/**
 * A socket (a unix socket or loopback TCP) as a byte link. Bun hands a socket's events to handlers the code that
 * listens or connects registers, so this adapter does not subscribe: it exposes `feed` for those handlers to call.
 * `write` takes what the kernel buffer takes NOW (Bun answers a short count, or a negative number when closed) and
 * the rest waits in the transport's bounded outbox until `drain`.
 */
export function socketLink(socket: SocketLike): SocketLink {
  const data = new Set<(chunk: Uint8Array) => void>();
  const writable = new Set<() => void>();
  const closed = new Set<() => void>();
  const add = <T>(set: Set<T>, listener: T): Cancel => {
    set.add(listener);
    return () => set.delete(listener);
  };
  return {
    write: bytes => Math.max(0, socket.write(bytes)),
    onData: listener => add(data, listener),
    onWritable: listener => add(writable, listener),
    onClose: listener => add(closed, listener),
    close: () => void socket.end(),
    feed: {
      data: chunk => {
        for (const listener of [...data]) listener(chunk);
      },
      drain: () => {
        for (const listener of [...writable]) listener();
      },
      close: () => {
        for (const listener of [...closed]) listener();
      },
    },
  };
}
