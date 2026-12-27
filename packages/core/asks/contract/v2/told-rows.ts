/**
 * DOES THIS NOTICE ONLY TELL? (owner, 25 Dec 2026: "anything that requires user action (including ack), should be (1) / unless notice doesn't
 * require user ack".) With the Agenda on a notice waits for the owner's Got it and counts, unless it stands in this table: then there is
 * nothing to do and nothing to press, and it goes by itself once he has seen it.
 *
 * THE PROGRAM SAYS IT, NEVER THE WORDS: by who raised it and its raise key, like `request-rows.ts`. A raiser nobody thought of is not in the
 * table, so its notice counts: the safe side.
 */
import type { AskRow } from './find.ts';
import { type RequestRowFacts, requestMark } from './request-rows.ts';
import { oneOffHash } from './topics.ts';

/** How the raise key of a notice begins that its ferret sent with `fy notify --no-ack`. Only the route makes one. */
const NO_ACK = 'told:';

/** The raise key of a ferret's notice that needs no Got it: one for each request, so a retry finds its own. */
export const toldKey = (ferret: string, requestId: string): string =>
  `${NO_ACK}${oneOffHash(`${ferret}\n${requestId}`)}`;

/** Every notice of the MACHINE that only tells, by who raises it (`*` at the end is any text). Each says itself that there is nothing to do. */
const TOLD_KEYS: Readonly<Record<string, readonly string[]>> = {
  // A word about a rule of the owner's.
  asks: ['rule-notice:*'],
  // No provider answers; the machine's load cannot be read; the one line of the day.
  warden: ['warden:outage', 'warden:machine-reading', 'warden:daily-line:*'],
};

const fits = (key: string, pattern: string): boolean =>
  pattern.endsWith('*') ? key.startsWith(pattern.slice(0, -1)) : key === pattern;

/**
 * Whether being SEEN ends it. A notice with one key for life (a ferret's own, a word about a rule) has nobody who comes back to it, so it ends:
 * open for ever it would count to the twenty its ferret may hold. A notice its raiser keeps current stays open until the raiser ends it.
 */
export const endsWhenSeen = (raiseKey: string | undefined): boolean =>
  raiseKey !== undefined && (raiseKey.startsWith(NO_ACK) || raiseKey.startsWith('rule-notice:'));

/** A row's field for a notice that only tells, also once it is over; nothing for any other row. */
export function toldFlag(facts: RequestRowFacts & { readonly from: string | null | undefined }): Pick<AskRow, 'told'> {
  const { type, raisedBy, raiser, raiseKey, from } = facts;
  if (type !== 'notice' || raiseKey === null || requestMark(facts) !== undefined) return {};
  const told =
    raisedBy === 'agent'
      ? // What a ferret sends is kept under its own name: a plugin that copies the key says nothing by it.
        raiser === from && raiseKey.startsWith(NO_ACK)
      : raisedBy === 'daemon' && TOLD_KEYS[raiser]?.some(pattern => fits(raiseKey, pattern)) === true;
  return told ? { told: true } : {};
}
