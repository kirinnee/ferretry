/**
 * THE CARRIER A PAGE HAS SETTLED ON FOR ONE MACHINE, AND THE WORDS THAT SAY WHY (`docs/relay-protocol.md` §15, "The race").
 *
 * Where a published tunnel is followed by a relay, the FIRST race on a page decides which of the two carries every
 * session for that machine until the winner fails, the preference changes, the pairing is cleared or the page reloads.
 * This module holds the pure half: what is remembered, and the sentence the Connection panel shows for it.
 */
import { type ConnectionChoice, type ConnectionMethod, describeConnectionMethod } from './connection.ts';
import { type ClockTimeFormat, localClockTime } from './relay-allowance.ts';

/** A choice that names the carrier in use. */
export type CarriedChoice = ConnectionChoice & { readonly ok: true };

/** The winner of a page's race for one machine: the carrier, and the choice (the panel's sentence) it was decided with. */
export interface StickyWinner {
  readonly method: ConnectionMethod;
  readonly choice: CarriedChoice;
}

/** A winner that stopped answering: which carrier, and when this page saw it. */
export interface StoppedCarrier {
  readonly method: ConnectionMethod;
  readonly at: number;
}

/** Only these two take part in the race, so only these are remembered. */
export const racesAgainstTheRelay = (method: ConnectionMethod): boolean =>
  method.kind === 'tunnel' || method.kind === 'relay';

/**
 * The choice a race's first winner is shown with. A tunnel that answered with nothing passed over says it answered
 * first; every other race keeps the sentence the walk built ("a relay because Cloudflare tunnel was slower (…)").
 */
export const decidedChoice = (chosen: CarriedChoice): CarriedChoice =>
  chosen.method.kind === 'tunnel' && chosen.passedOver.length === 0
    ? {
        ...chosen,
        reason: `Connected over ${describeConnectionMethod(chosen.method).noun} — it answered first when this page opened.`,
      }
    : chosen;

/** The choice shown once the carrier this page was on stopped answering and the other one took over. */
export const switchedChoice = (
  chosen: CarriedChoice,
  stopped: StoppedCarrier,
  clockTime: ClockTimeFormat = localClockTime,
): CarriedChoice => ({
  ...chosen,
  reason:
    `Connected over ${describeConnectionMethod(chosen.method).noun} — ` +
    `${describeConnectionMethod(stopped.method).noun} stopped answering at ${clockTime(stopped.at)}, so this page switched.`,
});
