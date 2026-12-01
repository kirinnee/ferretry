/**
 * WHAT A NATIVE HOST PRINTS ON ITS STDOUT AND STDERR, read so its pipes never fill and NEVER LOGGED AS TEXT. A native library
 * writes whatever it likes there, and some of that is the user's own words (sherpa's Kokoro puts the sentence it could not
 * tokenize in its failure message), which must not reach `logs/fyd.log`. So the log gets how much was printed and nothing of
 * what it said: one record per stream when it ends, with its line and byte counts.
 */
export interface DiagnosticLog {
  info(message: string, fields?: Readonly<Record<string, unknown>>): void;
}

export interface HostDiagnostics {
  /** One chunk of a host's stdout or stderr. */
  push(stream: 'stdout' | 'stderr', chunk: Uint8Array): void;
  /** That stream ended: say how much it carried, if anything. */
  end(stream: 'stdout' | 'stderr'): void;
}

const NEWLINE = 0x0a;

export function hostDiagnostics(log: DiagnosticLog | undefined, host: { readonly pid: number }): HostDiagnostics {
  const bytes = { stdout: 0, stderr: 0 };
  const lines = { stdout: 0, stderr: 0 };
  const open = { stdout: false, stderr: false };
  return {
    push: (stream, chunk) => {
      if (chunk.byteLength === 0) return;
      bytes[stream] += chunk.byteLength;
      for (const byte of chunk) if (byte === NEWLINE) lines[stream] += 1;
      open[stream] = chunk[chunk.byteLength - 1] !== NEWLINE;
    },
    end: stream => {
      if (bytes[stream] === 0 || log === undefined) return;
      log.info('speech host printed on a stream that is not for answers (its text is not logged)', {
        pid: host.pid,
        stream,
        lines: lines[stream] + (open[stream] ? 1 : 0),
        bytes: bytes[stream],
      });
    },
  };
}
