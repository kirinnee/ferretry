/**
 * WHETHER THIS PAGE MAY OPEN A MACHINE'S OWN ADDRESS ("Direct only", `docs/relay-protocol.md` §15). A page served over https
 * may not open a plain `http` address on another host: the browser blocks it before anything is sent. The same machine's
 * loopback address is the one exception.
 */

const LOOPBACK: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '[::1]']);

const securePage = (): boolean =>
  (globalThis as { location?: { readonly protocol?: string } }).location?.protocol === 'https:';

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

/** Why "Direct only" would carry nothing for a machine with these direct addresses, or `undefined` when one can be tried. */
export const directNote = (addresses: readonly string[], secure?: boolean): string | undefined =>
  addresses.some(address => opensFromHere(address, secure)) ? undefined : DIRECT_BLOCKED;
