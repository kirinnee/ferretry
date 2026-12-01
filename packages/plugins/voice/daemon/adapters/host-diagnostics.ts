/**
 * WHAT A NATIVE HOST PRINTS ON ITS STDOUT AND STDERR, kept as diagnostics and never read as protocol (the frames travel on
 * their own descriptor). A native library logs to both whenever it likes: partial lines, binary junk, no newline at all.
 * What reaches the daemon's log is BOUNDED: at most {@link MAX_LINES} lines per stream for the life of one host, each cut to
 * {@link MAX_LINE_CHARS} characters with anything that is not printable text replaced, and one line saying output was dropped.
 */
export const MAX_LINES = 40;
export const MAX_LINE_CHARS = 240;

export interface DiagnosticLog {
  info(message: string, fields?: Readonly<Record<string, unknown>>): void;
}

export interface HostDiagnostics {
  /** One chunk of a host's stdout or stderr. */
  push(stream: 'stdout' | 'stderr', chunk: Uint8Array): void;
  /** That stream ended: whatever line was half written is a line. */
  end(stream: 'stdout' | 'stderr'): void;
}

/** Text a log line may hold: control characters (but not the tab) and the replacement character stand for bytes that were not text. */
const isUnprintable = (code: number): boolean =>
  (code < 0x20 && code !== 0x09) || (code >= 0x7f && code <= 0x9f) || code === 0xfffd;

/** The line with every run of unprintable characters replaced by one `?`. */
export function printable(raw: string): string {
  let out = '';
  let lastWasMark = false;
  for (const char of raw) {
    const unprintable = isUnprintable(char.codePointAt(0) ?? 0);
    if (!unprintable) out += char;
    else if (!lastWasMark) out += '?';
    lastWasMark = unprintable;
  }
  return out;
}

export function hostDiagnostics(log: DiagnosticLog | undefined, host: { readonly pid: number }): HostDiagnostics {
  const decoders = { stdout: new TextDecoder(), stderr: new TextDecoder() };
  const partial = { stdout: '', stderr: '' };
  const written = { stdout: 0, stderr: 0 };
  const emit = (stream: 'stdout' | 'stderr', raw: string): void => {
    const line = printable(raw).trim();
    if (line === '' || log === undefined || written[stream] > MAX_LINES) return;
    written[stream] += 1;
    if (written[stream] > MAX_LINES) log.info('speech host output: more not logged', { pid: host.pid, stream });
    else log.info('speech host output', { pid: host.pid, stream, line: line.slice(0, MAX_LINE_CHARS) });
  };
  const take = (stream: 'stdout' | 'stderr', text: string): void => {
    const lines = (partial[stream] + text).split(/\r?\n/u);
    partial[stream] = lines.pop() ?? '';
    for (const line of lines) emit(stream, line);
    // A line with no end in sight is cut where the log would cut it anyway: nothing grows without bound.
    if (partial[stream].length > MAX_LINE_CHARS) {
      emit(stream, partial[stream]);
      partial[stream] = '';
    }
  };
  return {
    push: (stream, chunk) => take(stream, decoders[stream].decode(chunk, { stream: true })),
    end: stream => {
      take(stream, decoders[stream].decode());
      emit(stream, partial[stream]);
      partial[stream] = '';
    },
  };
}
