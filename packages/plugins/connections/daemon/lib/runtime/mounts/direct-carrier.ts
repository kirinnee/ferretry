/**
 * THE DIRECT CARRIER'S ONE ROUTE: where a browser that can reach this daemon opens a session.
 *
 * The session itself is `lib/relay/direct-carrier.ts` — the same `RelayLink` a rendezvous socket
 * runs, over one socket to this listener. This file is only where the route is DECLARED, beside every
 * other route this daemon serves, so the route-agreement gate counts it like any other — and where an
 * upgrade is ADMITTED, before any public-key work is done for it.
 *
 * ADMISSION IS THE CHEAP CHECK IN FRONT OF THE EXPENSIVE ONE. Every socket's hello costs the daemon a
 * key agreement and a signature before anything about the caller is known, so three bounds run first:
 *
 * - **per peer:** {@link DIRECT_UPGRADES_PER_PEER} ADMITTED upgrades a minute from one address, so
 *   one host on the network cannot loop handshakes — and a refused upgrade spends none of it, so an
 *   honest peer retrying during an attack does not lock itself out; and at most
 *   {@link MAX_DIRECT_UNPROVEN_PER_PEER} unproven sockets per remote address;
 * - **unproven:** at most {@link MAX_DIRECT_UNPROVEN_SESSIONS} sockets that have not proved a device.
 *   When they are all taken the OLDEST is evicted rather than the newcomer refused, so squatting needs
 *   to out-race honest arrivals, which prove themselves in milliseconds;
 * - **total:** {@link MAX_DIRECT_SESSIONS}, which also evicts the oldest unproven socket when it can.
 *
 * A GUEST IS NOT A PENDING SOCKET. A public-registry guest proves nothing, so the kernel never reports it as proved and
 * it stays evictable; but once the kernel has ADMITTED it, it leaves the unproven count and is held on its own:
 * at most {@link MAX_DIRECT_GUESTS_PER_PEER} per address (a newer one ends the peer's oldest), its upgrade moved off the
 * shared per-address budget onto a guest budget of the same size, and the OLDEST guest ended before a full carrier
 * refuses a newcomer. So a paired device or member behind the same NAT or proxy as guests is never refused for them.
 * The mode is only known from the session's first sealed record, so an upgrade is charged to the shared window first —
 * and the guest claim then checks the GUEST window BEFORE anything else: a guest the guest budget refuses gets that
 * shared charge REFUNDED (the device window is left exactly as it was) and is charged to a third, per-address
 * refused-guest window instead, whose size is the one bound on what refused guest handshakes can cost.
 * (Every per-address bound keys by the address's network: an IPv6 /64 is one address, as on the tunnel.)
 *
 * A SLOT IS TAKEN WHEN THE UPGRADE IS ADMITTED, not when the socket attaches. Counting at attach let a
 * burst of concurrent upgrades all pass the check before any of them was counted. A reserved slot whose
 * socket never attaches — the upgrade failed after the answer — is handed back after ten seconds, the
 * same window an attached socket gets to prove itself.
 *
 * EVERY CARRIER HAS ITS OWN BOUNDS (R661). A session opens on the carrier its ARRIVAL names — `direct` for a socket
 * on the network, `tunnel` for one that came through `cloudflared` — and each carrier is admitted against its own
 * counters, as today's fyd built a fresh direct carrier per tunnel listener: an internet caller through the tunnel
 * can fill the tunnel's caps and never refuse, evict or spend the budget of a session on the network, and the reverse.
 */

import { ApiError } from '@ferretry/kernel/contract';
import type { Arrival, CarrierKey, SocketRoute } from '@ferretry/kernel/contract';
import {
  DIRECT_REFUSED_GUESTS_PER_PEER,
  DIRECT_UPGRADE_WINDOW_MS,
  DIRECT_UPGRADES_PER_PEER,
  type DirectCarrierDependencies,
  DirectSession,
  EVICTED_REASON,
  MAX_DIRECT_GUESTS_PER_PEER,
  MAX_DIRECT_SESSIONS,
  MAX_DIRECT_UNPROVEN_PER_PEER,
  MAX_DIRECT_UNPROVEN_SESSIONS,
} from '../../relay/direct-carrier.ts';
import { SESSION_CLOSE_CODES } from '@ferretry/kernel/wire';
import { ipNetwork } from '@ferretry/std';

