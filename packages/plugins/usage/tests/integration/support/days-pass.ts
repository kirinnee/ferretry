import type { TestHost } from '@ferretry/kernel/testing';
import { instantFromEpochMs } from '@ferretry/std';

const HOUR_MS = 3_600_000;

/**
 * Hours pass on the driven clock. Ferrets' database writes a change two seconds after it, and its worker answers only on real turns of
 * the loop, which a leap does not give: a write that is on its way during the leap is taken for a dead worker, and the next try waits on
 * a clock nobody turns. So those two seconds pass first, and one read through the same worker (it answers in order) proves the write is done.
 */
export const hoursPass = async (h: TestHost, hours: number): Promise<void> => {
  await h.clock.advance(5_000);
  await h.settle();
  await h.retention.due('ferret', 'archive', instantFromEpochMs(0), 1);
  await h.clock.advance(hours * HOUR_MS);
};
