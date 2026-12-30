/**
 * A CHECK FROM THIS DEVICE, BEFORE "TUNNEL ONLY" IS KEPT.
 *
 * "Tunnel only" has no way back to a relay, and choosing it replaces the page's sessions (`CarrierRouter.rewalk`), so a
 * device that cannot open the tunnel's address would lose the machine the moment it chose. The check opens the tunnel's
 * own carrier address from this device first and keeps nothing: it answers whether the socket OPENS, which the machine's
 * "started" cannot (that is `cloudflared` registering from the MACHINE). A socket that opens has passed Cloudflare's edge
 * and the machine's tunnel listener; it is not a whole session, and a session that then fails is the escape's to offer.
 */
import { carrierSocketUrl } from '../carriers/router.ts';
import { type TunnelCheck, tunnelCheckCannotOpen } from './tunnel-blocked.ts';
import type { TunnelCarrier } from './tunnel-switch.ts';

/** How long the tunnel is given to open: a filter that drops packets gives no event, so the check says when it stops waiting. */
export const TUNNEL_CHECK_CAP_MS = 4_000;

/** Said when the machine has published no tunnel to open. */
export const TUNNEL_CHECK_NO_TUNNEL = 'this machine has published no tunnel to open';

/** The little a check needs of a socket: it opens, fails or closes, and it can be closed. (A browser socket fits it.) */
export interface CheckedSocket {
  onopen: (() => void) | null;
  onclose: ((event: { code: number; reason: string }) => void) | null;
  onerror: (() => void) | null;
  close(code?: number, reason?: string): void;
}

export interface TunnelCheckDependencies {
  readonly openSocket: (url: string) => CheckedSocket;
  readonly after: (delayMs: number, run: () => void) => void;
  /** Absent: {@link TUNNEL_CHECK_CAP_MS}. */
  readonly capMs?: number;
}

/** Whether this device can open `tunnel`'s carrier address for `daemonId`; the socket is closed whatever the answer. */
export function checkTunnelFromHere(
  deps: TunnelCheckDependencies,
  tunnel: TunnelCarrier | undefined,
  daemonId: string,
): Promise<TunnelCheck> {
  if (tunnel === undefined) return Promise.resolve({ ok: false, reason: TUNNEL_CHECK_NO_TUNNEL });
  const url = carrierSocketUrl(tunnel, daemonId);
  if (url === null) return Promise.resolve({ ok: false, reason: TUNNEL_CHECK_NO_TUNNEL });
  return new Promise<TunnelCheck>(resolve => {
    let over = false;
    const finish = (socket: CheckedSocket | undefined, result: TunnelCheck): void => {
      if (over) return;
      over = true;
      try {
        socket?.close(1000, 'checked');
      } catch {
        // A socket that is already gone has nothing left to close.
      }
      resolve(result);
    };
    const failed: TunnelCheck = { ok: false, reason: tunnelCheckCannotOpen(tunnel.tunnelUrl) };
    let socket: CheckedSocket;
    try {
      socket = deps.openSocket(url);
    } catch {
      resolve(failed);
      return;
    }
    socket.onopen = () => finish(socket, { ok: true });
    socket.onerror = () => finish(socket, failed);
    socket.onclose = () => finish(undefined, failed);
    deps.after(deps.capMs ?? TUNNEL_CHECK_CAP_MS, () => finish(socket, failed));
  });
}
