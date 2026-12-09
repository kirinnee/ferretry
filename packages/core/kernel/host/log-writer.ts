/**
 * The daemon log sink: lines are buffered in memory and written asynchronously, so a slow disk never holds the loop.
 * The buffer is bounded: when it is full the OLDEST lines are dropped, and the drops are counted and written as one
 * `N lines dropped` line ahead of the lines that were kept. Only ONE write is ever in flight, and lines logged meanwhile stay in the bounded buffer, so a stuck disk cannot grow memory.
 */
import { appendFileSync } from 'node:fs';
import { appendFile } from 'node:fs/promises';

/** The most a buffer holds between two flushes: a crash or exit loses at most this much. */
export const LOG_BUFFER_BYTES = 64 * 1024;
/** How long a line waits for company before it is written. */
const FLUSH_INTERVAL_MS = 200;

export interface LogWriterOptions {
  /** The one write seam: appends `text` to the destination. Its rejection is swallowed, since logging must never stop the daemon. */
  readonly write: (text: string) => Promise<void>;
  readonly flushIntervalMs?: number;
  readonly capBytes?: number;
}

export interface LogWriter {
  /** Buffers one line; never blocks and never writes synchronously. */
  readonly append: (line: string) => void;
  /** Writes everything buffered, in order, and resolves once that write has finished. */
  flush(): Promise<void>;
  /** Hands the buffered text (dropped-count line included) to a SYNCHRONOUS appender and empties the buffer; for the process exit handler only. */
  drainSync(appendSync: (text: string) => void): void;
}

export function createLogWriter(options: LogWriterOptions): LogWriter {
  const cap = options.capBytes ?? LOG_BUFFER_BYTES;
  const interval = options.flushIntervalMs ?? FLUSH_INTERVAL_MS;
  let lines: string[] = [];
  let bytes = 0;
  let dropped = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** The ONE batch outside the buffer: while it runs, new lines stay buffered (and drop the oldest) instead of queueing. */
  let writing: Promise<void> | undefined;

  const arm = (): void => {
    timer ??= setTimeout(() => void drain(), interval);
    timer.unref?.();
  };

  /** Takes everything buffered, as the text to write (the dropped-count line first), and empties the buffer. */
  const take = (): string => {
    const text = (dropped > 0 ? `${dropped} lines dropped (log buffer full)\n` : '') + lines.join('');
    lines = [];
    bytes = 0;
    dropped = 0;
    return text;
  };

  const drain = (): Promise<void> => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    if (writing !== undefined) return writing.then(() => drain()); // keep buffering (and dropping) meanwhile
    const text = take();
    if (text === '') return Promise.resolve();
    writing = (async () => options.write(text))()
      .catch(() => undefined)
      .finally(() => {
        writing = undefined;
        if (lines.length > 0 || dropped > 0) arm();
      });
    return writing;
  };

  return {
    append: line => {
      const size = Buffer.byteLength(line);
      lines.push(line);
      bytes += size;
      while (bytes > cap && lines.length > 0) {
        const old = lines.shift() ?? '';
        bytes -= Buffer.byteLength(old);
        dropped++;
      }
      arm();
    },
    flush: drain,
    drainSync: appendSync => {
      const text = take();
      if (text !== '') appendSync(text);
    },
  };
}

/** The daemon's log file, appended to with the same `0600` mode the synchronous sink used. */
export function fileLogWriter(path: string, options: Omit<LogWriterOptions, 'write'> = {}): LogWriter {
  return createLogWriter({ ...options, write: text => appendFile(path, text, { mode: 0o600 }) });
}

/**
 * Writes the lines still buffered once, synchronously, when the process exits: Bun runs `exit` handlers on an uncaught
 * throw, an unhandled rejection, `process.exit(n)` and a natural end with `exitCode` set, so a refused boot, a failed
 * stop and a crash keep their last lines. The batch a write already holds is the OS's; at most one ≤ 64 KiB batch is at risk.
 */
export function drainOnExit(writer: LogWriter, path: string, proc: Pick<NodeJS.Process, 'on'> = process): void {
  proc.on('exit', () =>
    writer.drainSync(text => {
      try {
        appendFileSync(path, text, { mode: 0o600 });
      } catch {
        // The process is already leaving; there is nowhere left to report a log that cannot be written.
      }
    }),
  );
}
