/**
 * The idempotency keys of the messages a board write sends to ferrets. Each is also the outbox effect's id, so the
 * receiver (the messenger: "the same key twice is ONE message") and the outbox agree on one name for one send.
 */

/** One reopen: the task and the history event that reopened it. */
export const reopenEffectId = (task: string, seq: number): string => `board-reopen-${task}-${seq}`;

/** One done message: every task in it and the history event that closed each. */
export const doneEffectId = (closed: readonly { readonly task: string; readonly seq: number }[]): string =>
  `board-done-${closed.map(({ task, seq }) => `${task}-${seq}`).join('+')}`;
