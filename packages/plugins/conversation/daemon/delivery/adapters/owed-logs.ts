import { type FerretId, MAX_STATE_RANGE_BYTES, type StatePort } from '@ferretry/kernel/contract';
import { OUTBOX_STATE } from '../../../contract/index.ts';
import type { OwedReplies } from '../../../contract/port.ts';
import { OwedFold } from '../lib/owed.ts';
import type { QueuedMessage } from '@ferretry/core-mailbox/contract';

/** One bite of the log: small enough that parsing it is no pause for anybody else in the daemon. */
const BITE_BYTES = 256 * 1024;
/** How far back the log of what a ferret sent is read. One that said more than this is told from when on it holds. */
export const SENT_READ_BYTES = 4 * 1024 * 1024;

/** Whom a ferret may owe a word: the letters its queue holds against the log of what it sent, read a bite at a time from {@link SENT_READ_BYTES} before its end. */
export class OwedLogs {
  constructor(
    private readonly state: Pick<StatePort, 'range' | 'version'>,
    private readonly letters: (ferret: FerretId) => Promise<readonly QueuedMessage[]>,
  ) {}

  async owed(ferret: FerretId, done?: Readonly<Record<string, string>>): Promise<OwedReplies> {
    // The letters first: a word sent meanwhile answers one of them and is then read behind it.
    const messages = await this.letters(ferret);
    const fold = new OwedFold();
    const size = (await this.state.version(OUTBOX_STATE, ferret))?.size ?? 0;
    const from = Math.max(0, size - SENT_READ_BYTES);
    let first: string | undefined;
    let offset = from;
    let length = BITE_BYTES;
    while (offset < size) {
      const bite = await this.state.range(OUTBOX_STATE, { offset, length, name: ferret });
      if (bite === undefined) break;
      for (const { value } of bite.lines) {
        const at = fold.sent(value);
        first ??= at;
      }
      if (bite.end) break;
      // Not one whole line fitted: a long message, which the largest window always holds.
      if (bite.next > offset) [offset, length] = [bite.next, BITE_BYTES];
      else if (length < MAX_STATE_RANGE_BYTES) length = MAX_STATE_RANGE_BYTES;
      else break;
    }
    const since = from === 0 ? undefined : first;
    return { owed: fold.owed(messages, done, since), ...(since === undefined ? {} : { since }) };
  }
}
