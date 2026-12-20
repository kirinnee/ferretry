import type { CursorStep } from './line-cursor.ts';

/**
 * Reads a child's stream to its end and throws every byte away. A pipe nobody reads fills (64 KiB) and blocks the child that writes
 * it, so a stream whose text is never kept (stderr can carry a token) is still drained. A stream that breaks is the child's end.
 */
export async function drain(stream: ReadableStream<Uint8Array>): Promise<void> {
  const reader = stream.getReader();
  try {
    for (;;) if ((await reader.read()).done) return;
  } catch {
    // a broken pipe is the child's end
  } finally {
    reader.releaseLock();
  }
}

/** The part of a {@link import('./line-cursor.ts').LineCursor} the pump uses: pieces in, whole lines out. */
export interface Cutter {
  push(piece: Uint8Array): CursorStep;
}

export interface PumpEvents {
  lines(bytes: Uint8Array, offset: number): void;
  tooLong(): void;
}

/** Reads `stream` to its end (or until `stopped` says so), handing on whole lines only. A broken stream is its end. */
export async function pumpLines(
  stream: ReadableStream<Uint8Array>,
  cutter: Cutter,
  events: PumpEvents,
  stopped: () => boolean,
): Promise<void> {
  const reader = stream.getReader();
  try {
    for (;;) {
      const read = await reader.read();
      if (read.done || stopped()) return;
      const step = cutter.push(read.value);
      if (step.bytes.byteLength > 0) events.lines(step.bytes, step.offset);
      if (step.tooLong) events.tooLong();
    }
  } catch {
    // a broken pipe is the reader's end
  } finally {
    reader.releaseLock();
  }
}
