/**
 * The daemon index hears an event once and hands it to each feature that asked: the lists live here, so the index only names
 * them. Listeners run in the order they registered, one at a time; a listener that throws stops the rest (each registered one
 * catches its own failure, as the MCP and spend-cap features do).
 */
import type { BehindEvent } from './mcp-behind.ts';
import type { SpendCapEvent } from './spend-cap-leads.ts';

export type Listener<Event> = (event: Event) => Promise<void>;

/** One empty list per event a feature may listen to (`mcp.ferrets-behind`, `usage.budget-reached`). */
export const wardenListeners = () => ({
  behind: [] as Listener<BehindEvent>[],
  cap: [] as Listener<SpendCapEvent>[],
});

/** The subscriber that gives an event to every listener in `listeners`, in order. */
export const toEach =
  <Event>(listeners: readonly Listener<Event>[]): Listener<Event> =>
  async event => {
    for (const listener of listeners) await listener(event);
  };
