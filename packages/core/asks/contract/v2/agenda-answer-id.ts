/**
 * THE ID AN AGENDA ROUND'S ANSWER STANDS UNDER, one pure function both halves read.
 *
 * The answer id of a round's reply is made from the agenda and the round alone (never from the request or from who answered), so a page
 * that has read the agenda knows, BEFORE it sends, the id of the ferret's delivery card: `deliver:<answerId>` is the mailbox send id the
 * daemon gives the delivery. The daemon hashes with `node:crypto`, the page with the browser's own SHA-256 (`crypto.subtle`); both hash
 * THIS preimage and take THIS prefix of it, so there is one rule, here, and a test that holds both to it.
 */

/** What is hashed: the word `agenda`, the agenda's id (`A12`) and the round's index (the number of rounds minus one), each after a zero byte. */
export const agendaAnswerPreimage = (agenda: string, round: number): string => `agenda\u0000${agenda}\u0000${round}`;

/** The answer id out of the hex of the SHA-256 of {@link agendaAnswerPreimage}: `an_` and its first 24 signs. */
export const answerIdFromDigest = (hex: string): string => `an_${hex.slice(0, 24)}`;

/** The mailbox send id of the delivery of an answer: what the card the ferret gets stands under. */
export const deliverySendId = (answerId: string): string => `deliver:${answerId}`;
