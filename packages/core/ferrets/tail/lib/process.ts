/**
 * The Tail host as a PROCESS composes it: the tail log over the process's own database, the translators the plugins'
 * `tail` halves supply, and the host that serves them on the bus (`host.ts`). This is only the wiring; what the process
 * opens (its database, its transcript reader) is handed in, so a test drives it with doubles and the real adapters stay
 * in `hosted.ts`, the program's entry.
 */
import type { Clock } from '@ferretry/kernel/contract';
import type { FerretTailImplementation } from '../../contract/index.ts';
import type { Masker } from '../../daemon/lib/tail/conversation.ts';
import { createTailLogReader } from '../../daemon/lib/tail-log/reader.ts';
import { createTailLogRetention } from '../../daemon/lib/tail-log/retention.ts';
import { createTailLogWriter } from '../../daemon/lib/tail-log/writer.ts';
import type { RegistersWire } from './api.ts';
import { createTailHost, type TailHost, type TailHostDeps } from './host.ts';
import type { TranscriptFiles } from './taps.ts';

/** One plugin's `tail` half; a half that is only a service has no translator. */
type TailHalf = Omit<FerretTailImplementation, 'translator'> & Partial<Pick<FerretTailImplementation, 'translator'>>;

export interface TailProcessDeps {
  /** The process's own database, already opened with `TAIL_LOG_SCHEMA`. */
  readonly db: Parameters<typeof createTailLogWriter>[0]['db'] &
    Parameters<typeof createTailLogReader>[0] &
    Parameters<typeof createTailLogRetention>[0]['db'];
  readonly clock: Clock;
  /** Names this start of the process (a new one means the registers the daemon holds are stale). */
  readonly boot: string;
  readonly files: TranscriptFiles;
  /** Every plugin's `tail` half: the host knows a harness when one of them translates it. A half that is only a service has no translator. */
  readonly halves: readonly TailHalf[];
  /** Masks for the host. One that is also a supply (`forFerret`, `ready`) gates what is served until masks are available. */
  readonly masker: Masker;
  /** Opens one ferret's database read-only (the worker thread's client): absent, a ferret whose file is a database is refused. */
  readonly rows?: TailHostDeps['rows'] extends infer R ? (R extends { source: infer S } ? S : never) : never;
  /** One turn-taker for all taps (`TapDeps.turn`). */
  readonly turn?: TailHostDeps['turn'];
  readonly emit: (event: RegistersWire) => void;
  readonly send: TailHostDeps['send'];
}

export function createTailProcess(deps: TailProcessDeps): TailHost {
  // A file that names its format is read by the half that declares it; a harness's own transcript by that harness's half.
  const halfOf = (harness: string, format: string | undefined): TailHalf | undefined => {
    const found = deps.halves.find(half =>
      format === undefined ? half.format === undefined && half.translator?.harness === harness : half.format === format,
    );
    // A format that is not this harness's to use is read as the one its half names instead: asked at every attach and restore.
    return found?.onlyFor === undefined || found.onlyFor.harness(harness)
      ? found
      : halfOf(harness, found.onlyFor.otherwise);
  };
  const writer = createTailLogWriter({ db: deps.db, clock: deps.clock });
  const host = createTailHost({
    boot: deps.boot,
    clock: deps.clock,
    writer,
    reader: createTailLogReader(deps.db),
    retention: createTailLogRetention({ db: deps.db, clock: deps.clock }),
    files: deps.files,
    translators: (harness, format) => halfOf(harness, format)?.translator,
    readerFormat: (harness, format) => halfOf(harness, format)?.format,
    channelsOf: (harness, format) => halfOf(harness, format)?.channels ?? [],
    ...(deps.rows === undefined
      ? {}
      : {
          rows: {
            of: (harness: string, format: string | undefined) => halfOf(harness, format)?.rows,
            source: deps.rows,
          },
        }),
    masker: deps.masker,
    turn: deps.turn,
    emit: deps.emit,
    send: deps.send,
  });
  return {
    ...host,
    stop: async () => {
      await host.stop();
      await writer.stop();
    },
  };
}
