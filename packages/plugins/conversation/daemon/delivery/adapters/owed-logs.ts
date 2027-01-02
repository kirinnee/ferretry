import type { FerretId, StateFileDef, StatePort } from '@ferretry/kernel/contract';
import { OUTBOX_STATE, QUEUE_STATE } from '../../../contract/index.ts';
import type { OwedReplies } from '../../../contract/port.ts';
import { OwedFold } from '../lib/owed.ts';

/** One bite of a log: small enough that parsing it is no pause for anybody else in the daemon. */
const BITE_BYTES = 256 * 1024;
/** How far back each log is read. A ferret that says more than this is told from when on it holds. */
const BACK_BYTES = 4 * 1024 * 1024;

/** Whom a ferret may owe a word, out of its queue's log and what it sent, a bite at a time from {@link BACK_BYTES} before their ends. */
export class OwedLogs {
  constructor(private readonly state: Pick<StatePort, 'range' | 'version'>) {}

  /** Feeds every line of the log's end to `take`; the instant of the first line read, when the log begins before it. */
  async #read(file: StateFileDef, ferret: FerretId, take: (line: unknown) => void): Promise<string | undefined> {
    const size = (await this.state.version(file, ferret))?.size ?? 0;
    let offset = Math.max(0, size - BACK_BYTES);
    const cut = offset > 0;
    let first: string | undefined;
    while (offset < size) {
      const bite = await this.state.range<unknown>(file as StateFileDef<string, unknown>, {
        offset,
        length: BITE_BYTES,
        name: ferret,
      });
      if (bite === undefined) break;
      for (const { value } of bite.lines) {
        const at = (value as { readonly at?: unknown } | null)?.at;
        if (first === undefined && typeof at === 'string') first = at;
        take(value);
      }
      // A line longer than a bite: step over the bite, or this would never end.
      offset = bite.next > offset ? bite.next : offset + BITE_BYTES;
      if (bite.end) break;
    }
    return cut ? first : undefined;
  }

  async owed(ferret: FerretId, done: Readonly<Record<string, string>> = {}): Promise<OwedReplies> {
    const fold = new OwedFold(done);
    const queued = await this.#read(QUEUE_STATE, ferret, line => fold.queued(line));
    await this.#read(OUTBOX_STATE, ferret, line => fold.sent(line));
    return { owed: fold.owed(), ...(queued === undefined ? {} : { since: queued }) };
  }
}
