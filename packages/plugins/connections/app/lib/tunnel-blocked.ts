/**
 * WHAT THE PERSON IS TOLD WHEN THIS DEVICE CANNOT OPEN THE TUNNEL'S ADDRESS.
 *
 * "Started" is the MACHINE's word: its `cloudflared` registered at Cloudflare's edge. It proves nothing about this
 * device. A browser that cannot open a tunnel's address is told only close code 1006 with an empty reason, whether the
 * name does not exist, the connection is refused or a filter drops it; a filter that stays silent gives no event at all
 * until the carrier's own deadline. So the words name the SIDE that fails (this device, not the machine) and the address
 * that could not be opened, and never claim a cause the browser cannot tell: a sleeping computer behind Cloudflare never opens
 * either, so the sentence holds for that case too.
 */

/** The address's host, or the text itself when it is not an address. */
export const tunnelHost = (tunnelUrl: string): string => {
  try {
    return new URL(tunnelUrl).host;
  } catch {
    return tunnelUrl;
  }
};

/** Said for a tunnel leg that never opened (a refused, missing or silent address): which side fails, and where. */
export const tunnelCannotOpen = (tunnelUrl: string): string =>
  `this device cannot open ${tunnelHost(tunnelUrl)}: the computer may be off or asleep, ` +
  'or something on this device’s network may block the tunnel';

/**
 * Said when the check from this device could not open the address. The page is talking to that computer at this very moment, so
 * "off or asleep" is left out: only the network is left.
 */
export const tunnelCheckCannotOpen = (tunnelUrl: string): string =>
  `this device cannot open ${tunnelHost(tunnelUrl)}: something on this device’s network may block the tunnel`;

/** What a check from this device found, before "Tunnel only" is kept. */
export type TunnelCheck = { readonly ok: true } | { readonly ok: false; readonly reason: string };

/** The line under the preference when the check failed: the same words, as a sentence, and what stays in force. */
export const tunnelCheckFailed = (reason: string): string =>
  `Tunnel only was not kept. ${reason.charAt(0).toUpperCase()}${reason.slice(1)}. Your connection stays as it was.`;
