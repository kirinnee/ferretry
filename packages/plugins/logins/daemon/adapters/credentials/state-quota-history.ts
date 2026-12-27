import type { StatePort } from '@ferretry/kernel/contract';
import { StoreDamagedError } from '@ferretry/kernel/worker-db';
import { LOGINS_QUOTA_HISTORY, type QuotaHistoryState } from '../../../contract/index.ts';

/** The damage that is only a picture's: a file that does not parse, has the wrong shape or is too old to read. */
const REPLACEABLE = new Set<string>(['unparsable', 'no_format', 'schema', 'too_old']);

/**
 * Logins' own durable record of each login's week readings, in `state/logins/quota-history.json` (the kernel's private, atomic
 * file). Login ids, instants and percentages only. A document that is missing or damaged reads as none held: the bars start
 * afresh, which only ever draws less, never wrong, and the plugin is never taken down for it (`onDamaged: narrower`). A file the
 * code cannot read (broken, wrong shape, too old) holds nothing the next reading will not say again, so the next write REPLACES it;
 * a disk fault, or a file of a newer Ferretry, is passed on and never written over.
 */
export class StateQuotaHistory {
  constructor(private readonly state: Pick<StatePort, 'read' | 'write' | 'remove'>) {}

  async read(): Promise<QuotaHistoryState> {
    const read = await this.state.read(LOGINS_QUOTA_HISTORY).catch(() => undefined);
    return read === undefined || !read.ok || read.value === undefined ? { format: 1, logins: {} } : read.value;
  }

  async write(history: QuotaHistoryState): Promise<void> {
    try {
      await this.state.write(LOGINS_QUOTA_HISTORY, history);
    } catch (cause) {
      if (!(cause instanceof StoreDamagedError) || !REPLACEABLE.has(cause.damage.reason)) throw cause;
      await this.state.remove(LOGINS_QUOTA_HISTORY);
      await this.state.write(LOGINS_QUOTA_HISTORY, history);
    }
  }
}
