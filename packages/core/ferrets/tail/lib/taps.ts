/**
 * A TAP reads one ferret's transcript FILE and hands what it finds to that ferret's tail. It lives in the Tail host, not in
 * the daemon, because a transcript on another machine can only be read there (plan §8 Q3). Nothing here knows a harness: the
 * bytes go to the runtime, whose translator knows the format.
 *
 *   - One pass at a time per tap, and at most ONE more waiting: a burst of file events is one re-read, never a queue (S4: the
 *     hot case writes 40 lines/s; one pass ingests everything written since the last).
 *   - The read starts at the RUNTIME's position, never the tap's own count. An ingest that outlived its deadline may still
 *     have saved its progress, and the tap must not read those bytes twice.
 *   - A file shorter than that position was written over from the start: it is read from 0, and the translator says
 *     `source-rotated` because the offset it holds no longer matches.
 *   - A line longer than the chunk is read again with a larger chunk, up to {@link MAX_LINE_BYTES}; past that the tap says it is
 *     `stuck` rather than skip bytes silently.
 */
import type { Cancel } from '@ferretry/kernel/contract';
import type { Result } from '@ferretry/std';
import type { IngestFailure, TailRuntime } from '../../daemon/lib/tail/runtime.ts';

/** The first read of a pass. The host's log answers 256 KiB at most, and a batch is 64 records or 1 MiB (S4, M). */
export const READ_CHUNK_BYTES = 256 * 1024;
/** The longest transcript line the tap will assemble (a tool result can be megabytes). */
export const MAX_LINE_BYTES = 16 * 1024 * 1024;

export interface TranscriptRead {
  readonly bytes: Uint8Array;
  /** The file's size when it was read. */
  readonly size: number;
}

/** Reading a transcript, and being told it changed. The adapter fences the path; the tap never sees a directory. */
export interface TranscriptFiles {
  read(file: string, from: number, max: number): Promise<Result<TranscriptRead, 'missing' | 'unreadable'>>;
  /** `wake` is called when the file may have grown. It is a hint: the sweep covers a missed one. */
  watch(file: string, wake: () => void): Cancel;
}

type TapState = 'idle' | 'missing' | 'waiting' | 'stuck';

export interface Tap {
  /** Something may have been written: read it. */
  poke(): void;
  /** The ferret writes another file now (a new session, a rollout). It is read from its start. */
  follow(file: string): void;
  state(): TapState;
  /** Resolves when no pass is running or waiting. */
  settled(): Promise<void>;
  stop(): void;
}

export interface TapDeps {
  readonly file: string;
  readonly files: TranscriptFiles;
  readonly runtime: Pick<TailRuntime<never>, 'ingest' | 'position'>;
  /** An ingest finished, whatever it answered: rows may be committed, so the window takes them. */
  readonly onIngest: () => void;
}

export function createTap(deps: TapDeps): Tap {
  let file = deps.file;
  let state: TapState = 'idle';
  let running: Promise<void> | undefined;
  let again = false;
  let stopped = false;
  /** Where the next read starts when it is not the runtime's position: a new file, or one written over. */
  let fromHere: number | undefined;
  let unwatch: Cancel = deps.files.watch(file, () => poke());

  const failed = (error: IngestFailure): TapState => (error.kind === 'translator' ? 'stuck' : 'waiting');

  const pass = async (): Promise<void> => {
    let chunk = READ_CHUNK_BYTES;
    while (!stopped) {
      const from = fromHere ?? deps.runtime.position();
      const read = await deps.files.read(file, from, chunk);
      if (!read.ok) {
        state = read.error === 'missing' ? 'missing' : 'stuck';
        return;
      }
      if (read.value.size < from) {
        fromHere = 0;
        continue;
      }
      const { bytes } = read.value;
      if (bytes.length === 0) {
        state = 'idle';
        return;
      }
      const before = deps.runtime.position();
      const result = await deps.runtime.ingest({ input: { source: 'transcript', bytes, from, file } });
      deps.onIngest();
      // An ingest that timed out may still have saved its progress: once the runtime has moved, its position rules again.
      if (result.ok || deps.runtime.position() !== before) fromHere = undefined;
      if (!result.ok) {
        state = failed(result.error);
        return;
      }
      if (result.value.offset === from) {
        // Not one whole line in what was read: a partial last line waits for its newline; a line longer than the chunk grows it.
        if (bytes.length < chunk) {
          state = 'idle';
          return;
        }
        if (chunk >= MAX_LINE_BYTES) {
          state = 'stuck';
          return;
        }
        chunk *= 2;
      }
    }
  };

  function poke(): void {
    if (stopped) return;
    if (running !== undefined) {
      again = true;
      return;
    }
    running = (async () => {
      do {
        again = false;
        await pass();
      } while (again && !stopped);
    })().finally(() => {
      running = undefined;
    });
  }

  return {
    poke,
    follow: next => {
      if (next === file) return;
      unwatch();
      file = next;
      fromHere = 0;
      state = 'idle';
      unwatch = deps.files.watch(file, () => poke());
      poke();
    },
    state: () => state,
    settled: async () => {
      while (running !== undefined) await running;
    },
    stop: () => {
      stopped = true;
      unwatch();
    },
  };
}
