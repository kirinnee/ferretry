/**
 * The answers that PROVE Mailbox kept nothing under the id: each is thrown by a send act before any record is made. After every other
 * refusal the message may be with the ferret: one that was typed and not proven is refused too (`send_unconfirmed`).
 * `send_refused` is deliberately absent: Mailbox also answers it for an exception it did not classify, including one
 * raised after the passive receipt was appended (disk sync or close), so it proves nothing and the send stays pending.
 */
const KEPT_NOTHING = new Set(['composer_occupied', 'session_launching', 'not_found', 'invalid']);

export const keptNothing = (code: string): boolean => KEPT_NOTHING.has(code);
