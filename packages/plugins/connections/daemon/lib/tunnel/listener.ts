/**
 * HOW A TUNNEL ARRIVAL IS KEYED — `docs/relay-protocol.md` §15.
 *
 * `cloudflared` forwards from this daemon's own host, so everything that comes through a tunnel arrives
 * from a loopback peer. The tunnel therefore never points at the daemon's API listener: it points at the
 * KERNEL'S carrier listener (`kernel.carrierListener`, an ephemeral `127.0.0.1` port — the `originPort` it
 * provisions with), which serves ONLY this plugin's declared `GET /v1/rendezvous/<daemonId>/client`, answers
 * `404` to everything else, and stamps every arrival `{ kind: 'carried', carrier: 'tunnel' }` — never local
 * (G15, G16) — so nothing inside a tunnelled session reaches a `privilegedOnly` route and its requests are
 * governed by grants exactly as a relayed device's are.
 *
 * What stays here is the one thing only this carrier knows: the per-peer admission bounds of §4 key by
 * `CF-Connecting-IP` — the address Cloudflare's edge saw — and fall back to ONE shared key when it is
 * absent or not an address, so a caller that hides it shares a bucket rather than escaping one. The
 * edge's ingress forwards only that one path too (`tunnelIngress`), so the kernel's listener is the
 * inner of two walls rather than the only one.
 */

import type { ApiRequest } from '@ferretry/kernel/contract';
import { ipNetwork } from '@ferretry/std';
type ApiHeaders = ApiRequest['headers'];

/** The header Cloudflare's edge sets to the address it accepted the connection from. */
export const TUNNEL_PEER_HEADER = 'cf-connecting-ip';

/** The one bucket every tunnel arrival without a usable `CF-Connecting-IP` shares. */
export const TUNNEL_SHARED_PEER = 'tunnel';

/**
 * The rate-limit identity of one tunnel arrival: an IPv4 address whole, an IPv6 address by its /64, and
 * one shared bucket for anything else — so a caller that hides or garbles the header shares a bucket
 * rather than escaping one.
 */
export function tunnelPeer(headers: ApiHeaders): string {
  const value = headers.get(TUNNEL_PEER_HEADER)?.trim();
  return (value === undefined ? undefined : ipNetwork(value)) ?? TUNNEL_SHARED_PEER;
}
