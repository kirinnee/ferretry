import type { ByteLink } from '../contract/index.ts';

/** One session `data` frame carries at most this many bytes (the session's own cap is 64 KiB). */
const CHUNK_BYTES = 32 * 1024;
/**
 * Past this many bytes waiting in the session for credit, the pipe takes no more (`write` answers 0). The session's own queue has
 * no cap, so this is the cap: what the pipe's writers hold back waits in THEIR outbox, which is bounded and ends the link when it
 * is full (`OUTBOX_MAX_BYTES`), never in the shared queue where it would also delay every other lane.
 */
export const HIGH_WATER_BYTES = 256 * 1024;
/**
 * Both, while a live terminal is open on the link. The session has up to 32 records on their way whatever their size, and what a terminal
 * prints comes after all of them: with big ones it stands still for a minute over a slow link. The price is speed over a long one.
 */
export const SMALL_CHUNK_BYTES = 3 * 1024;
export const SMALL_WATER_BYTES = 16 * 1024;
/** How long a refused writer waits before it is told to try again (the session does not say when credit returns). */
export const RETRY_MS = 25;

export interface LinkPipePorts {
  /** Hands one piece to the session. */
  readonly send: (bytes: Uint8Array) => void;
  /** Leaves the session on purpose. */
  readonly leave: () => void;
  /** Bytes the session has accepted and not yet sent (waiting for credit). */
  readonly queued: () => number;
  /** Runs `run` after `delayMs`; the returned function cancels it. */
  readonly after: (delayMs: number, run: () => void) => () => void;
}

/**
 * A link's bytes as a {@link ByteLink}: what the daemon sends is `feed`, what this side writes goes up in frames the session can
 * carry, and `end` tells the pipe's users the link is over. Sending is the session's own queue, which holds what the carrier has
 * not taken yet; the pipe stops taking bytes while that queue is over {@link HIGH_WATER_BYTES} and says when to try again.
 */
export function linkPipe(ports: LinkPipePorts) {
  const data = new Set<(chunk: Uint8Array) => void>();
  const writable = new Set<() => void>();
  const closed = new Set<() => void>();
  let retry: (() => void) | undefined;
  let over = false;
  let [chunkBytes, waterBytes] = [CHUNK_BYTES, HIGH_WATER_BYTES];
  const later = (): number => {
    retry ??= ports.after(RETRY_MS, () => {
      retry = undefined;
      for (const listener of [...writable]) listener();
    });
    return 0;
  };
  const pipe: ByteLink = {
    bufferedBytes: () => (over ? Number.POSITIVE_INFINITY : ports.queued()),
    write: bytes => {
      if (over || bytes.length === 0) return 0;
      if (ports.queued() >= waterBytes) return later();
      const chunk = bytes.subarray(0, chunkBytes);
      ports.send(chunk);
      return chunk.length;
    },
    onData: listener => {
      data.add(listener);
      return () => data.delete(listener);
    },
    onWritable: listener => {
      writable.add(listener);
      return () => writable.delete(listener);
    },
    onClose: listener => {
      closed.add(listener);
      return () => closed.delete(listener);
    },
    close: () => {
      if (!over) ports.leave();
    },
  };
  return {
    pipe,
    /** Little at a time from now on, for every lane; or as before. */
    small: (on: boolean) => {
      [chunkBytes, waterBytes] = on ? [SMALL_CHUNK_BYTES, SMALL_WATER_BYTES] : [CHUNK_BYTES, HIGH_WATER_BYTES];
    },
    feed: (bytes: Uint8Array) => {
      if (!over) for (const listener of [...data]) listener(bytes);
    },
    end: () => {
      if (over) return;
      over = true;
      retry?.();
      for (const listener of [...closed]) listener();
    },
  };
}

export type LinkPipe = ReturnType<typeof linkPipe>;
