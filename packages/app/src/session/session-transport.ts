import {
  type CarrierFate,
  type DaemonTransport,
  isCarrierDrop,
  isCarrierGone,
  markCarrierFate,
  type RawEvent,
  type SocketListeners,
  type TransportAnswer,
  type TransportRequest,
  type TransportSocket,
} from '../client/transport.ts';
import {
  type DeviceKeyRotation,
  RelayClientSession,
  RelaySessionError,
  RelayStreamRefusedError,
  type RelayClientSessionDependencies,
  type RelayClientSocket,
  type RelayStreamFrame,
  type RelayTunnelAnswer,
  type SessionDeviceClaim,
} from './session-client.ts';
import { isFenceRefusal, NO_PLACE, RELAY_PLACES_TAKEN } from './session-error.ts';
import { waitedForOn } from './of-page.ts';
import { type ExtraPlace, Places } from './places.ts';
import { sharingIdenticalReads } from './shared-reads.ts';
import {
  fromBase64Url,
  MAX_PLAINTEXT_BYTES,
  type PrivateKeyHandle,
  RELAY_ACCESS_LEASE_ENDED_CLOSE_CODE,
  RELAY_CLOSE_CODES,
  TUNNEL_BASE64URL_TRANSFER,
  TUNNEL_TRANSFER_ENCODING_HEADER,
  type RelayCrypto,
  toBase64Url,
} from './wire/index.ts';

/**
 * THE SEALED SESSION, AS THE GENERATED CLIENT'S TRANSPORT (§9.6, §4.8). Every call is a `req` inside a sealed
 * request session; the event stream and every socket route are each their own stream session. The daemon is
 * proved against the fingerprint the pairing pinned before anything is sent, and the device proves its grant by
 * signing each session's transcript with its non-extractable key: nothing on the wire replays.
 *
 * Connections chooses the carrier (§4.8) through a {@link CarrierDial}; the socket factory is injected at composition.
 */

export interface CarrierSocketEvents {
  readonly onBinary: (bytes: Uint8Array) => void;
  readonly onText: (text: string) => void;
  /** Replacement and pairing/preference fences are local verdicts, never fields read from a peer. */
  readonly onClose: (code: number, reason: string, identityReplaced?: true, localFence?: true) => void;
  /** This socket carries one live stream (an event or terminal stream), not request sessions. */
  readonly stream?: boolean;
  /** This session is opened for a request that changes something: a person pressed, and waits for the answer. */
  readonly act?: boolean;
  /** A stream the page can do without for a while: a full link is not dialled again for it (this page keeps its turn). */
  readonly extra?: boolean;
  /**
   * The page has moved to a better way, and this accepted session is still on the old one. Its owner opens the next one first
   * (a dial now goes the new way) and ends this one when nothing is under way on it. Nothing is lost if nobody does.
   */
  readonly onMove?: () => void;
}

/**
 * What a carrier that WALKS may add to the socket it hands one session. Both members are optional, so any plain
 * socket (the shell's own direct dial) is one, and a session over it behaves exactly as it always did.
 *
 * Today's rule (PWA `relay-carrier.ts`, `RelayUnsentError`): a session the daemon never accepted carried no request,
 * so even a write may try the next carrier, on a FRESH session — the old one's handshake belongs to the old carrier.
 * Only the session knows when the daemon accepted it, so it says so; only the carrier knows what is left to try.
 */
export interface CarrierWalkSocket extends RelayClientSocket {
  /** The daemon accepted the session on this socket (`ready()` resolved): this carrier carries. */
  accepted?(): void;
  /**
   * The session on this socket ended before the daemon accepted it. The dial for a fresh session on the walk's next
   * carrier, or `undefined` when there is none left (or the walk was retired).
   */
  onward?(): CarrierDial | undefined;
  /**
   * A request on the accepted session failed because the session ended under it (today's request path forgets the
   * remembered carrier then). A session that ended idle says nothing: the carrier is redialled first next time.
   */
  requestLost?(): void;
}

/** Opens one carrier socket for one session. */
export type CarrierDial = (events: CarrierSocketEvents) => CarrierWalkSocket;

/**
 * DEVICE-KEY ROTATION, THE SESSION LAYER'S PORT (`docs/design/zero-trust.md` B6; R248, R252). Access provides the one
 * implementation (its `KeyRotation`, beside its device claims); the session layer applies it, because only here are
 * the session that signs the proof and the request that carries it both in reach. Copied from today's
 * `DaemonCarrierRouter`: the unlock or step-up a due device sends carries a replacement key signed over the transcript
 * of the session carrying it, the answer settles that key, and a session the old key is refused on is tried ONCE with
 * the pending key, so a device whose answer was lost is never stranded.
 */
export interface RotatingSession {
  /** When the daemon wants this device's key replaced, or `undefined` when it asked for nothing. */
  rotateBy(): string | undefined;
  /** The NEW key's signature over this session's transcript. */
  signRotation(deviceId: string, newKey: PrivateKeyHandle, newPublicKey: string): Promise<DeviceKeyRotation>;
}

