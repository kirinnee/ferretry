import type { FyEvent } from '../../../contract/index.ts';

/** The most events one journal page holds (the daemon's own bound on `GET /v1/ferrets/:ferretId/events`). */
export const EVENT_PAGE = 1_000;

/** One page of a ferret's durable journal: what `fy events` needs of the daemon. */
export interface IEventPages {
  /** The events after sequence `after`, at most `limit` (never more than {@link EVENT_PAGE}), masked by the daemon. */
  eventsPage(reference: string, after: number, limit: number): Promise<readonly FyEvent[]>;
}
