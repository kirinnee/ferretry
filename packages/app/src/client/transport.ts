/**
 * THE ONE WAY THE APP REACHES A DAEMON (§9.6): a sealed session, opened by the session client
 * (`src/session/`), carried by whichever carrier Connections chose. Everything above this port is the generated
 * per-daemon client; nothing in the app sends a byte to a daemon any other way, so the hash guard in front of this
 * port cannot be walked around.
 *
 * There is no global network function anywhere in this package: the session client is constructed with an injected
 * socket factory at the composition root.
 */

import { DaemonReplacedError } from '../session/session-error.ts';

export interface TransportRequest {
  readonly method: string;
  /** The concrete path, parameters already substituted and encoded. */
  readonly path: string;
  readonly query?: Readonly<Record<string, string>>;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: unknown;
  readonly signal?: AbortSignal;
}

export interface TransportAnswer {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  /** The parsed JSON body, the text when the answer is not JSON, or the bytes of a served file (a `Uint8Array`). */
  readonly body: unknown;
}

/** One event as it came off the daemon's event stream: a name and an UNPARSED payload. */
export interface RawEvent {
  readonly name: string;
  readonly payload: unknown;
}

/** A live stream (an event stream, a terminal, a page). Bytes or text frames in, frames out. */
export interface TransportSocket {
  send(frame: string | Uint8Array): void;
  /**
   * Bytes accepted by `send` that have not left yet (a session is a flow-controlled stream: they wait for credit). Absent on a
   * socket that cannot say; a writer that can produce faster than the carrier drains reads it to hold its output back.
   */
  queued?(): number;
  /** Leave on purpose. The code and reason travel to the daemon (a deliberate leave is never spelled as a drop). */
  close(code?: number, reason?: string): void;
}

export interface SocketListeners {
  /** A person's explicit press, permitting the shell's ordinary passkey flow for THIS stream. */
  readonly confirm?: true;
  /**
   * A stream the page can do without for a while. It is dialled after the page's requests, news and rows, and gives its
   * place up for one of them when the relay is full: it then ends as a drop (`4429`), and its owner asks again as after any.
   * `wait` stays closed until it is its turn; `ask` ends at once with that drop instead, for a stream that is written to
   * (what is sent before a stream is open is lost).
   */
  readonly extra?: 'wait' | 'ask';
  /**
   * The stream can be taken up again on another session without anybody noticing: its owner says what it wants in `onOpen`,
   * from what it holds. When the page moves to a better way its next session is opened beside the old one, `onOpen` is called
   * AGAIN, and from there every frame is the new one's. Without it a stream stays on the way it was opened on until it ends.
   */
  readonly moves?: true;
  /** The daemon accepted the stream: from here a frame sent reaches it (a frame sent before is dropped). */
  readonly onOpen?: () => void;
  readonly onFrame: (frame: string | Uint8Array) => void;
  /**
   * The stream ended. `code` is the close code the daemon (or the carrier) ended it with — it is THIS code a caller
   * decides to reconnect on (`1008` is a refusal, not a drop) — and is absent when the stream never opened.
   */
  readonly onClose: (
    reason: string,
    code?: number,
    refusal?: { readonly status: number; readonly body: unknown },
  ) => void;
}

export interface DaemonTransport {
  request(request: TransportRequest): Promise<TransportAnswer>;
  /**
   * Opens the daemon's event stream; every event is handed over raw. `onOpen` fires when the daemon accepted the
   * stream (the feed is live from there to `onClose`, whose `code` is the close code the stream ended with and whose
   * `refusal` is the daemon's answer when it refused the stream, both as a socket's). Returns a cancel.
   */
  events(
    listener: (event: RawEvent) => void,
    onClose: (reason: string, code?: number, refusal?: { readonly status: number; readonly body: unknown }) => void,
    onOpen?: () => void,
  ): () => void;
  /** Opens one socket route (`GET /v1/.../stream`). */
  socket(path: string, listeners: SocketListeners): TransportSocket;
  /** Fires after a reconnect, before anything resumes: the client re-reads the inventory first (§9.6). */
  onReconnect(listener: () => void): () => void;
  /**
   * Ends every session this transport opened and every stream on it (R568). The shell calls it when the daemon is
   * unpaired, so nothing keeps a live session or a key after that. A transport that owns no session has none to end.
   */
  close?(): void;
  /** Too many pages of this machine are open for this one to have its requests, news and rows (the relay's eight places). */
  crowded?(): boolean;
  onCrowded?(listener: () => void): () => void;
}