/** The part of a request a rotation reads and may amend: the body of an unlock or step-up. */
export interface RotationRequest {
  readonly method: string;
  readonly path: string;
  readonly body?: unknown;
}

/** A request, and whether it now carries a replacement key whose fate must be settled afterwards. */
export interface AmendedRotation<Request extends RotationRequest> {
  readonly request: Request;
  readonly rotated: boolean;
}

export interface SessionKeyRotation {
  /** Adds the replacement to an unlock or step-up when the session says it is due; anything else is untouched. */
  amend<Request extends RotationRequest>(
    session: RotatingSession,
    daemon: { readonly daemonId: string; readonly deviceId: string },
    request: Request,
  ): Promise<AmendedRotation<Request>>;
  /** The daemon answered a request that carried a rotation: promote the pending key on `keyRotated`, else discard. */
  settle(daemonId: string, answer: Pick<TransportAnswer, 'status' | 'body'>): Promise<void>;
  /** The pending key as a handle to sign a session with, or nothing when no rotation is in flight. */
  pending(daemonId: string): Promise<PrivateKeyHandle | undefined>;
  /** The old key was refused and the pending one opened a session: it is the key now. */
  promote(daemonId: string): Promise<void>;
  /** The pending key was refused too: the daemon never swapped. */
  discard(daemonId: string): Promise<void>;
}

/** A stream this side ends on purpose is a normal closure, never a drop. */
const NORMAL_CLOSE = 1000;
/**
 * The kernel's event BUS socket (`GET /v1/bus`, declared in the kernel manifest): one `{ name, payload }` frame per event
 * the caller's admission lets it discover. `/v1/events` is Ferrets' session journal stream and carries no plugin event.
 */
export const BUS_PATH = '/v1/bus';
/** Device Sync (`sync/resume.ts`): the ferret list and every chat's rows. */
const SYNC_PATH = '/v1/sync';

/** `4403` is the one code that means this device is not accepted (today's `deviceRefusal`). */
const deviceRefusal = (reason: unknown): boolean =>
  reason instanceof RelaySessionError && reason.code === RELAY_CLOSE_CODES.authRejected;

/** The relay refused a session: whatever its reason, the machine is there. */
const busy = (reason: unknown): boolean =>
  reason instanceof RelaySessionError && reason.code === RELAY_CLOSE_CODES.rendezvousBusy;

/**
 * The relay has no place left for a session of this machine. Its other `4429`s (too many dials in a minute, too many
 * sessions not proved yet) pass by themselves: no page has to close for them.
 */
const noPlace = (reason: unknown): boolean => busy(reason) && (reason as Error).message.includes(RELAY_PLACES_TAKEN);

/** How long the requests of a page wait before their one second dial: a page that reloads finds the places of its old self held. */
const PLACE_AGAIN_MS = 500;
const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

export interface SessionTransportOptions {
  readonly crypto: RelayCrypto;
  /** The fingerprint the pairing pinned. */
  readonly daemonId: string;
  readonly device: SessionDeviceClaim;
  /**
   * Reads the device claim again for every session this transport opens (today's `#claim`, per session), so a key
   * a rotation promoted is the key the next session proves with. Absent, every session proves {@link device}.
   */
  readonly claim?: () => Promise<SessionDeviceClaim | undefined>;
  /** Access's device-key rotation ({@link SessionKeyRotation}); absent, this transport never rotates. */
  readonly rotation?: SessionKeyRotation;
  readonly dial: CarrierDial;
  /**
   * An open session of another transport this one's requests may ride, asked before every attempt. While there is one
   * nothing is dialled; when it ends, the attempt after it opens this transport's own over {@link dial}. It is never
   * closed here.
   */
  readonly borrow?: () => OpenedSession | undefined;
  /** Waits; a test's own clock. */
  readonly wait?: (ms: number) => Promise<void>;
  /** The event stream route (the kernel's); frames are `{ name, payload }` JSON text, one event per frame. */
  readonly eventsPath?: string;
}

/**
 * Which request session carries a request: `bulk` for a body that has to travel in parts, `request` for everything
 * else (R532; moved from today's `requestLane`).
 *
 * A SESSION IS ONE CREDIT WINDOW AND ONE QUEUE, so a request waits behind every record queued ahead of it. A phone photo
 * is about eighty records; a few of them queued ahead of the fleet list's poll held it past its deadline, and a request
 * that misses its deadline retires the session it was on — the one carrying the uploads. Bodies that need parts
 * therefore share a session of their own, and the reads every panel polls never wait behind one.
 */
export type RequestLane = 'request' | 'bulk';

const requestLane = (body: string | undefined): RequestLane =>
  body !== undefined && body.length > MAX_PLAINTEXT_BYTES / 2 ? 'bulk' : 'request';

/** A body sent as JSON text; an answer read back as JSON when it parses, else kept as text. */
function encodeBody(body: unknown): string | undefined {
  if (body === undefined) return undefined;
  return typeof body === 'string' ? body : JSON.stringify(body);
}

