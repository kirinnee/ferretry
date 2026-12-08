/**
 * The daemon log sink: lines are buffered in memory and written asynchronously, so a slow disk never holds the loop.
 * The buffer is bounded: when it is full the OLDEST lines are dropped, and the drops are counted and written as one
 * `N lines dropped` line ahead of the lines that were kept. Writes never overlap, so the file keeps its order.
 */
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
}

export function createLogWriter(options: LogWriterOptions): LogWriter {
  const cap = options.capBytes ?? LOG_BUFFER_BYTES;
  const interval = options.flushIntervalMs ?? FLUSH_INTERVAL_MS;
  let lines: string[] = [];
  let bytes = 0;
  let dropped = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let chain: Promise<void> = Promise.resolve();

  const flush = (): Promise<void> => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    const batch = lines;
    const lost = dropped;
    lines = [];
    bytes = 0;
    dropped = 0;
    const text = (lost > 0 ? `${lost} lines dropped (log buffer full)\n` : '') + batch.join('');
    if (text === '') return chain;
    chain = chain.then(() => options.write(text).catch(() => undefined));
    return chain;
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
      timer ??= setTimeout(() => void flush(), interval);
      timer.unref?.();
    },
    flush,
  };
}

/** The daemon's log file, appended to with the same `0600` mode the synchronous sink used. */
export function fileLogWriter(path: string, options: Omit<LogWriterOptions, 'write'> = {}): LogWriter {
  return createLogWriter({ ...options, write: text => appendFile(path, text, { mode: 0o600 }) });
}
