import type { ByteLink } from '../contract/index.ts';

/** One session `data` frame carries at most this many bytes (the session's own cap is 64 KiB). */
const CHUNK_BYTES = 32 * 1024;

/**
 * A link's bytes as a {@link ByteLink}: what the daemon sends is `feed`, what this side writes goes up in frames the session can
 * carry, and `end` tells the pipe's users the link is over. Sending is the session's own queue; it takes everything.
 */
export function linkPipe(send: (bytes: Uint8Array) => void, leave: () => void) {
  const data = new Set<(chunk: Uint8Array) => void>();
  const closed = new Set<() => void>();
  let over = false;
  const pipe: ByteLink = {
    write: bytes => {
      if (over) return 0;
      for (let at = 0; at < bytes.length; at += CHUNK_BYTES) send(bytes.subarray(at, at + CHUNK_BYTES));
      return bytes.length;
    },
    onData: listener => {
      data.add(listener);
      return () => data.delete(listener);
    },
    onWritable: () => () => undefined,
    onClose: listener => {
      closed.add(listener);
      return () => closed.delete(listener);
    },
    close: () => {
      if (!over) leave();
    },
  };
  return {
    pipe,
    feed: (bytes: Uint8Array) => {
      if (!over) for (const listener of [...data]) listener(bytes);
    },
    end: () => {
      if (over) return;
      over = true;
      for (const listener of [...closed]) listener();
    },
  };
}