/**
 * What an answer's body is: its bytes when the daemon sent a served file (`content-transfer-encoding: base64url`; a
 * gzip answer lost that header when the session client decompressed it), else the JSON it parsed to, else the text.
 * Bytes that are not valid unpadded base64url are a damaged answer and throw, never a fabricated body.
 */
export function answerBody(headers: Readonly<Record<string, string>>, text: string): unknown {
  if (headers[TUNNEL_TRANSFER_ENCODING_HEADER]?.toLowerCase() !== TUNNEL_BASE64URL_TRANSFER) return decodeBody(text);
  const bytes = fromBase64Url(text);
  if (bytes === null) throw new Error('the daemon sent a file that is not valid base64url');
  return bytes;
}

function decodeBody(text: string): unknown {
  if (text === '') return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

interface OpenedSession {
  readonly session: RelayClientSession;
  readonly socket: CarrierWalkSocket;
  /** The claim this session proved: the device id a rotation is signed for. */
  readonly device?: SessionDeviceClaim;
}

/** A person is looking at this app: a tab in the background polls, it does not use the device (the daemon's idle clock). */
const tabVisible = (): boolean => globalThis.document?.visibilityState === 'visible';

function openSession(
  options: SessionTransportOptions,
  dial: CarrierDial,
  mode: RelayClientSessionDependencies['mode'],
  onData?: (frame: RelayStreamFrame) => void,
  act = false,
  extra = false,
  onMove?: () => void,
  waits = false,
): OpenedSession {
  let session: RelayClientSession | undefined;
  const socket = dial({
    onBinary: bytes => void session?.receiveBinary(bytes),
    onText: text => session?.receiveText(text),
    onClose: (code, reason, replaced, localFence) => session?.carrierClosed(code, reason, replaced, localFence),
    ...(mode.kind === 'stream' ? { stream: true } : {}),
    ...(act ? { act: true } : {}),
    ...(extra ? { extra: true } : {}),
    ...(onMove === undefined ? {} : { onMove }),
  });
  session = new RelayClientSession({
    crypto: options.crypto,
    daemonId: options.daemonId,
    mode,
    socket,
    attended: tabVisible,
    ...(waits ? { waitedFor: () => waitedForOn(globalThis.location?.pathname ?? '', options.daemonId) } : {}),
    ...(onData === undefined ? {} : { onData }),
  });
  return { session, socket };
}

/**
 * A request session the daemon ACCEPTED, walking on to a fresh session over the carrier's next leg each time one ends
 * before acceptance (see {@link CarrierWalkSocket}). Nothing a request needs has left before acceptance, so the walk
 * is safe for a write too; once the daemon accepted, a failure is the session's and is never re-dialled here.
 */
async function acceptedSession(
  options: SessionTransportOptions,
  mode: RelayClientSessionDependencies['mode'],
  act: boolean,
  onMove: (opened: OpenedSession) => void,
  /** Whether the page on screen waits for answers on this session: not on the one that carries large bodies. */
  waits: boolean,
): Promise<OpenedSession> {
  let dial = options.dial;
  // A refusal seen on ANY leg wins over a later leg's carrier failure (today's `refused ||= deviceRefusal(reason)`):
  // the leg that refused is the one the pending key (R252) must be tried on, and it only is when this walk ends in it.
  let refused: unknown;
  for (;;) {
    const opened: OpenedSession = openSession(options, dial, mode, undefined, act, false, () => onMove(opened), waits);
    try {
      await opened.session.ready();
    } catch (reason) {
      if (refused === undefined && deviceRefusal(reason)) refused = reason;
      const onward = opened.socket.onward?.();
      if (onward === undefined) throw refused ?? reason;
      dial = onward;
      continue;
    }
    opened.socket.accepted?.();
    return opened;
  }
}

/** Said when the claim reader finds no key for this daemon any more (the pairing was removed under the transport). */
export const NO_DEVICE_KEY = 'this device no longer holds a key for this machine';

/** Requests under way on each request session, from the moment they chose it, and what happens at its last one. */
const underWay = new WeakMap<RelayClientSession, { count: number; whenIdle?: () => void }>();

/** Runs `send` as one request under way on `session`: a session the page has moved from ends with its last one. */
async function counted<T>(session: RelayClientSession, send: () => Promise<T>): Promise<T> {
  const held = underWay.get(session) ?? { count: 0 };
  underWay.set(session, held);
  held.count += 1;
  try {
    return await send();
  } finally {
    held.count -= 1;
    if (held.count === 0) held.whenIdle?.();
  }
}

/** Ends `session` once no request is under way on it, now or later. */
function endWhenIdle(session: RelayClientSession): void {
  const held = underWay.get(session) ?? { count: 0 };
  underWay.set(session, held);
  // A turn later: a request that was handed this session in the same moment has begun by then.
  held.whenIdle = () =>
    void setTimeout(() => {
      if (held.count === 0) session.close(MOVED);
    }, 0);
  if (held.count === 0) held.whenIdle();
}

/** Why a session on the way the page has moved from is ended. */
const MOVED = 'this page moved to another way';

const pairs = (query: Readonly<Record<string, string>> | undefined): readonly (readonly [string, string])[] =>
  Object.entries(query ?? {});

/**
 * A request failed: when its session ended under it, the carrier lost it (today's request path, which then forgets the
 * remembered carrier). The caller's own abort, or a session still live (an answer), says nothing about the carrier.
 */
function lostUnder(opened: OpenedSession, reason: unknown, signal: AbortSignal | undefined): void {
  if (signal?.aborted === true && reason === signal.reason) return;
  if (opened.session.live()) return;
  opened.socket.requestLost?.();
}

/** How many request ids stay in doubt (v4's `#unknownFatesRemembered`): a retry comes quickly or not at all. */
const DOUBTED_REMEMBERED = 64;

const REQUEST_ID_HEADER = 'x-fy-request-id';

/** The logical request id a retried act carries, or `undefined` for a request that has none (a read). */
function requestIdOf(request: TransportRequest): string | undefined {
  const value = request.headers?.[REQUEST_ID_HEADER];
  return typeof value === 'string' && value !== '' ? value : undefined;
}

export class SessionTransport implements DaemonTransport {
  readonly #options: SessionTransportOptions;
  readonly #reconnect = new Set<() => void>();
  /** One request session per lane (R532): the reads every panel polls, and the bodies that travel in parts. */
  readonly #sessions = new Map<RequestLane, Promise<OpenedSession>>();
  readonly #opened = new Map<RequestLane, number>();
  /** The ordinary request session once it was accepted, for {@link held}. */
  #accepted: OpenedSession | undefined;
  /** Every stream this transport opened and has not seen end, each as how to end it (R568). */
  readonly #streams = new Set<(reason: string) => void>();
  /** Request ids whose request may have been executed (an attempt that died after leaving), oldest first. */
  readonly #doubted = new Set<string>();
  /** Identical reads in flight are sent once (R519). */
  readonly #sharing = sharingIdenticalReads(request => this.#send(request));
  /** Which of this page's sessions goes first when the relay has too few places. */
  readonly #places = new Places([BUS_PATH, SYNC_PATH]);

  constructor(options: SessionTransportOptions) {
    this.#options = options;
  }

  /** The lane's live request session, or a new one when the last ended (a lease ran out, the carrier dropped). */
  #requestSession(lane: RequestLane, act = false): Promise<OpenedSession> {
    const borrowed = this.#options.borrow?.();
    if (borrowed !== undefined) return Promise.resolve(borrowed);
    const current = this.#sessions.get(lane);
    if (current === undefined) return this.#fresh(lane, act);
    return current.then(opened => {
      if (opened.session.live()) return opened;
      // Every read that waited on the session that ended comes here at once: the first opens the next one, the rest share it.
      return this.#sessions.get(lane) === current ? this.#fresh(lane, act) : this.#requestSession(lane, act);
    });
  }

  /** The claim the next session proves: read again per session when a reader was given. */
  async #claim(): Promise<SessionDeviceClaim> {
    if (this.#options.claim === undefined) return this.#options.device;
    const claim = await this.#options.claim();
    if (claim === undefined) throw new Error(NO_DEVICE_KEY);
    return claim;
  }

  /**
   * Opens one request session with the device key, and with the PENDING key once if the daemon refuses the first
   * (R252). Copied from today's `DaemonCarrierRouter.#openKeyed`: `4403` is what an old key earns from a daemon that
   * already swapped after a rotation whose answer was lost, so a refusal is followed by exactly one more attempt with
   * the replacement this browser kept before it sent it — accepted, and that key is promoted; refused as well, and
   * the daemon never took it, so it is discarded. Any OTHER failure of the second attempt is a fact about the
   * carrier, not about the key, so the pending key is kept for the next session and THAT failure is reported (never
   * the first `4403`, which would read as a refusal the daemon may not stand by).
   */
  async #openKeyed(act: boolean, lane: RequestLane): Promise<OpenedSession> {
    const device = await this.#claim();
    const waits = lane === 'request';
    try {
      return { ...(await acceptedSession(this.#options, { kind: 'auth', device }, act, this.#moved, waits)), device };
    } catch (refused) {
      const { rotation, daemonId } = this.#options;
      const pending = deviceRefusal(refused) ? await rotation?.pending(daemonId).catch(() => undefined) : undefined;
      if (rotation === undefined || pending === undefined) throw refused;
      const rotated = { ...device, key: pending };
      try {
        const opened = await acceptedSession(this.#options, { kind: 'auth', device: rotated }, act, this.#moved, waits);
        await rotation.promote(daemonId);
        return { ...opened, device: rotated };
      } catch (again) {
        // A second attempt that died on the CARRIER says nothing about the key: the pending key is kept for the next
        // session and the carrier's failure is what surfaces, never the first `4403` (a refusal the daemon may not
        // even stand by any more).
        if (!deviceRefusal(again)) throw again;
        await rotation.discard(daemonId);
        throw refused;
      }
    }
  }

  /**
   * {@link #openKeyed}, and once more for every extra stream of this page that gave its place up for it. The requests get
   * one more dial after {@link PLACE_AGAIN_MS} before the page counts as one without a place; one that is known to be gets none.
   */
  async #openPlaced(lane: RequestLane, act: boolean): Promise<OpenedSession> {
    let again = lane === 'request' && !this.#places.without(lane);
    for (;;) {
      try {
        return await this.#openKeyed(act, lane);
      } catch (reason) {
        if (!noPlace(reason)) throw reason;
        if (this.#places.give()) continue;
        if (again) {
          again = false;
          await (this.#options.wait ?? sleep)(PLACE_AGAIN_MS);
          if (!this.#sessions.has(lane)) throw reason;
          continue;
        }
        if (lane === 'request') this.#places.refused(lane);
        throw reason;
      }
    }
  }

  #fresh(lane: RequestLane, act: boolean): Promise<OpenedSession> {
    const needed = lane === 'request';
    if (needed && !act && this.#places.justRefused(lane))
      return Promise.reject(new RelaySessionError(NO_PLACE, RELAY_CLOSE_CODES.rendezvousBusy));
    if (needed) this.#places.want(lane);
    const ready = this.#openPlaced(lane, act);
    this.#sessions.set(lane, ready);
    ready.then(
      opened => {
        if (needed) this.#places.settled(lane);
        if (needed) this.#accepted = opened;
      },
      reason => {
        if (needed && !isCarrierGone(reason)) this.#places.settled(lane);
        else if (needed && !busy(reason)) this.#places.dropped(lane);
        if (this.#sessions.get(lane) === ready) this.#sessions.delete(lane);
      },
    );
    const opened = (this.#opened.get(lane) ?? 0) + 1;
    this.#opened.set(lane, opened);
    // Every session after a lane's first is a reconnect: the client re-reads the inventory before anything resumes.
    if (opened > 1) ready.then(() => this.#announceReconnect()).catch(() => {});
    return ready;
  }

  /**
   * The page moved, and `old` is still on the way it left. The requests' next session is opened FIRST and takes the lane when
   * it is there; what is under way on the old one ends on the old one, so nothing is sent twice and nobody waits. Large
   * bodies open theirs when one comes. A next one that does not open changes nothing.
   */
  readonly #moved = (old: OpenedSession): void => {
    for (const [lane, ready] of [...this.#sessions]) {
      void ready
        .then(async opened => {
          if (opened.session !== old.session || this.#sessions.get(lane) !== ready) return;
          if (lane === 'bulk') this.#sessions.delete(lane);
          else {
            const next = await this.#openKeyed(false, lane);
            if (this.#sessions.get(lane) !== ready) {
              next.session.close(MOVED);
              return;
            }
            this.#sessions.set(lane, Promise.resolve(next));
            this.#accepted = next;
          }
          endWhenIdle(opened.session);
        })
        .catch(() => undefined);
    }
  };

  /** The session that carries the requests, while it is open. */
  held(): OpenedSession | undefined {
    return this.#accepted?.session.live() === true ? this.#accepted : undefined;
  }

  #announceReconnect(): void {
    for (const listener of this.#reconnect) listener();
  }

  request(given: TransportRequest): Promise<TransportAnswer> {
    return this.#sharing(given);
  }

  /**
   * ONE REQUEST, ITS FAILURE TOLD WHERE IT DIED. A failure before `session.request` carried the record (no session to
   * open, a refused claim, a rotation that could not be amended) proves the request never left: `unsent`. A failure at
   * or after it may have been executed: `unknown`. A carrier failure is marked with that fate
   * ({@link markCarrierFate}), so the client can say "not sent — send it again" only when it is true.
   *
   * DELIVERY IS DECIDED ACROSS ATTEMPTS, NOT ONE (today's relay-carrier `#unknownFates`): the typed client retries a
   * request under the SAME request id, so an attempt that died after leaving, followed by one that never opened,
   * would otherwise read as proven unsent. An id that has ever been in doubt stays in doubt.
   */
  async #send(given: TransportRequest): Promise<TransportAnswer> {
    const id = requestIdOf(given);
    // Whether ANY attempt may have reached the daemon; `resent` is the one extra attempt this request is allowed.
    let left = false;
    let resent = false;
    for (;;) {
      let leftThis = false;
      try {
        return await this.#attempt(
          given,
          () => {
            leftThis = true;
          },
          () => {
            // The lease-lapse retry inside the attempt IS this request's one extra attempt.
            resent = true;
          },
        );
      } catch (reason) {
        // The session says its own request never left (still queued, or the session had already ended): that overrules
        // the optimistic `leftThis`, which only knows the record was handed to the session.
        const neverSent = reason instanceof RelaySessionError && reason.neverSent;
        left = left || (leftThis && !neverSent);
        if (!isCarrierGone(reason)) throw reason;
        if (!resent && this.#mayResend(given, reason, left, leftThis)) {
          resent = true;
          continue;
        }
        const doubted = left || (id !== undefined && this.#doubted.has(id));
        if (doubted && id !== undefined) this.#remember(id);
        const fate: CarrierFate = doubted ? 'unknown' : 'unsent';
        markCarrierFate(reason, fate);
        throw reason;
      }
    }
  }

  /**
   * THE RESEND RULE, once per request, for a carrier that died under it (a flow the path reset is only found out by
   * using it). Sent again on a fresh session, which the next attempt opens by itself:
   * - when it is PROVED the request never reached the daemon (the session ended while the record was still queued):
   *   any method, because nothing can have been done twice;
   * - otherwise only an idempotent read (GET/HEAD), which is safe to ask twice;
   * - NEVER a press (POST/PUT/PATCH/DELETE) on a guess: it keeps the "lost before it answered" sentence.
   * Never the router's own fence refusals ({@link isFenceRefusal}). Only a session's own end counts (a refusal, a queue-full or a deadline is not the carrier dying), and never after the
   * caller aborted. A second failure is final.
   */
  #mayResend(given: TransportRequest, reason: unknown, left: boolean, handedToSession: boolean): boolean {
    if (!(reason instanceof RelaySessionError) || given.signal?.aborted === true) return false;
    // A session that never opened was already walked over every carrier the person has: asking again at once would only
    // dial the same dead ones twice. The resend is for a carrier that WAS up and was found dead by this request.
    if (!handedToSession) return false;
    // The router's own fence (re-paired, new preference, republish) is a decision, not a dead carrier: walking again
    // meets it again.
    if (isFenceRefusal(reason)) return false;
    const id = requestIdOf(given);
    const inDoubt = left || (id !== undefined && this.#doubted.has(id));
    return !inDoubt || ['GET', 'HEAD'].includes(given.method.toUpperCase());
  }

  /** Remembers a request id as in doubt, most recent last; the oldest is forgotten past the bound. */
  #remember(id: string): void {
    this.#doubted.delete(id);
    this.#doubted.add(id);
    if (this.#doubted.size > DOUBTED_REMEMBERED) {
      const [oldest] = this.#doubted;
      this.#doubted.delete(oldest as string);
    }
  }

  async #attempt(given: TransportRequest, onLeaving: () => void, onResending: () => void): Promise<TransportAnswer> {
    const lane = requestLane(encodeBody(given.body));
    const act = !['GET', 'HEAD'].includes(given.method.toUpperCase());
    const session = await this.#requestSession(lane, act);
    return await counted(session.session, () => this.#attemptOn(session, lane, given, onLeaving, onResending));
  }

  async #attemptOn(
    session: OpenedSession,
    lane: RequestLane,
    given: TransportRequest,
    onLeaving: () => void,
    onResending: () => void,
  ): Promise<TransportAnswer> {
    const rotation = this.#options.rotation;
    const daemon = { daemonId: this.#options.daemonId, deviceId: (session.device ?? this.#options.device).deviceId };
    // AMENDED HERE, on the session that will carry the request (R248), because the rotation proof signs THAT
    // session's transcript and the daemon refuses it on any other. Only a read is ever sent again on another session
    // below, and an unlock or a step-up is a POST, so the proof is never carried to another.
    const amended =
      rotation === undefined
        ? { request: given, rotated: false }
        : await rotation.amend(session.session, daemon, given);
    const request = amended.request;
    const body = encodeBody(request.body);
    const headers = {
      ...(request.body === undefined || typeof request.body === 'string' ? {} : { 'content-type': 'application/json' }),
      ...request.headers,
    };
    const record = {
      method: request.method,
      path: request.path,
      ...(request.query === undefined ? {} : { query: pairs(request.query) }),
      ...(Object.keys(headers).length === 0 ? {} : { headers }),
      ...(body === undefined ? {} : { body }),
    };
    let answer: RelayTunnelAnswer;
    onLeaving();
    try {
      answer = await session.session.request(record, request.signal);
    } catch (reason) {
      // R244, copied from today's relay-carrier: a lapsed lease silently reopens a read ONCE.
      // A write may already have happened, and a revocation is final on every method.
      if (
        !(reason instanceof RelaySessionError) ||
        reason.code !== RELAY_ACCESS_LEASE_ENDED_CLOSE_CODE ||
        !['GET', 'HEAD'].includes(request.method.toUpperCase())
      ) {
        lostUnder(session, reason, request.signal);
        throw reason;
      }
      onResending();
      const fresh = await this.#requestSession(lane);
      try {
        answer = await counted(fresh.session, () => fresh.session.request(record, request.signal));
      } catch (again) {
        lostUnder(fresh, again, request.signal);
        throw again;
      }
    }
    const result = { status: answer.status, headers: answer.headers, body: answerBody(answer.headers, answer.body) };
    // Only an ANSWER settles the pending key. A request that died without one leaves it pending, which is the
    // recovery: the daemon may have swapped and the answer is what was lost (R252, {@link #openKeyed}).
    if (amended.rotated) await rotation?.settle(daemon.daemonId, result);
    return result;
  }

  events(listener: (event: RawEvent) => void, onClose: SocketListeners['onClose'], onOpen?: () => void): () => void {
    const path = this.#options.eventsPath ?? BUS_PATH;
    const stream = this.socket(path, {
      ...(onOpen === undefined ? {} : { onOpen }),
      moves: true,
      onFrame: frame => {
        if (typeof frame !== 'string') return;
        let value: unknown;
        try {
          value = JSON.parse(frame);
        } catch {
          return;
        }
        if (typeof value !== 'object' || value === null) return;
        const { name, payload } = value as { name?: unknown; payload?: unknown };
        if (typeof name === 'string' && name.length <= 128) listener({ name, payload });
      },
      onClose,
    });
    return () => stream.close();
  }

  socket(path: string, listeners: SocketListeners): TransportSocket {
    const url = new URL(path, 'http://session.invalid');
    const query = [...url.searchParams.entries()];
    const places = this.#places;
    const extra = listeners.extra !== undefined;
    /** The news and the rows: with the requests, what every page needs before any extra. */
    const needed = url.pathname === BUS_PATH || url.pathname === SYNC_PATH;
    /** An extra's turn among this page's sessions. */
    let turn: ExtraPlace | undefined;
    let closed = false;
    const end = (
      reason: string,
      code?: number,
      refusal?: { readonly status: number; readonly body: unknown },
    ): void => {
      if (closed) return;
      closed = true;
      coming?.close(MOVED);
      this.#streams.delete(shutdown);
      if (code === RELAY_CLOSE_CODES.rendezvousBusy) turn?.refused();
      else turn?.done();
      if (needed) {
        // Any refusal by the relay says that the machine is there: it takes "no place" neither back nor says it anew.
        if (code === RELAY_CLOSE_CODES.rendezvousBusy) places.want(url.pathname);
        else if (code !== undefined && isCarrierDrop(code)) places.dropped(url.pathname);
        else places.settled(url.pathname);
      }
      listeners.onClose(reason, code, refusal);
    };
    // The transport closing ends this stream too (R568), and says so: the page did not ask for it.
    const shutdown = (reason: string): void => {
      if (closed) return;
      closed = true;
      this.#streams.delete(shutdown);
      turn?.done();
      leave(NORMAL_CLOSE, reason);
      listeners.onClose(reason, NORMAL_CLOSE);
    };
    this.#streams.add(shutdown);
    const mode = (device: SessionDeviceClaim): RelayClientSessionDependencies['mode'] => ({
      kind: 'stream',
      device,
      path: url.pathname,
      ...(query.length === 0 ? {} : { query }),
    });
    // A stream closed while its session was still OPENING must not survive the daemon accepting it (R568): a session that
    // is not yet streaming is ended outright (which aborts the handshake), and one that opens afterwards is ended the
    // moment it does ({@link open}). Only a session already carrying the stream says so on the wire.
    let streaming = false;
    /** The stream's next session, while the page moves and until it carries. */
    let coming: RelayClientSession | undefined;
    const leave = (code?: number, reason?: string): void => {
      if (session === undefined) return;
      if (streaming) session.closeStream(code, reason);
      else session.close(reason);
    };
    const onData = (frame: RelayStreamFrame): void => {
      if (closed) return;
      listeners.onFrame(frame.kind === 'text' ? frame.text : frame.bytes);
    };
    // The close code a refused stream carried survives to the page (R567): a `4429` ceiling must not read as a drop.
    const failed = (error: unknown): void =>
      end(
        error instanceof Error ? error.message : String(error),
        error instanceof RelaySessionError ? error.code : undefined,
        error instanceof RelayStreamRefusedError ? { status: error.status, body: decodeBody(error.body) } : undefined,
      );
    const { rotation, daemonId } = this.#options;
    let session: RelayClientSession | undefined;
    /**
     * The page moved, and this stream's owner can take it up again anywhere (`moves`): the next session is opened first, and
     * the old one ends once the next one carries. What the next one said before that is handed over after `onOpen`, so
     * nothing is missed; a stream that does not open again stays where it is.
     */
    const moveOver = (): void => {
      if (closed || !streaming || coming !== undefined || listeners.moves !== true) return;
      const old = session;
      void this.#claim().then(
        device => {
          if (closed || session !== old || coming !== undefined) return;
          const held: RelayStreamFrame[] = [];
          let carries = false;
          const take = (frame: RelayStreamFrame): void => {
            if (carries) onData(frame);
            else held.push(frame);
          };
          const next = openSession(this.#options, this.#options.dial, mode(device), take, false, extra, moveOver);
          coming = next.session;
          next.session.ready().then(
            () => {
              if (coming !== next.session) return;
              coming = undefined;
              if (closed || session !== old) {
                next.session.close(MOVED);
                return;
              }
              next.session.onStreamClosed(closedWith => {
                if (session === next.session) end(closedWith.reason, closedWith.code);
              });
              session = next.session;
              next.socket.accepted?.();
              old?.closeStream(NORMAL_CLOSE, MOVED);
              listeners.onOpen?.();
              carries = true;
              for (const frame of held.splice(0)) onData(frame);
            },
            () => {
              if (coming === next.session) coming = undefined;
            },
          );
        },
        () => undefined,
      );
    };
    // A stream the daemon never opened carried nothing (a stream session sends no data before `stream-opened`), so it
    // walks on to a fresh session over the carrier's next leg exactly as a request session does. A stream the device
    // key is REFUSED on is tried once with the pending key, exactly as a request session is (R252, {@link #openKeyed}).
    const open = (dial: CarrierDial, device: SessionDeviceClaim, retry?: { readonly refused: unknown }): void => {
      const opened = openSession(this.#options, dial, mode(device), onData, false, extra, moveOver);
      session = opened.session;
      streaming = false;
      opened.session.onStreamClosed(closedWith => {
        // Left for its next one when the page moved: the stream goes on there.
        if (session === opened.session) end(closedWith.reason, closedWith.code);
      });
      opened.session.ready().then(
        () => {
          if (closed) {
            opened.session.close('the stream was closed before it opened');
            return;
          }
          streaming = true;
          if (needed) places.settled(url.pathname);
          turn?.opened();
          opened.socket.accepted?.();
          if (retry !== undefined) void rotation?.promote(daemonId).catch(() => undefined);
          listeners.onOpen?.();
        },
        (error: unknown) => {
          if (closed) return;
          if (retry !== undefined) {
            // Refused with the pending key too: the daemon never took it, and the first refusal is the answer. Any
            // other failure is the carrier's, so the pending key stays and that failure is what surfaces.
            const discarded = deviceRefusal(error) ? rotation?.discard(daemonId) : undefined;
            void Promise.resolve(discarded)
              .catch(() => undefined)
              .then(() => failed(deviceRefusal(error) ? retry.refused : error));
            return;
          }
          if (deviceRefusal(error) && rotation !== undefined) {
            void rotation
              .pending(daemonId)
              .catch(() => undefined)
              .then(pending => {
                if (closed) return;
                if (pending === undefined) failed(error);
                else open(this.#options.dial, { ...device, key: pending }, { refused: error });
              });
            return;
          }
          const onward = opened.socket.onward?.();
          if (onward !== undefined) {
            open(onward, device);
            return;
          }
          // No place on the relay: an extra stream of this page gives its own up, and this one is dialled again at once.
          if (!extra && noPlace(error) && (needed ? places.refused(url.pathname) : places.give())) {
            open(this.#options.dial, device);
            return;
          }
          failed(error);
        },
      );
    };
    const begin = (): void => {
      this.#claim().then(device => {
        if (!closed) open(this.#options.dial, device);
      }, failed);
    };
    const give = (): void => {
      if (closed) return;
      end(NO_PLACE, RELAY_CLOSE_CODES.rendezvousBusy);
      // Closed outright: a stream left politely keeps its place until the daemon has answered.
      session?.close(NO_PLACE);
    };
    // Told after this call has handed its socket back, as every other end of a stream is. Nothing was dialled, so it is no
    // refusal by the relay.
    const deny = (): void =>
      void setTimeout(() => {
        turn = undefined;
        give();
      }, 0);
    if (extra)
      turn = places.extra({
        run: begin,
        give,
        ...(listeners.extra === 'ask' ? { deny } : {}),
      });
    else {
      if (needed) places.want(url.pathname);
      begin();
    }
    return {
      send: frame =>
        session?.sendStream(
          typeof frame === 'string' ? { kind: 'text', text: frame } : { kind: 'bytes', bytes: frame },
        ),
      queued: () => session?.queuedBytes() ?? 0,
      close: (code, reason) => {
        if (closed) return;
        closed = true;
        this.#streams.delete(shutdown);
        turn?.done();
        if (needed) places.settled(url.pathname);
        leave(code, reason);
      },
    };
  }

  onReconnect(listener: () => void): () => void {
    this.#reconnect.add(listener);
    return () => this.#reconnect.delete(listener);
  }

  crowded(): boolean {
    return this.#places.crowded;
  }

  onCrowded(listener: () => void): () => void {
    return this.#places.onCrowded(listener);
  }

  /** Ends every session this transport owns: each request lane's, and every stream it opened and none has ended (R568). */
  close(): void {
    for (const ready of this.#sessions.values()) void ready.then(opened => opened.session.close()).catch(() => {});
    this.#sessions.clear();
    for (const shutdown of [...this.#streams]) shutdown('the transport was closed');
    this.#places.stop();
  }
}

/** Base64url helpers re-exported for the composition root (an app-session id is 16 random bytes). */
export { fromBase64Url, toBase64Url };
