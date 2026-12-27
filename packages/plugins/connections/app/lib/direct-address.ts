/**
 * WHETHER THIS PAGE MAY OPEN A MACHINE'S OWN ADDRESS ("Direct only", `docs/relay-protocol.md` §15). A page served over https
 * may not open a plain `http` address on another host: the browser blocks it before anything is sent. The same machine's
 * loopback address is the one exception.
 */

import { isLoopbackHost } from '../../contract/index.ts';

const LOOPBACK: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '[::1]']);

const pageAddress = () =>
  (globalThis as { location?: { readonly protocol?: string; readonly hostname?: string } }).location;
const securePage = (): boolean => pageAddress()?.protocol === 'https:';
const onItsOwnComputer = (hostname: string | undefined): boolean => hostname !== undefined && isLoopbackHost(hostname);

/** Whether the browser lets this page open `address`. */
export const opensFromHere = (address: string, secure: boolean = securePage()): boolean => {
  if (!secure) return true;
  try {
    const url = new URL(address);
    return url.protocol === 'https:' || LOOPBACK.has(url.hostname);
  } catch {
    return false;
  }
};

/** Said where every direct address of the machine is a plain one and the page is a secure one. */
export const DIRECT_BLOCKED =
  'This page is on https, and the browser does not let it open this machine’s plain http address.';

/** Said where the machine only gave addresses that mean "this computer", to a page that did not come from such an address. */
export const DIRECT_LOOPBACK =
  'This machine only gave its own local address. That works only in a browser on that computer.';

const namesItsOwnComputer = (address: string): boolean => {
  try {
    return isLoopbackHost(new URL(address).hostname);
  } catch {
    return false;
  }
};

/** What is said under "Direct only", and whether it cannot be chosen. */
export interface DirectNote {
  readonly note: string;
  readonly blocked: boolean;
}

/**
 * What to say under "Direct only" for a machine with these direct addresses, or `undefined` when there is nothing to say. An
 * address the browser blocks cannot be chosen. A loopback one can: the page may well be on that very computer, or reach it
 * through an SSH tunnel, and nothing here can tell.
 */
export const directNote = (
  addresses: readonly string[],
  page: { readonly secure: boolean; readonly hostname: string | undefined } = {
    secure: securePage(),
    hostname: pageAddress()?.hostname,
  },
): DirectNote | undefined => {
  const open = addresses.filter(address => opensFromHere(address, page.secure));
  if (open.length === 0) return { note: DIRECT_BLOCKED, blocked: true };
  return open.every(namesItsOwnComputer) && !onItsOwnComputer(page.hostname)
    ? { note: DIRECT_LOOPBACK, blocked: false }
    : undefined;
};
