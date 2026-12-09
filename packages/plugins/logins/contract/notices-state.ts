/**
 * What the "a login ended" notices remember between passes (`state/logins/notices.json`): logins' own record that a
 * notice or reminder was already said, so a dismissed one is never raised again whatever the agenda has since dropped
 * (the agenda keeps only its newest closed items). Names, counters and instants only.
 */
import { defineState } from '@ferretry/kernel/contract';
import { z } from 'zod';

const CounterMap = z.record(z.string(), z.number().int().nonnegative());

export const NoticesStateSchema = z.strictObject({
  format: z.literal(1),
  /** Per login: the highest sign-in counter an "needs signing in again" item was raised for. */
  raised: CounterMap,
  /** Per login: the instant (ms) the last 1-year token reminder was said for (the token's own issue time). */
  tokenReminded: CounterMap,
  /** Per login: the instant (ms) the last subscription reminder was said for (the sign-in time). */
  subscriptionReminded: CounterMap,
});
export type NoticesState = z.infer<typeof NoticesStateSchema>;

export const LOGINS_NOTICES = defineState({
  name: 'notices',
  path: 'notices.json',
  store: 'json',
  format: 1,
  schema: NoticesStateSchema,
});
