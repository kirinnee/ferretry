import type { StatePort } from '@ferretry/kernel/contract';
import { LOGINS_QUOTA_HISTORY, type QuotaHistoryState } from '../../../contract/index.ts';

/**
 * Logins' own durable record of each login's week readings, in `state/logins/quota-history.json` (the kernel's private, atomic
 * file). Login ids, instants and percentages only. A document that is missing or damaged reads as none held: the bars start
 * afresh, which only ever draws less, never wrong. A write that fails throws, so the next pass tries it again.
 */
export class StateQuotaHistory {
  constructor(private readonly state: Pick<StatePort, 'read' | 'write'>) {}

  async read(): Promise<QuotaHistoryState> {
    const read = await this.state.read(LOGINS_QUOTA_HISTORY).catch(() => undefined);
    return read === undefined || !read.ok || read.value === undefined ? { format: 1, logins: {} } : read.value;
  }

  async write(history: QuotaHistoryState): Promise<void> {
    const written = await this.state.write(LOGINS_QUOTA_HISTORY, history);
    if (!written.ok) throw new Error('the quota history could not be written');
  }
}
