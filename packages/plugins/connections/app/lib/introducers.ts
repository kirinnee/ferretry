/**
 * ONE-SHOT REQUESTS ABOUT HOW THIS DEVICE REACHES A MACHINE, OVER THE CARRIERS THAT INTRODUCE (`docs/relay-protocol.md`
 * §15, §16; today's `DaemonCarrierRouter.#introduce`).
 *
 * The carrier choice sits BELOW the shell's sealed session, so the router cannot send a request itself: the shell's
 * generated client does, and Connections' own half is handed that client for each paired daemon as soon as there is one
 * (the shell's `introducer` hook), before the machine's plugin list is read: the list may be waiting for the very carrier
 * this client introduces. This registry keeps it. A request made through it is one of the three
 * routes below, and every one of them is a path the carrier names as CARRIER CONTROL (`CONTROL_PATHS`), so the shell
 * sends it over the daemon's own address or a rendezvous, never over the tunnel or WebRTC it is about to help dial:
 *
 * - `GET /v1/tunnel`        where is this machine's tunnel now (the tunnel lookup, R636);
 * - `PUT /v1/tunnel`        switch it (the tunnel switch);
 * - `POST /v1/webrtc/offer` signal WebRTC (§16).
 *
 * Nothing else can be asked here, so a request the registry was handed cannot become a way around the session.
 */
import { DaemonCallError } from '@ferretry/app';
import type { PluginClient } from '@ferretry/kernel/manifest';

/** One request in the shape the tunnel switch and the WebRTC signaller already speak. */
export type IntroducerRequest = (path: string, init?: RequestInit) => Promise<Response>;

/** The routes an introducer request may name, by `<method> <path>`. */
const INTRODUCED_ROUTES: ReadonlySet<string> = new Set(['GET /v1/tunnel', 'PUT /v1/tunnel', 'POST /v1/webrtc/offer']);

/**
 * The refusal code of a machine that wants its unlock (Gate's `UNLOCK_REQUIRED_CODE`). Matched by value: Connections' app
 * half does not consume Gate's contract; its test refuses with Gate's own constant.
 */
export const UNLOCK_REQUIRED_CODE = 'unlock_required';

/** Said when a request names a route that is not carrier control. */
const NOT_INTRODUCED = 'only carrier-control routes may be asked over an introducer';

/** Nobody was there to ask through: no client yet, or one that sends nothing. The machine was not asked at all. */
export class NobodyToAskError extends Error {}

const jsonResponse = (body: unknown, status: number): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/**
 * A client's call, as the response the daemon gave. An answer comes back with the status the daemon gave it (a `202` held
 * for the owner stays a `202`; a refusal carries the daemon's own sentence in `error`); a call that never got an
 * answer rejects, as a failed request does; a client that sent nothing (its plugin is paused, or it was closed) rejects with
 * {@link NobodyToAskError}.
 */
function introducerRequest(current: () => HeldClient): IntroducerRequest {
  return async (path, init = {}) => {
    const { client, lock } = current();
    const method = (init.method ?? 'GET').toUpperCase();
    const route = `${method} ${path}`;
    if (!INTRODUCED_ROUTES.has(route)) throw new Error(NOT_INTRODUCED);
    const body = typeof init.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined;
    try {
      const call = {
        introduces: true as const,
        ...(body === undefined ? {} : { body }),
        ...(init.signal === undefined || init.signal === null ? {} : { signal: init.signal }),
      };
      // The daemon's own status goes back with its body: a `202` (a tunnel switch held for the owner) is not a `200`.
      // A client that can only hand over the body (`call`) has no status to keep, so its answer is a 200.
      if (client.callWithStatus === undefined) {
        const answer = await client.call(route, call);
        lock.held = false;
        return jsonResponse(answer, 200);
      }
      const answer = await client.callWithStatus(route, call);
      lock.held = false;
      return jsonResponse(answer.body, answer.status);
    } catch (error) {
      // A refusal is the daemon's answer; anything else (a carrier that ended, a deadline) is no answer at all.
      if (error instanceof DaemonCallError && error.carrier !== true) {
        // Status 0 is the client's own refusal, never the machine's, so it says nothing about the lock either.
        if (error.status === 0) throw new NobodyToAskError(error.message);
        lock.held = error.code === UNLOCK_REQUIRED_CODE;
        return jsonResponse({ error: error.message, code: error.code }, error.status);
      }
      throw error;
    }
  };
}

