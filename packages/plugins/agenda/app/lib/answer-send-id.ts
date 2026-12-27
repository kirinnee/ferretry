/**
 * THE ID OF THE CARD A ROUND'S REPLY WILL BECOME, worked out on the page (the pieces are Asks', `core-asks/contract/v2`: the preimage, the prefix,
 * the `deliver:` word). It needs the browser's own SHA-256, which a plain http page that is not localhost does not have, and which answers
 * later, not at once: so it can come back with NOTHING, and then the card comes the way it always did, when the daemon says so. Never a
 * guess, and no press ever waits for it.
 */
import { agendaAnswerPreimage, answerIdFromDigest, deliverySendId } from '@ferretry/core-asks/contract/v2';

/** What the page can hash with; a test hands its own, a page hands none. */
export interface Digester {
  readonly digest: (algorithm: 'SHA-256', data: Uint8Array) => Promise<ArrayBuffer>;
}

const hex = (bytes: ArrayBuffer): string =>
  [...new Uint8Array(bytes)].map(byte => byte.toString(16).padStart(2, '0')).join('');

/** The send id of the delivery of `agenda`'s reply when it holds `rounds` rounds; `undefined` for no round, no SHA-256 here, or one that failed. */
export const answerSendId = async (
  agenda: string,
  rounds: number,
  /** `null`: no SHA-256 here (a missing default is the page's own). */
  subtle: Digester | null = globalThis.crypto?.subtle ?? null,
): Promise<string | undefined> => {
  if (subtle === null || !Number.isInteger(rounds) || rounds < 1) return undefined;
  try {
    const digest = await subtle.digest('SHA-256', new TextEncoder().encode(agendaAnswerPreimage(agenda, rounds - 1)));
    return deliverySendId(answerIdFromDigest(hex(digest)));
  } catch {
    return undefined;
  }
};