/** A refused answer, thrown by the generated client. `code` is the daemon's machine code or `plugin_paused`. */
export class DaemonCallError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    /** The refusal's whole JSON body, for a route whose refusal carries a fact beside its sentence (a 409 naming
     *  the draft that holds the agent's box, the send that was typed but never shown, an in-flight inventory, a size). */
    readonly body?: unknown,
    /**
     * `true` when the call died on the CARRIER (the session closed, the rendezvous ended, a deadline passed) rather
     * than with an answer from the daemon (S12). A screen keeps its last good content through one, because the
     * connection model is already retrying; an answer, whatever its status, is news.
     */
    readonly carrier?: true,
    /** The failure this one stands for, kept so the original reason is never lost (S12). */
    cause?: unknown,
    /**
     * Whether the request that died on the carrier may have reached the daemon: `unsent` (proved not to have left, so
     * sending it again is safe and the person is told so) or `unknown` (it may have). Only a carrier outage carries
     * one; Conversation reads it off the chain (`carrierDelivery`).
     */
    readonly delivery?: CarrierFate,
  ) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'DaemonCallError';
  }
}

/** What is known of a request that died on the carrier: it never left (`unsent`), or it may have (`unknown`). */
export type CarrierFate = 'unsent' | 'unknown';

/**
 * The fate the session transport proved for a transport failure it threw. A side table keyed by the failure itself,
 * because the failure is a session error whose `name` the client reads ({@link isCarrierGone}) and so cannot be
 * wrapped. `unknown` is never downgraded: once a failure is in doubt it stays in doubt.
 */
const failureFates = new WeakMap<object, CarrierFate>();

/** Records the fate of a transport failure. A non-object has nowhere to be recorded and is left as it is. */
export function markCarrierFate(error: unknown, fate: CarrierFate): void {
  if (typeof error !== 'object' || error === null) return;
  if (failureFates.get(error) === 'unknown') return;
  failureFates.set(error, fate);
}

/** The fate {@link markCarrierFate} recorded for a failure, or `undefined` when none was proved. Total. */
export function carrierFateOf(error: unknown): CarrierFate | undefined {
  return typeof error === 'object' && error !== null ? failureFates.get(error) : undefined;
}

/** The machine code a carrier outage carries; no daemon says it. */
export const CARRIER_OUTAGE_CODE = 'carrier_outage';
/** The machine code a call carries when a session ended with the device-refused close (`4403`). */
export const DEVICE_REFUSED_CODE = 'device_refused';

/** Whether a failure is a carrier outage (S12): the call never got an answer. Total; reads one `cause` level too. */
export function isCarrierOutage(error: unknown): boolean {
  if (error instanceof DaemonCallError) return error.carrier === true;
  return error instanceof Error && error.cause instanceof DaemonCallError && error.cause.carrier === true;
}

/**
 * The close code the daemon ends a session with when it does not accept this device (the session wire's
 * `RELAY_CLOSE_CODES.authRejected`; a parity test pins the two together). The client layer reads it off a transport
 * failure without importing the wire.
 */
export const DEVICE_REFUSED_CLOSE_CODE = 4403;

/**
 * The close code a daemon ends a session with when it does not speak the version this app asked for (the session wire's
 * `RELAY_CLOSE_CODES.versionUnsupported`; a parity test pins the two together): the daemon's own "update this app".
 */
export const VERSION_UNSUPPORTED_CLOSE_CODE = 4426;

/** Whether a transport failure is the daemon saying it does not speak this app's version. Total. */
export function isVersionUnsupported(error: unknown): boolean {
  return (
    error instanceof Error &&
    error.name === 'RelaySessionError' &&
    (error as { readonly code?: unknown }).code === VERSION_UNSUPPORTED_CLOSE_CODE
  );
}