/** Said to whoever still asks with what they were handed for a pairing that is over. */
const PAIRING_OVER = 'this machine was unpaired or paired again';

/** A client, and whether the machine refused its last introducer request for want of an unlock. */
interface HeldClient {
  readonly client: PluginClient;
  /** Replaced by a confirmed unlock: a call writes to the one it started with, so an answer from before is read by nobody. */
  lock: { held: boolean };
  /** What {@link IntroducerRegistry.request} hands out while this client is the one held. */
  request?: IntroducerRequest;
}

/**
 * ONE PAIRING OF ONE MACHINE, and the client held for it. Everything handed out (a request, a lane's lock) is bound to this
 * object, and an unpair or a re-pair empties it for good, so nothing kept from one pairing reaches the next.
 */
interface Pairing {
  held?: HeldClient | undefined;
}

/** What one transport's lanes ask and tell about the machine's lock, for the pairing the transport was made for. */
export interface IntroducerLock {
  /** Whether the machine's lock is what keeps a carrier from being introduced: what it answered last, never a guess. */
  held(): boolean;
  /** The machine confirmed this device's unlock: its lock keeps no carrier away any more. */
  confirmed(): void;
}

/** The clients Connections' half holds: one per pairing. */
export class IntroducerRegistry {
  readonly #pairings = new Map<string, Pairing>();

  /** This machine's pairing now, begun by whichever comes first: the transport's lanes or the client. */
  #pairing(daemonId: string): Pairing {
    const current = this.#pairings.get(daemonId);
    if (current !== undefined) return current;
    const begun: Pairing = {};
    this.#pairings.set(daemonId, begun);
    return begun;
  }

  /**
   * Holds `client` for this pairing, until another is attached or the pairing ends ({@link clearDaemon}), also while the
   * plugin list cannot be read: that is exactly when the way to the machine has to be introduced. A client judges every
   * call itself, and refuses them all once it is stopped.
   */
  attach(daemonId: string, client: PluginClient): void {
    const pairing = this.#pairing(daemonId);
    // The same client handed over again is the same client: what the machine's lock said still holds.
    if (pairing.held?.client !== client) pairing.held = { client, lock: { held: false } };
  }

  /** The machine was unpaired, or is being paired again: its client goes, and what its lock said with it. */
  clearDaemon(daemonId: string): void {
    const pairing = this.#pairings.get(daemonId);
    if (pairing === undefined) return;
    pairing.held = undefined;
    this.#pairings.delete(daemonId);
  }

  /**
   * ONE REAL READ OF THIS MACHINE: the reconnect loop's attempt. It is an ordinary `GET /v1/carriers` through the held
   * client, so it dials like any request. It says whether the machine ANSWERED — a 200 or the daemon's own refusal —
   * because a session that is already accepted carries the read with no new commit for the router to report, so the
   * answer itself is the one proof the machine is back. A call that never got an answer rejects, and with no client
   * held there is nothing to ask: neither is an answer.
   */
  async read(daemonId: string): Promise<boolean> {
    const client = this.#pairings.get(daemonId)?.held?.client;
    if (client === undefined) return false;
    try {
      await client.call('GET /v1/carriers');
    } catch (error) {
      if (error instanceof DaemonCallError && error.carrier !== true) return true;
      throw error;
    }
    return true;
  }

  /**
   * The request for this pairing, or `undefined` while no half of Connections holds a client for it. The same function for
   * as long as the same client is held, so a caller can tell that there is somebody new to ask through.
   */
  request(daemonId: string): IntroducerRequest | undefined {
    const pairing = this.#pairings.get(daemonId);
    const held = pairing?.held;
    if (held === undefined) return undefined;
    // Asked per call: who keeps a request asks through the client held then, which may have been replaced meanwhile.
    held.request ??= introducerRequest(() => {
      if (pairing?.held === undefined) throw new NobodyToAskError(PAIRING_OVER);
      return pairing.held;
    });
    return held.request;
  }

  /** The lock of this pairing, for one transport's lanes. */
  lock(daemonId: string): IntroducerLock {
    const pairing = this.#pairing(daemonId);
    return {
      held: () => pairing.held?.lock.held === true,
      confirmed: () => {
        if (pairing.held !== undefined) pairing.held.lock = { held: false };
      },
    };
  }
}
