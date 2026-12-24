/**
 * WHICH ADDRESS A MACHINE TAKES PASSKEYS AT, and what a page at another address says.
 *
 * A passkey belongs to one address of the app. A page at another one can neither add nor use a passkey for that machine,
 * and no command at the machine changes that. The machine says its own address (`PasskeysView.appOrigin`); the page's
 * own build is never asked, because it names the address of the PAGE: a preview page on an ordinary machine would send
 * the person back to itself.
 */

import { DEFAULT_HOSTED_APP_ORIGIN, HOSTED_APP_ORIGIN, PREVIEW_ORIGIN } from '@ferretry/kernel/contract';
import type { PasskeysView } from '../../contract/index.ts';

/** This computer's own names: the only plain-http addresses taken, for development. */
const LOCAL_HOSTS: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '[::1]']);

/** `value` when it is a bare app address (https, or http on this computer) with no path, user or query; else nothing. */
export function plainAppOrigin(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }
  const scheme = url.protocol === 'https:' || (url.protocol === 'http:' && LOCAL_HOSTS.has(url.hostname));
  return scheme && url.origin === value ? value : undefined;
}

/** The address this machine takes passkeys at, when it is NOT the page's own (`here`); nothing when it is, or was not said. */
export function otherAppAddress(view: Pick<PasskeysView, 'appOrigin'>, here: string): string | undefined {
  const served = plainAppOrigin(view.appOrigin);
  return served === undefined || served === here ? undefined : served;
}

/** The app's OWN addresses: this build's, the hosted app and the 5.0 preview. */
const KNOWN_ADDRESSES: ReadonlySet<string> = new Set([HOSTED_APP_ORIGIN, DEFAULT_HOSTED_APP_ORIGIN, PREVIEW_ORIGIN]);

/**
 * Whether the page may LEAD to `address`. The machine says it, and a machine somebody took over could name a copy of the
 * app that asks for the pairing codes of the other machines. So only the app's own addresses get a link; any other is text.
 */
export const isKnownAppAddress = (address: string): boolean => KNOWN_ADDRESSES.has(address);

/** What a page at the wrong address says. Pairing is per address, so the way on has two steps. */
export const otherAddressSentence = (address: string): string =>
  isKnownAppAddress(address)
    ? `Passkeys for this machine work only at ${address}, not at the address you are at now. Open Ferretry there and connect this device to the machine again.`
    : `This machine says its passkeys work only at ${address}, not at the address you are at now. Only open it if you know this address.`;

/** The refusal of a machine that did not say its address first: true for every machine, and it guesses nothing. */
export const REFUSED_ADDRESS_SENTENCE = 'This machine takes passkeys only on its own app address.';
