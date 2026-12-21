/** The session composition ports, shared by every mode. */
import type { ApiRequest, ApiResponse } from '../../contract/http.ts';
import type { Clock, Log } from '../../contract/ports.ts';
import type { SessionLayer, SessionMode, LinkDispatch } from '../../contract/session.ts';
import type { SocketUpgradeDecision } from '../../contract/socket.ts';
import type { DaemonSigningKey, SessionCrypto } from './wire/index.ts';
import type { AccessLeasePolicy } from './limits.ts';

/** The kernel's route table, as the one function a session's request needs from it. */
export type SessionDispatch = (request: ApiRequest) => Promise<ApiResponse>;

/**
 * The kernel's SOCKET route table, as the two questions a stream session needs from it: the same routes, the
 * same admission, the same per-capability guard as a direct upgrade (R217, R539). `reauthorize` is that
 * boundary asked again about a stream already open, on every renewal and every grant change.
 */
export interface StreamDispatch {
  upgrade(request: ApiRequest): Promise<SocketUpgradeDecision>;
  reauthorize(request: ApiRequest): boolean;
}

/** The session modes the layer may ask, read live: a mode that is off answers `undefined`. */
export type ModeLookup = (mode: 'device' | 'pair' | 'member' | 'guest') => SessionMode | undefined;

/**
 * What the session layer needs. Nothing here is a global: the clock and its timers, crypto and the identity
 * key are all injected, so a suite drives every deadline and lease by hand.
 */
export interface SessionLayerDeps {
  /** The crypto port (X25519, Ed25519 verify, HKDF, AES-256-GCM, randomness). */
  readonly crypto: SessionCrypto;
  /** The daemon identity key: public half, fingerprint and a signer (the kernel's identity-key store). */
  readonly identity: DaemonSigningKey;
  /** The session modes (`session.modes` hook), read on every credential and renewal. */
  readonly modes: ModeLookup;
  /**
   * The `link` mode (§18), read live like `modes`. Its own dependency rather than a key of `modes` until the gate provides host keys
   * through a hook of its own: absent or `undefined` is a mode that is off.
   */
  readonly linkMode?: () => SessionMode | undefined;
  /** The kernel's dispatcher (admission, then the route). */
  readonly dispatch: SessionDispatch;
  /** The kernel's socket table, for stream sessions. */
  readonly sockets: StreamDispatch;
  /** What serves host links (§18). Absent: a `link` credential is refused like an unknown holder. */
  readonly links?: LinkDispatch;
  /** `nowMs` for lease arithmetic and `after` for the deadline, lease and renewal timers. */
  readonly clock: Pick<Clock, 'nowMs' | 'after'>;
  /** The lease and its cap. Absent means {@link DEFAULT_ACCESS_LEASE_POLICY}. */
  readonly lease?: AccessLeasePolicy;
  /**
   * Keeps the name a person typed on the pair screen as this machine's name, when it has none of its owner's yet, and
   * answers the name the machine goes by afterwards, whoever set it. Asked only after a code was accepted.
   */
  readonly nameMachine?: (name: string) => Promise<string>;
  /**
   * Where a session that ends on a record this daemon could not read says so (the kind and the shape of what was
   * wrong, never a value). Absent means silence, as before.
   */
  readonly log?: Log;
}

/** What the layer is doing, for a surface that has to say whether this daemon is reachable at all. */
export interface SessionLayerReport {
  readonly sessions: number;
  readonly preCredential: number;
  /** The last refusal the layer made. Absent is "nothing has gone wrong yet". Never names a holder. */
  readonly lastRefusal?: string;
}

/** The layer as the kernel holds it: the carrier side, plus a report, a mode shutdown and a full close. */
export interface SessionLayerHost extends SessionLayer {
  report(): SessionLayerReport;
  /** A mode went away (turned off, failed): every session it verified ends with the one refusal (§4.13). */
  endMode(mode: 'device' | 'pair' | 'member' | 'guest' | 'link'): void;
  /** Release every session, sealing the shutdown verdict before carrier teardown. */
  close(): Promise<void>;
}