/** What a direct arrival addressed to another daemon's fingerprint is told, in the close that ends it. */
const NOT_THIS_DAEMON_REASON = 'this daemon does not answer for that fingerprint';
/** How long an admitted upgrade may take to attach before its slot is handed back. */
const ATTACH_DEADLINE_MS = 10_000;
/** Peers remembered at once; past this, windows that have ended are forgotten first. */
const MAX_REMEMBERED_PEERS = 4_096;

interface PeerWindow {
  startedAtMs: number;
  upgrades: number;
}

/** One admitted upgrade, from admission until its socket closes. */
interface Reservation {
  readonly peer: string;
  /** Counted against the per-peer unproven bound: a remote address's socket, not yet proved. */
  readonly bounded: boolean;
  proved: boolean;
  /** Admitted by the kernel as a public-registry guest: held on the guest bounds, not the unproven ones. */
  guest: boolean;
  /** The window this upgrade was charged to, so a guest's cost can move to the guest window. */
  charged: PeerWindow | undefined;
  released: boolean;
  /** Evicted before its socket attached: the attach answers with a close and nothing else. */
  evicted: boolean;
  session: DirectSession | undefined;
}

/** The carrier an arrival opens its session on: the one the listener stamped, else the network's own. */
const arrivalCarrier = (arrival: Arrival): CarrierKey =>
  arrival.kind === 'carried' ? arrival.carrier : ('direct' as CarrierKey);

/** The socket route a browser dials for a session: one set of bounds per arrival carrier. */
export function directCarrierSocketRoute(deps: DirectCarrierDependencies): SocketRoute & { stop(): void } {
  const routes = new Map<CarrierKey, SocketRoute & { stop(): void }>();
  let stopped = false;
  const routeFor = (carrier: CarrierKey): SocketRoute & { stop(): void } => {
    let route = routes.get(carrier);
    if (route === undefined) {
      route = boundedRoute(deps, carrier);
      routes.set(carrier, route);
    }
    return route;
  };
  const declared = routeFor('direct' as CarrierKey);
  return {
    ...declared,
    stop: () => {
      stopped = true;
      for (const route of routes.values()) route.stop();
    },
    accept: async call => {
      if (stopped) throw new ApiError(503, 'the direct carrier is stopped', 'plugin_unavailable');
      return await routeFor(arrivalCarrier(call.request.arrival)).accept(call);
    },
  };
}