/** Whether a transport failure is the daemon saying it no longer accepts this device (revoked, or unused for too long). */
export function isDeviceRefusal(error: unknown): boolean {
  return (
    error instanceof Error &&
    error.name === 'RelaySessionError' &&
    (error as { readonly code?: unknown }).code === DEVICE_REFUSED_CLOSE_CODE
  );
}

/**
 * The close code the CARRIER WALK ends a session with when a direct or tunnel leg OPENED and its daemon answered `4404`
 * ("this daemon does not answer for that fingerprint"): somebody is at the address this device paired over and it is not
 * the daemon it paired. Only the internal error class proves this — a peer's numeric code never does. It is not in
 * the session wire's table. It is NOT a carrier outage: nothing is retried, and the shell says to pair again
 * (`docs/relay-protocol.md`, "A replaced daemon").
 */
export const DAEMON_REPLACED_CLOSE_CODE = 4405;

/** Whether a transport failure is the walk's proof that the daemon at this address is no longer the one paired. */
export function isDaemonReplaced(error: unknown): boolean {
  return error instanceof DaemonReplacedError;
}

/**
 * The session close codes that mean the CARRIER went away rather than the daemon answering (S12): the rendezvous had
 * no daemon on the route (`4404`), the claim timed out or was lost (`4402`, `4410`), the socket stopped answering
 * heartbeats (`4408`), it is full or the hosted relay is off, over capacity or over its bandwidth (`4429`, `4431`-`4433`),
 * its access lease ended (`4441`), or the rendezvous itself failed (`4500`). An untrusted wire `4405` is also an outage.
 * The replacement error class alone carries the local verdict. A parity test pins the other codes to the session
 * wire. Anything else — `4426` (the daemon's own "update this app"), the `4400`-class protocol and integrity codes,
 * `4403` — is an ANSWER or a defect, not an outage. `4440` is in neither list: it is carrier-gone only for a session
 * that was serving ({@link isCarrierGone}).
 */
const CARRIER_GONE_CLOSE_CODES: ReadonlySet<number> = new Set([
  4402, 4404, 4405, 4408, 4410, 4429, 4431, 4432, 4433, 4441, 4500,
]);

/** Whether a stream that ended with `code` was dropped by the carrier, so that its owner dials it again. */
export const isCarrierDrop = (code: number): boolean => code === 1006 || CARRIER_GONE_CLOSE_CODES.has(code);

/** The close code a daemon ends a session with once it has concluded (`RELAY_SESSION_CONCLUDED_CLOSE_CODE`; a parity test pins them). */
export const SESSION_CONCLUDED_CLOSE_CODE = 4440;

/**
 * Whether a transport failure says the call died on the carrier before any answer (S12): a close with no outcome (a
 * browser close code, `1006` included, is below 4000), one of the carrier-gone close codes above, a request that was never
 * sent, or a machine read that gave up waiting. A `4440` counts only when the session was `serving` (the request raced
 * another request's `endsSession`, so it has no outcome); before acceptance it is the protocol violation §14 names and
 * passes through unmarked. Total. Everything else (a refusal, a protocol error, a missing key, a plain `Error`) is not
 * an outage and keeps its own words.
 */
export function isCarrierGone(error: unknown): boolean {
  if (isDaemonReplaced(error)) return false;
  if (!(error instanceof Error)) return false;
  if (error.name === 'RelayRequestNotSentError' || error.name === 'MachineDeadlineError') return true;
  if (error.name !== 'RelaySessionError') return false;
  const { code, endedWhileServing } = error as { readonly code?: unknown; readonly endedWhileServing?: unknown };
  if (typeof code !== 'number') return false;
  if (code === SESSION_CONCLUDED_CLOSE_CODE) return endedWhileServing === true;
  return code < 4000 || CARRIER_GONE_CLOSE_CODES.has(code);
}

/** The machine code a call carries once the walk proved the daemon at this address is not the one paired ({@link DAEMON_REPLACED_CLOSE_CODE}). */
export const DAEMON_REPLACED_CODE = 'daemon_replaced';
/** What a call that died that way says; the shell's stop page says the rest. */
export const DAEMON_REPLACED_SENTENCE =
  'The machine at this address is not the one this browser paired with. It may have been reinstalled or replaced, so pair this browser with it again.';
