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
 *   {@link maxUnprovenPerPeer} unproven sockets per remote address (more on the tunnel, where a household is one address);
 * - **unproven:** at most {@link MAX_DIRECT_UNPROVEN_SESSIONS} sockets that have not proved a device.
 *   When they are all taken the OLDEST is evicted rather than the newcomer refused, so squatting needs
 *   to out-race honest arrivals, which prove themselves in milliseconds;
 * - **total:** {@link MAX_DIRECT_SESSIONS}, which also evicts the oldest unproven socket when it can.
 *
 * A GUEST IS DECIDED AFTER THE UPGRADE, NEVER AT IT. The upgrade carries no mode, so every check above is blind to a
 * public-registry guest and runs exactly as it did before guests existed: a guest budget can never refuse an upgrade. The
 * mode is the first sealed record. When it says "guest" the kernel asks this carrier ({@link becomeGuest}) before it does
 * any admission work, and only then are the guest bounds applied, to the GUEST: its address's guest window (an IPv6 /64
 * is one address here) and at most {@link MAX_DIRECT_GUESTS_PER_PEER} held guests an address. A guest the carrier
 * refuses has its socket closed on the spot, which hands its slot back, so refused guests never hold more than the
 * per-address unproven sockets above. An admitted guest leaves its address's unproven count, so a device or member behind the same
 * address is not held up by a guest that lives for minutes, but it STAYS in the global unproven count: the per-address guest
 * bound sits INSIDE {@link MAX_DIRECT_UNPROVEN_SESSIONS}, so guests and unproven sockets together never pass it. A newcomer at
 * that bound, or at the total, ends the oldest of either before it is refused.
 * What a guest's arrival costs is what any anonymous arrival costs: one upgrade charged to its address's window above.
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
  DIRECT_GUESTS_PER_PEER,
  DIRECT_PROVED_PER_PEER,
  DIRECT_UPGRADE_WINDOW_MS,
  DIRECT_UPGRADES_PER_PEER,
  type DirectCarrierDependencies,
  DirectSession,
  EVICTED_REASON,
  MAX_DIRECT_GUESTS_PER_PEER,
  MAX_DIRECT_SESSIONS,
  MAX_DIRECT_UNPROVEN_SESSIONS,
  maxUnprovenPerPeer,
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
  /** What the guest bounds key by: the address's network, so an IPv6 /64 is one address. */
  readonly network: string;
  proved: boolean;
  /** The window this upgrade spent one place of: the place goes back when the session proves a device. */
  readonly window: PeerWindow;
  /** Admitted by the kernel as a public-registry guest: held on the guest bounds, not the unproven ones. */
  guest: boolean;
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
  /**
   * Every socket that has proved nothing, oldest first: the order eviction takes them in. An admitted GUEST stays in this
   * list (it proved nothing), so the global bound {@link MAX_DIRECT_UNPROVEN_SESSIONS} counts guests too; only the
   * per-address count below lets it go.
   */
  const unproven: Reservation[] = [];
  const unprovenByPeer = new Map<string, number>();
  /** Admitted guests, oldest first, and how many each address's network holds. */
  const guests: Reservation[] = [];
  const guestsByNetwork = new Map<string, number>();
  const peers = new Map<string, PeerWindow>();
  /** The sessions each address proved in a window: counted at the proof, on a roof of their own. */
  const provedWindows = new Map<string, PeerWindow>();
  /** The guests each address's network was admitted in a window: decided at the claim, never at the upgrade. */
  const guestWindows = new Map<string, PeerWindow>();

  /** Whether this peer may make one more upgrade (or be admitted one more guest) in its window of `allowed`. Spends nothing. */
  const mayUpgrade = (windows: Map<string, PeerWindow>, peer: string, now: number, allowed: number): boolean => {
    const window = windows.get(peer);
    return window === undefined || now - window.startedAtMs >= DIRECT_UPGRADE_WINDOW_MS || window.upgrades < allowed;
  };

  /** Spends one of this peer's allowance. Called only for an upgrade (or guest) that was admitted. */
  const spend = (windows: Map<string, PeerWindow>, peer: string, now: number): PeerWindow => {
    const window = windows.get(peer);
    if (window !== undefined && now - window.startedAtMs < DIRECT_UPGRADE_WINDOW_MS) {
      window.upgrades += 1;
      return window;
    }
    if (windows.size >= MAX_REMEMBERED_PEERS)
      for (const [key, value] of windows) if (now - value.startedAtMs >= DIRECT_UPGRADE_WINDOW_MS) windows.delete(key);
    const opened = { startedAtMs: now, upgrades: 1 };
    windows.set(peer, opened);
    return opened;
  };

  /** No longer counted against this address's unproven sockets (a guest has its own per-address bound). */
  const uncountPeer = (reservation: Reservation): void => {
    if (!reservation.bounded) return;
    const held = (unprovenByPeer.get(reservation.peer) ?? 1) - 1;
    if (held > 0) unprovenByPeer.set(reservation.peer, held);
    else unprovenByPeer.delete(reservation.peer);
  };

  /** No longer unproven: proved, released or evicted. Idempotent. */
  const leaveUnproven = (reservation: Reservation): void => {
    const index = unproven.indexOf(reservation);
    if (index < 0) return;
    unproven.splice(index, 1);
    if (!reservation.guest) uncountPeer(reservation);
  };

  /** No longer a held guest: released or evicted. Idempotent. */
  const leaveGuests = (reservation: Reservation): void => {
    const index = guests.indexOf(reservation);
    if (index < 0) return;
    guests.splice(index, 1);
    if (!reservation.bounded) return;
    const held = (guestsByNetwork.get(reservation.network) ?? 1) - 1;
    if (held > 0) guestsByNetwork.set(reservation.network, held);
    else guestsByNetwork.delete(reservation.network);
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
   * A guest's claim arrived, BEFORE the kernel does any admission work or seats it. A guest its address's guest window
   * has no room for is refused here: its socket ends, which hands its slot back, and nobody is seated. An allowed one
   * leaves its address's unproven count (not the global one), spends the guest window, and a network holding more guests than it may has its oldest
   * one ended. This never touches the upgrade window: only a guest is ever refused.
   */
  const becomeGuest = (reservation: Reservation): boolean => {
    if (reservation.released) return false;
    if (reservation.guest) return true;
    const now = deps.clock.now();
    if (reservation.bounded && !mayUpgrade(guestWindows, reservation.network, now, DIRECT_GUESTS_PER_PEER)) {
      evict(reservation);
      return false;
    }
    // Off this address's unproven count, but NOT out of the global pending list: a guest proved nothing.
    uncountPeer(reservation);
    reservation.guest = true;
    guests.push(reservation);
    if (!reservation.bounded) return true;
    guestsByNetwork.set(reservation.network, (guestsByNetwork.get(reservation.network) ?? 0) + 1);
    spend(guestWindows, reservation.network, now);
    while ((guestsByNetwork.get(reservation.network) ?? 0) > MAX_DIRECT_GUESTS_PER_PEER) {
      const oldest = guests.find(held => held.bounded && held.network === reservation.network);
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
      const peer = request.clientAddress ?? 'unknown-peer';
      // Every tab on the host shares one loopback address, so the per-address bound would refuse the
      // host's own burst of reconnecting tabs. The host is still under the global bounds. Exempt only on a
      // HOST-PROVEN carrier (a loopback-only bind): on a wildcard bind a proxy (`tailscale serve`,
      // `cloudflared`, `ssh -L`) forwards every remote caller from 127.0.0.1, and one of them could
      // otherwise hold every unproven slot. A proxy in front of a loopback-only bind still shares the
      // exemption; that deployment is declared DoS-exposed in zero-trust.md A3.
      const bounded = !(request.arrival.kind === 'local' && request.arrival.privileged);
      const now = deps.clock.now();
      if (bounded && (unprovenByPeer.get(peer) ?? 0) >= maxUnprovenPerPeer(carrier))
        throw new ApiError(429, 'this address already has sessions waiting to prove a device', 'rendezvous_busy');
      if (live >= MAX_DIRECT_SESSIONS && unproven.length === 0)
        throw new ApiError(429, 'this daemon is carrying as many direct sessions as it allows', 'rendezvous_busy');
      if (
        !mayUpgrade(peers, peer, now, DIRECT_UPGRADES_PER_PEER) ||
        !mayUpgrade(provedWindows, peer, now, DIRECT_PROVED_PER_PEER)
      )
        throw new ApiError(429, 'too many direct sessions from this address; wait a minute', 'rendezvous_busy');
      // Admitted. Only now is the peer's budget spent and room made.
      const window = spend(peers, peer, now);
      // A guest sits in the same list as every socket that proved nothing, so the oldest of them, guest or not, gives way.
      if (live >= MAX_DIRECT_SESSIONS || unproven.length >= MAX_DIRECT_UNPROVEN_SESSIONS) evictOldest();
      const reservation: Reservation = {
        peer,
        bounded,
        network: ipNetwork(peer) ?? peer,
        proved: false,
        window,
        guest: false,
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
        // The upgrade window is for arrivals nobody vouched for: the kernel checked this one's signature, so the place it
        // spent goes back, to the window it was spent in, and it counts under the roof for proved sessions instead. Without
        // this a few reloads of a paired browser used the window up, and every session was refused until the minute ended.
        reservation.window.upgrades -= 1;
        spend(provedWindows, reservation.peer, deps.clock.now());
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