/** One carrier's route: its own counters, its own reservations. */
function boundedRoute(deps: DirectCarrierDependencies, carrier: CarrierKey): SocketRoute & { stop(): void } {
  let live = 0;
  let stopped = false;
  const reservations = new Set<Reservation>();
  /** Unproven reservations, oldest first: the order eviction takes them in. */
  const unproven: Reservation[] = [];
  const unprovenByPeer = new Map<string, number>();
  /** Admitted guests, oldest first, and how many each address holds. */
  const guests: Reservation[] = [];
  const guestsByPeer = new Map<string, number>();
  const peers = new Map<string, PeerWindow>();
  /** The upgrades that turned out to be guests, kept apart so guest churn never spends a device's budget. */
  const guestPeers = new Map<string, PeerWindow>();
  /** The guest handshakes a guest budget refused, kept on their own so a refusal never spends a device's budget. */
  const refusedGuestPeers = new Map<string, PeerWindow>();
  const mayRefuse = (peer: string, now: number): boolean => {
    const window = refusedGuestPeers.get(peer);
    return (
      window === undefined ||
      now - window.startedAtMs >= DIRECT_UPGRADE_WINDOW_MS ||
      window.upgrades < DIRECT_REFUSED_GUESTS_PER_PEER
    );
  };

  /** Whether this peer may make one more upgrade in its window. Asking spends nothing. */
  const mayUpgrade = (windows: Map<string, PeerWindow>, peer: string, now: number): boolean => {
    const window = windows.get(peer);
    return (
      window === undefined ||
      now - window.startedAtMs >= DIRECT_UPGRADE_WINDOW_MS ||
      window.upgrades < DIRECT_UPGRADES_PER_PEER
    );
  };
  const peerMayUpgrade = (peer: string, now: number): boolean => mayUpgrade(peers, peer, now);

  /** Spends one of this peer's upgrades and returns the window it was charged to. Called only for an admitted upgrade. */
  const spend = (windows: Map<string, PeerWindow>, peer: string, now: number): PeerWindow => {
    const window = windows.get(peer);
    if (window !== undefined && now - window.startedAtMs < DIRECT_UPGRADE_WINDOW_MS) {
      window.upgrades += 1;
      return window;
    }
    if (windows.size >= MAX_REMEMBERED_PEERS)
      for (const [key, value] of windows) if (now - value.startedAtMs >= DIRECT_UPGRADE_WINDOW_MS) windows.delete(key);
    const fresh = { startedAtMs: now, upgrades: 1 };
    windows.set(peer, fresh);
    return fresh;
  };

  /** No longer unproven: proved, released or evicted. Idempotent. */
  const leaveUnproven = (reservation: Reservation): void => {
    const index = unproven.indexOf(reservation);
    if (index < 0) return;
    unproven.splice(index, 1);
    if (!reservation.bounded) return;
    const held = (unprovenByPeer.get(reservation.peer) ?? 1) - 1;
    if (held > 0) unprovenByPeer.set(reservation.peer, held);
    else unprovenByPeer.delete(reservation.peer);
  };

  /** No longer a held guest: released or evicted. Idempotent. */
  const leaveGuests = (reservation: Reservation): void => {
    const index = guests.indexOf(reservation);
    if (index < 0) return;
    guests.splice(index, 1);
    if (!reservation.bounded) return;
    const held = (guestsByPeer.get(reservation.peer) ?? 1) - 1;
    if (held > 0) guestsByPeer.set(reservation.peer, held);
    else guestsByPeer.delete(reservation.peer);
  };

  const release = (reservation: Reservation): void => {
    if (reservation.released) return;
    reservation.released = true;
    reservations.delete(reservation);
    leaveUnproven(reservation);
    leaveGuests(reservation);
    live -= 1;
  };

  /** Ends one reservation's socket, or hands back a slot whose socket never attached. */
  const evict = (reservation: Reservation): void => {
    if (reservation.session !== undefined) {
      reservation.session.evict();
      return;
    }
    reservation.evicted = true;
    release(reservation);
  };

  /** Makes room by ending the oldest socket that has not proved a device. */
  const evictOldest = (): void => {
    const oldest = unproven[0];
    if (oldest !== undefined) evict(oldest);
  };

  /**
   * A guest's claim arrived, BEFORE the kernel does any guest admission work or seats it. The guest budget is checked
   * FIRST. A peer whose guest budget is spent is refused here — its socket ended, nobody seated, the shared arrival
   * charge it took at the upgrade REFUNDED (a refused guest never spends what a device behind the same address needs) and
   * the refusal counted against the address's own refused-guest window, which is what bounds the cost of refused
   * handshakes. An allowed one leaves the unproven count, its upgrade moves off the shared budget onto the guest budget,
   * and a peer holding more guests than it may has its oldest one ended.
   */
  const becomeGuest = (reservation: Reservation): boolean => {
    if (reservation.released) return false;
    if (reservation.guest) return true;
    const now = deps.clock.now();
    const refundShared = (): void => {
      if (reservation.charged !== undefined && reservation.charged.upgrades > 0) reservation.charged.upgrades -= 1;
      reservation.charged = undefined;
    };
    if (reservation.bounded && !mayUpgrade(guestPeers, reservation.peer, now)) {
      refundShared();
      spend(refusedGuestPeers, reservation.peer, now);
      evict(reservation);
      return false;
    }
    leaveUnproven(reservation);
    reservation.guest = true;
    refundShared();
    guests.push(reservation);
    if (!reservation.bounded) return true;
    guestsByPeer.set(reservation.peer, (guestsByPeer.get(reservation.peer) ?? 0) + 1);
    spend(guestPeers, reservation.peer, now);
    while ((guestsByPeer.get(reservation.peer) ?? 0) > MAX_DIRECT_GUESTS_PER_PEER) {
      const oldest = guests.find(held => held.bounded && held.peer === reservation.peer);
      if (oldest === undefined || oldest === reservation) break;
      evict(oldest);
    }
    return true;
  };

  return {
    stop: () => {
      stopped = true;
      for (const reservation of reservations) {
        reservation.session?.close();
        release(reservation);
      }
    },
    audit: { skip: 'sealed session frames' },
    guard: { none: 'carries sealed bytes' },
    method: 'GET',
    path: '/v1/rendezvous/:daemonId/client',
    // PUBLIC, because the credential is not on the upgrade: it is the device's proof inside the
    // session that this socket carries. An upgrade with no credential is exactly what a rendezvous
    // accepts too, and for the same reason.
    minimum: 'none',
    caller: 'any',
    accept: async ({ request, params }) => {
      if (stopped) throw new ApiError(503, 'the direct carrier is stopped', 'plugin_unavailable');
      // A session cannot open a session. The tunnel dispatches a stream's path through this same
      // socket table, and a nested direct session would be a carrier inside a carrier with nobody's
      // locality to stamp on it.
      if (request.principal !== undefined) throw new ApiError(404, 'no stream is served at this path', 'not_found');
      // A fingerprint that is not this daemon's is ANSWERED OVER THE SOCKET, not with an HTTP 404 a browser cannot read: a
      // pairing made with a daemon that was since reinstalled or replaced at this address can then tell "someone is here and
      // it is not the one I paired" from "nobody answered", and stop dialling. It says exactly what the 404 said and names no
      // identity of this daemon; it holds no slot, so it spends no one's budget.
      if (params.get('daemonId') !== deps.identity.daemonId)
        return async downstream => ({
          open: async () => downstream.close(SESSION_CLOSE_CODES.daemonAbsent, NOT_THIS_DAEMON_REASON),
          fromClient: () => undefined,
          close: () => undefined,
        });
      // A peer with no address is keyed as one — never waved through as nobody.
      const address = request.clientAddress ?? 'unknown-peer';
      // One IPv6 subscriber is a whole /64: every per-address bound keys by the network, as the tunnel's do.
      const peer = ipNetwork(address) ?? address;
      // Every tab on the host shares one loopback address, so the per-address bound would refuse the
      // host's own burst of reconnecting tabs. The host is still under the global bounds. Exempt only on a
      // HOST-PROVEN carrier (a loopback-only bind): on a wildcard bind a proxy (`tailscale serve`,
      // `cloudflared`, `ssh -L`) forwards every remote caller from 127.0.0.1, and one of them could
      // otherwise hold every unproven slot. A proxy in front of a loopback-only bind still shares the
      // exemption; that deployment is declared DoS-exposed in zero-trust.md A3.
      const bounded = !(request.arrival.kind === 'local' && request.arrival.privileged);
      const now = deps.clock.now();
      if (bounded && (unprovenByPeer.get(peer) ?? 0) >= MAX_DIRECT_UNPROVEN_PER_PEER)
        throw new ApiError(429, 'this address already has sessions waiting to prove a device', 'rendezvous_busy');
      if (live >= MAX_DIRECT_SESSIONS && unproven.length === 0 && guests.length === 0)
        throw new ApiError(429, 'this daemon is carrying as many direct sessions as it allows', 'rendezvous_busy');
      // Guest handshakes the guest budget refused were refunded the shared charge; the address pays for them here.
      if (bounded && !mayRefuse(peer, now))
        throw new ApiError(
          429,
          'too many refused public-registry sessions from this address; wait a minute',
          'rendezvous_busy',
        );
      if (!peerMayUpgrade(peer, now))
        throw new ApiError(429, 'too many direct sessions from this address; wait a minute', 'rendezvous_busy');
      // Admitted. Only now is the peer's budget spent and room made.
      const charged = spend(peers, peer, now);
      if (unproven.length >= MAX_DIRECT_UNPROVEN_SESSIONS) evictOldest();
      // A guest is the first to give way when the carrier is full: it holds a seat but proved nothing.
      if (live >= MAX_DIRECT_SESSIONS) {
        const oldestGuest = guests[0];
        if (oldestGuest === undefined) evictOldest();
        else evict(oldestGuest);
      }
      const reservation: Reservation = {
        peer,
        bounded,
        proved: false,
        guest: false,
        charged,
        released: false,
        evicted: false,
        session: undefined,
      };
      reservations.add(reservation);
      live += 1;
      unproven.push(reservation);
      if (bounded) unprovenByPeer.set(peer, (unprovenByPeer.get(peer) ?? 0) + 1);
      const prove = (): void => {
        if (reservation.proved || reservation.released) return;
        reservation.proved = true;
        leaveUnproven(reservation);
      };
      let attached = false;
      const deadline = deps.scheduler.after(ATTACH_DEADLINE_MS, () => {
        if (!attached) release(reservation);
      });
      return async downstream => {
        attached = true;
        deadline.cancel();
        if (reservation.evicted || reservation.released) {
          // Its slot went to somebody else while the upgrade completed: close the socket and hold nothing.
          return {
            open: async () => downstream.close(SESSION_CLOSE_CODES.rendezvousBusy, EVICTED_REASON),
            fromClient: () => undefined,
            close: () => undefined,
          };
        }
        const session = new DirectSession(
          deps,
          carrier,
          request.clientAddress,
          downstream,
          () => release(reservation),
          prove,
          () => becomeGuest(reservation),
        );
        reservation.session = session;
        return session;
      };
    },
  };
}
