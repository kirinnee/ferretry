/**
 * THE BROWSER HALF OF THE WEBRTC CARRIER (`docs/relay-protocol.md` §16).
 *
 * One peer connection per daemon, and one data channel per session on it. The first dial negotiates:
 * it opens the first channel (an offer needs one to describe), gathers within §16's bounds, sends the
 * offer through a session that already reaches the daemon (the relay, usually), sets the answer, and
 * waits — at most {@link WEBRTC_CONNECT_DEADLINE_MS} from the answer — for that channel to open.
 * Every later dial opens another channel on the same connection, which costs no signalling at all.
 *
 * WHAT A DIAL HANDS BACK is the same message socket every carrier hands the session
 * (`RelayCarrierSocket`), so the handshake, device proof and records run unchanged over it. The router
 * installs its handlers in the turn the dial resolves, and the daemon sends `ready` the moment a channel
 * opens, so messages that arrive before the socket is announced are held and delivered after `onOpen`.
 *
 * WHY A DIAL FAILS, AND WHAT IT SAYS. A refused or failed dial rejects with a sentence the carrier
 * walk shows verbatim beside the fallback it took — "WebRTC was not reachable (no direct path found in 8 s…)" —
 * so the Connection status names the reason, never just the carrier it fell back to.
 *
 * A PATH THAT DIED IS RENEGOTIATED, NEVER RESTARTED. libdatachannel refuses an ICE restart (§16, "When
 * the network changes"), so a connection that failed, closed, or could not open a new channel in time
 * is dropped, and the next dial negotiates a fresh one over the network the device is on now.
 *
 * ONE SESSION NEVER ENDS THE OTHERS. A dial that is given up ends its own channel; a negotiation several dials wait for is
 * given up with the last of them; and a channel that will not open drops the connection only when nothing at all was heard
 * on it meanwhile, because a path that still carries the other sessions is alive.
 *
 * A SILENT PATH IS NOT KEPT. A browser says a channel is open the moment it is asked for, also over a path that died, and
 * needs half a minute to say so itself. So what the daemon always answers at once (a new channel, a ping) is noted when it goes out, and
 * a connection is silent once such a question is open for {@link WEBRTC_SILENT_AFTER_MS}, or longer on a line whose own pongs
 * took longer, with nothing at all heard on the connection since. A session that closes because its own deadline passed
 * then takes the connection with it, and the next dial makes a new one. A session that is merely left does so only when it
 * was the last one: the others have their own pings.
 */

import { HEARTBEAT_REQUEST, HEARTBEAT_RESPONSE } from '@ferretry/app';
import {
  DEFAULT_WEBRTC_ICE_SERVERS,
  WEBRTC_CONNECT_DEADLINE_MS,
  WEBRTC_GATHER_CAP_MS,
  WEBRTC_GATHER_REFLEXIVE_GRACE_MS,
  WEBRTC_SESSION_CHANNEL_LABEL,
  WebRtcOfferAnswerSchema,
  WebRtcOfferRequestSchema,
} from '../../contract/index.ts';
import { KEEPALIVE_DEADLINE_CAP_MS, NO_HEARTBEAT, NO_SESSION, RTT_WINDOW, silentAfterMs } from './keepalive-timing.ts';
export interface RelayCarrierSocket {
  send(bytes: Uint8Array): void;
  sendText(text: string): void;
  close(code?: number, reason?: string): void;
  onOpen: (() => void) | null;
  onText: ((text: string) => void) | null;
  onBinary: ((bytes: Uint8Array) => void) | null;
  onClose: ((code: number, reason: string) => void) | null;
}

/** How long a channel on an already connected peer may take to open before the peer is presumed dead. */
export const WEBRTC_CHANNEL_OPEN_DEADLINE_MS = 4_000;

/** The least time a question the daemon answers at once is open before the connection counts as silent: just under the shortest wait for a pong (4 s). */
export const WEBRTC_SILENT_AFTER_MS = 3_500;

/** This much of the page's own traffic, waiting to leave or just arrived, explains a slow answer: the line is full, not slow. */
export const OWN_TRAFFIC_BYTES = 64 * 1024;
/** What was on the line this long before a ping went out may still have been in its way. */
const OWN_TRAFFIC_BEFORE_MS = 5_000;

/** The code a channel that closed without its session's `closed` is reported with: it ended abnormally. */
const ABNORMAL_CLOSURE = 1006;

/** The slice of `RTCDataChannel` this module drives. */
export interface WebRtcDataChannelLike {
  readonly readyState: string;
  binaryType: string;
  /** Bytes handed to `send` that have not left yet. */
  readonly bufferedAmount?: number;
  send(data: ArrayBuffer | string): void;
  close(): void;
  onopen: (() => void) | null;
  onclose: (() => void) | null;
  onmessage: ((event: { readonly data: unknown }) => void) | null;
}

/** The slice of `RTCPeerConnection` this module drives. */
export interface WebRtcPeerLike {
  readonly connectionState: string;
  readonly iceGatheringState: string;
  readonly localDescription: { readonly sdp: string } | null;
  createDataChannel(label: string, init: { readonly ordered: boolean }): WebRtcDataChannelLike;
  createOffer(): Promise<{ readonly type: string; readonly sdp?: string }>;
  setLocalDescription(description: { readonly type: string; readonly sdp?: string }): Promise<void>;
  setRemoteDescription(description: { readonly type: 'answer'; readonly sdp: string }): Promise<void>;
  getStats(): Promise<Iterable<[string, unknown]> | Map<string, unknown>>;
  close(): void;
  onicecandidate: ((event: { readonly candidate: { readonly type?: string | null } | null }) => void) | null;
  onicegatheringstatechange: (() => void) | null;
  onconnectionstatechange: (() => void) | null;
}

type WebRtcPeerFactory = (configuration: {
  readonly iceServers: readonly { readonly urls: string }[];
}) => WebRtcPeerLike;

/** What the daemon said to an offer: its answer, or the sentence a person is shown instead. */
export type WebRtcSignalOutcome =
  | { readonly kind: 'answered'; readonly sdp: string }
  | { readonly kind: 'refused'; readonly reason: string };

/** Sends one offer through a session that already reaches the daemon (§16, "Signalling"). */
export type WebRtcSignaller = (offerSdp: string, signal: AbortSignal) => Promise<WebRtcSignalOutcome>;

export interface WebRtcTimers {
  setTimeout(action: () => void, milliseconds: number): unknown;
  clearTimeout(handle: unknown): void;
  /** Milliseconds that only ever go forward. */
  now(): number;
}

export interface WebRtcCarrierDependencies {
  readonly createPeer: WebRtcPeerFactory;
  readonly signal: WebRtcSignaller;
  readonly iceServers: readonly string[];
  readonly timers: WebRtcTimers;
}

/** Fewer connectivity checks than this say nothing about loss. */
const ICE_CHECKS_MIN = 5;

/** The sentence a dial that ran out of time rejects with. */
export const WEBRTC_NO_PATH_REASON = `no direct path found in ${WEBRTC_CONNECT_DEADLINE_MS / 1_000} s — this network may block peer-to-peer connections`;

/** The sentence a dial the router abandoned rejects with. */
const WEBRTC_CANCELLED_REASON = 'the WebRTC attempt was cancelled';

/**
 * Starts holding what a new channel receives, from the moment it is created.
 *
 * A browser may deliver a channel's `open` and its first message in the SAME task — measured in Chrome:
 * on a peer that is already connected, the daemon's `ready` arrives with the channel's own opening — so
 * a handler attached after `open` resolves would never see it, and the session would wait out its
 * handshake deadline for a frame that already came.
 */
function holdMessages(channel: WebRtcDataChannelLike, path: Path): unknown[] {
  const held: unknown[] = [];
  channel.binaryType = 'arraybuffer';
  channel.onmessage = event => {
    path.heard(event.data);
    held.push(event.data);
  };
  return held;
}

/**
 * What is known of ONE connection's path from the channels on it: whether it speaks, and which sessions end with it (a browser
 * that closes a connection tells its own channels nothing).
 */
class Path {
  /** Counts every message on every channel: whether the path spoke while something else was waited for. */
  heardCount = 0;
  /** The oldest question the daemon answers at once that nothing at all was heard since, and whether it is old enough to say so. */
  #question: { old: boolean; readonly timer: unknown } | undefined;
  readonly #ends = new Set<() => void>();
  /** The last round trips the pongs on this connection took. */
  #rtts: readonly number[] = [];
  readonly #channels = new Set<WebRtcDataChannelLike>();
  /** When the page's own bytes were last seen waiting to leave. */
  #queuedAt = Number.NEGATIVE_INFINITY;
  /** What arrived lately, second by second. */
  #arrived: { readonly at: number; bytes: number }[] = [];

  constructor(
    private readonly timers: WebRtcTimers,
    /** The path is silent: the connection goes. */
    private readonly silent: () => void,
  ) {}

  /** Something arrived on a channel. */
  heard(data: unknown): void {
    this.heardCount += 1;
    this.#settled();
    const bytes = data instanceof ArrayBuffer ? data.byteLength : 0;
    const now = this.timers.now();
    const last = this.#arrived.at(-1);
    if (last !== undefined && now - last.at < 1_000) last.bytes += bytes;
    else
      this.#arrived = [
        ...this.#arrived.filter(one => now - one.at < 2 * KEEPALIVE_DEADLINE_CAP_MS),
        { at: now, bytes },
      ];
  }

  /** A session's channel is open: what waits on it is the page's own traffic. */
  carries(channel: WebRtcDataChannelLike): void {
    this.#channels.add(channel);
  }

  /** Looks at what waits to leave: asked as a ping goes out and as its answer comes. */
  #look(): void {
    let waiting = 0;
    for (const channel of this.#channels) waiting += channel.bufferedAmount ?? 0;
    if (waiting >= OWN_TRAFFIC_BYTES) this.#queuedAt = this.timers.now();
  }

  /** Whether the page's own traffic was in the way of an answer that took `ms` and has just come. */
  busy(ms: number): boolean {
    this.#look();
    const from = this.timers.now() - ms - OWN_TRAFFIC_BEFORE_MS;
    if (this.#queuedAt >= from) return true;
    return this.#arrived.reduce((sum, one) => (one.at >= from ? sum + one.bytes : sum), 0) >= OWN_TRAFFIC_BYTES;
  }

  /** A pong came: how long it took. One that took longer than any ping may wait measured a page that slept, not the line. */
  measured(ms: number): void {
    if (ms > KEEPALIVE_DEADLINE_CAP_MS) return;
    this.#rtts = [...this.#rtts, ms].slice(-RTT_WINDOW);
  }

  /** What was asked last is open for longer than this line ever takes. */
  get isSilent(): boolean {
    return this.#question?.old === true;
  }

  /** Something the daemon answers at once went out. */
  asked(): void {
    this.#look();
    if (this.#question !== undefined) return;
    const question = {
      old: false,
      timer: this.timers.setTimeout(
        () => {
          question.old = true;
        },
        silentAfterMs(this.#rtts, WEBRTC_SILENT_AFTER_MS),
      ),
    };
    this.#question = question;
  }

  /** `end` is called when the connection goes. */
  holds(end: () => void): void {
    this.#ends.add(end);
  }

  /** A session is over; `waited`: because its own deadline passed, not because somebody left it. */
  left(end?: () => void, waited = false, channel?: WebRtcDataChannelLike): void {
    if (channel !== undefined) this.#channels.delete(channel);
    if (end !== undefined) this.#ends.delete(end);
    if ((waited || this.#ends.size === 0) && this.isSilent) this.silent();
  }

  /** The connection is gone: so is every session still on it. */
  gone(): void {
    this.#settled();
    const ends = [...this.#ends];
    this.#ends.clear();
    for (const end of ends) end();
  }

  #settled(): void {
    if (this.#question !== undefined) this.timers.clearTimeout(this.#question.timer);
    this.#question = undefined;
  }
}

/** Wraps one open data channel as the socket the session runs on; `held` is what arrived before it. */
function channelSocket(
  channel: WebRtcDataChannelLike,
  timers: WebRtcTimers,
  held: unknown[],
  path: Path,
): RelayCarrierSocket {
  let ended = false;
  let announced = false;
  /** When each ping without its pong yet went out: the daemon answers them in order. */
  const pings: number[] = [];
  const socket: RelayCarrierSocket = {
    onOpen: null,
    onText: null,
    onBinary: null,
    onClose: null,
    // Copied onto its own buffer, as the WebSocket adapter does: a view over a shared buffer is not a
    // frame `send` may take, and a frame handed in from anywhere carries no proof that it is not one.
    send: bytes => {
      if (!ended) channel.send(new Uint8Array(bytes).buffer);
    },
    sendText: text => {
      if (ended) return;
      if (text === HEARTBEAT_REQUEST) {
        path.asked();
        pings.push(timers.now());
      }
      channel.send(text);
    },
    // A data channel carries no close code. The session ends its side with a sealed record or a
    // `closed` it already sent, so closing the channel is all that is left to do.
    close: (_code, reason) => {
      if (ended) return;
      ended = true;
      channel.close();
      path.left(gone, reason === NO_HEARTBEAT || reason === NO_SESSION, channel);
    },
  };
  const gone = (): void => {
    if (ended) return;
    ended = true;
    path.left(gone, false, channel);
    socket.onClose?.(ABNORMAL_CLOSURE, 'the peer-to-peer channel closed');
  };
  path.holds(gone);
  path.carries(channel);
  const deliver = (data: unknown): void => {
    if (typeof data === 'string') socket.onText?.(data);
    else if (data instanceof ArrayBuffer) socket.onBinary?.(new Uint8Array(data));
    else {
      // Neither text nor bytes is no message this protocol defines; the channel is not one to keep
      // listening to.
      ended = true;
      channel.close();
      path.left(gone, false, channel);
      socket.onClose?.(ABNORMAL_CLOSURE, 'the peer-to-peer channel delivered a message of an unknown type');
    }
  };
  channel.onmessage = event => {
    path.heard(event.data);
    const pinged = event.data === HEARTBEAT_RESPONSE ? pings.shift() : undefined;
    if (pinged !== undefined) path.measured(timers.now() - pinged);
    if (announced) deliver(event.data);
    else held.push(event.data);
  };
  channel.onclose = gone;
  // Announced only after the dial has resolved and the router has installed its handlers.
  timers.setTimeout(() => {
    announced = true;
    socket.onOpen?.();
    for (const data of held.splice(0)) if (!ended) deliver(data);
  }, 0);
  return socket;
}

/** One negotiation, and the dials that wait for it: it is given up with the last of them. */
interface Negotiation {
  readonly done: Promise<Negotiated>;
  readonly abort: AbortController;
  waiting: number;
}

interface Negotiated {
  readonly peer: WebRtcPeerLike;
  readonly first: WebRtcDataChannelLike;
  /** What the first channel received before a dial claimed it. */
  readonly held: unknown[];
}

/** The peer-to-peer path to ONE daemon: the connection it is on now, and the dials that use it. */
export class WebRtcCarrier {
  #peer: WebRtcPeerLike | undefined;
  #negotiating: Negotiation | undefined;
  readonly #paths = new WeakMap<WebRtcPeerLike, Path>();

  constructor(private readonly deps: WebRtcCarrierDependencies) {}

  /** One socket for one session, or a rejection carrying the sentence the walk shows. */
  async dial(signal: AbortSignal): Promise<RelayCarrierSocket> {
    // An attempt abandoned before it started negotiates nothing: an abort that already happened fires
    // no event, so nothing below would ever hear it.
    if (signal.aborted) throw new Error(WEBRTC_CANCELLED_REASON);
    const peer = this.#peer;
    if (peer !== undefined && peer.connectionState === 'connected') {
      const channel = peer.createDataChannel(WEBRTC_SESSION_CHANNEL_LABEL, { ordered: true });
      const path = this.#path(peer);
      const held = holdMessages(channel, path);
      const before = path.heardCount;
      path.asked();
      try {
        await this.#opened(channel, WEBRTC_CHANNEL_OPEN_DEADLINE_MS, signal, () => {
          // The other sessions were heard meanwhile, or the line always takes this long: only this channel is too slow.
          if (path.heardCount !== before || !path.isSilent)
            return 'the peer-to-peer connection was too slow to open another channel';
          // A connection that cannot open a channel in time is presumed dead (a changed network, often,
          // which its state has not caught up with): drop it so the next dial negotiates afresh.
          this.#drop(peer);
          return 'the peer-to-peer connection stopped answering';
        });
      } catch (error) {
        channel.close();
        path.left();
        throw error;
      }
      return channelSocket(channel, this.deps.timers, held, path);
    }
    const negotiated = await this.#negotiated(signal);
    if (this.#peer === negotiated.peer && !this.#claimed.has(negotiated.first)) {
      this.#claimed.add(negotiated.first);
      return channelSocket(negotiated.first, this.deps.timers, negotiated.held, this.#path(negotiated.peer));
    }
    // Another dial took the channel the negotiation opened; this one opens its own on the same peer.
    return await this.dial(signal);
  }

  #path(peer: WebRtcPeerLike): Path {
    let path = this.#paths.get(peer);
    if (path === undefined) {
      path = new Path(this.deps.timers, () => this.#drop(peer));
      this.#paths.set(peer, path);
    }
    return path;
  }

  /** The one negotiation, joined by every dial that arrives while it runs; a dial given up leaves it to the others. */
  async #negotiated(signal: AbortSignal): Promise<Negotiated> {
    let running = this.#negotiating;
    if (running === undefined) {
      const abort = new AbortController();
      const started: Negotiation = {
        abort,
        waiting: 0,
        done: this.#negotiate(abort.signal).finally(() => {
          if (this.#negotiating === started) this.#negotiating = undefined;
        }),
      };
      running = started;
      this.#negotiating = started;
    }
    const joined = running;
    joined.waiting += 1;
    return await new Promise<Negotiated>((resolve, reject) => {
      const leave = (): void => {
        joined.waiting -= 1;
        if (joined.waiting === 0) this.#giveUp(joined);
        reject(new Error(WEBRTC_CANCELLED_REASON));
      };
      signal.addEventListener('abort', leave, { once: true });
      joined.done.then(resolve, reject).finally(() => signal.removeEventListener('abort', leave));
    });
  }

  /** Nobody waits for it any more: the next dial starts its own rather than joining one that is ending. */
  #giveUp(negotiation: Negotiation): void {
    if (this.#negotiating === negotiation) this.#negotiating = undefined;
    negotiation.abort.abort();
  }

  /** The round trip of the path in use, in milliseconds, or `undefined` when there is none to measure. */
  async rttMs(): Promise<number | undefined> {
    const peer = this.#peer;
    if (peer === undefined) return undefined;
    let pairs: number | undefined;
    for (const [, report] of await peer.getStats()) {
      const pair = report as { type?: string; state?: string; nominated?: boolean; currentRoundTripTime?: number };
      if (
        pair.type === 'candidate-pair' &&
        pair.state === 'succeeded' &&
        typeof pair.currentRoundTripTime === 'number'
      ) {
        pairs = Math.round(pair.currentRoundTripTime * 1_000);
        if (pair.nominated === true) return pairs;
      }
    }
    return pairs;
  }

  /**
   * The share of this path's connectivity checks that went unanswered, in whole percent — the one real loss figure a
   * data channel's path has (RTP loss statistics exist only for audio and video, and SCTP resends hide a lost packet).
   * It reads the browser's own counters (`getStats`): nothing is sent. `undefined` without a path, without the counters
   * (not every browser has them) or before enough checks were sent to say.
   */
  async lossPercent(): Promise<number | undefined> {
    const peer = this.#peer;
    if (peer === undefined) return undefined;
    let loss: number | undefined;
    for (const [, report] of await peer.getStats()) {
      const pair = report as {
        type?: string;
        state?: string;
        nominated?: boolean;
        requestsSent?: number;
        responsesReceived?: number;
      };
      if (pair.type !== 'candidate-pair' || pair.state !== 'succeeded') continue;
      if (typeof pair.requestsSent !== 'number' || typeof pair.responsesReceived !== 'number') continue;
      if (pair.requestsSent < ICE_CHECKS_MIN) continue;
      // One check may be in flight right now: it is not lost yet.
      const unanswered = Math.max(0, pair.requestsSent - 1 - pair.responsesReceived);
      loss = Math.round((unanswered / pair.requestsSent) * 100);
      if (pair.nominated === true) return loss;
    }
    return loss;
  }

  /** Close the connection: the device was unpaired, or the person chose a carrier without WebRTC. */
  close(): void {
    if (this.#negotiating !== undefined) this.#giveUp(this.#negotiating);
    const peer = this.#peer;
    if (peer !== undefined) this.#drop(peer);
  }

  /** Whether there is a connection now that a session needs no offer for. */
  standing(): boolean {
    return this.#peer?.connectionState === 'connected';
  }

  /** Whether the page's own traffic explains an answer that took `ms` and has just come. */
  busy(ms: number): boolean {
    return this.#peer !== undefined && this.#path(this.#peer).busy(ms);
  }

  readonly #claimed = new WeakSet<WebRtcDataChannelLike>();

  #drop(peer: WebRtcPeerLike): void {
    if (this.#peer === peer) this.#peer = undefined;
    peer.close();
    this.#paths.get(peer)?.gone();
  }

  async #negotiate(signal: AbortSignal): Promise<Negotiated> {
    const peer = this.deps.createPeer({ iceServers: this.deps.iceServers.map(urls => ({ urls })) });
    try {
      const first = peer.createDataChannel(WEBRTC_SESSION_CHANNEL_LABEL, { ordered: true });
      const held = holdMessages(first, this.#path(peer));
      peer.onconnectionstatechange = () => {
        if (peer.connectionState === 'failed' || peer.connectionState === 'closed') this.#drop(peer);
      };
      const gathered = this.#gathered(peer);
      await peer.setLocalDescription(await peer.createOffer());
      await gathered;
      const offer = peer.localDescription;
      if (offer === null) throw new Error('this browser produced no WebRTC offer');
      const answer = await this.deps.signal(offer.sdp, signal);
      if (answer.kind === 'refused') throw new Error(answer.reason);
      // The deadline is ICE's, counted from the answer: signalling is a request on a carrier that already
      // has its own bounds, and charging its round trip to the path search failed WebRTC on exactly the
      // slow introductions (a direct timeout, then a relay session) it exists to rescue.
      const deadline = this.#opened(first, WEBRTC_CONNECT_DEADLINE_MS, signal, () => WEBRTC_NO_PATH_REASON);
      await peer.setRemoteDescription({ type: 'answer', sdp: answer.sdp });
      await deadline;
      if (signal.aborted) throw new Error(WEBRTC_CANCELLED_REASON);
      this.#peer = peer;
      return { peer, first, held };
    } catch (error) {
      peer.close();
      throw error;
    }
  }

  /** Resolves at §16's first gathering bound: complete, a grace after the first srflx, or the cap. */
  #gathered(peer: WebRtcPeerLike): Promise<void> {
    const { timers } = this.deps;
    return new Promise<void>(resolve => {
      let grace: unknown;
      const cap = timers.setTimeout(done, WEBRTC_GATHER_CAP_MS);
      function done(): void {
        timers.clearTimeout(cap);
        if (grace !== undefined) timers.clearTimeout(grace);
        resolve();
      }
      peer.onicegatheringstatechange = () => {
        if (peer.iceGatheringState === 'complete') done();
      };
      peer.onicecandidate = event => {
        if (event.candidate === null) done();
        else if (grace === undefined && event.candidate.type === 'srflx')
          grace = timers.setTimeout(done, WEBRTC_GATHER_REFLEXIVE_GRACE_MS);
      };
    });
  }

  /** Resolves when the channel opens; rejects with `onTimeout`'s sentence at the deadline, or on abort. */
  #opened(
    channel: WebRtcDataChannelLike,
    deadlineMs: number,
    signal: AbortSignal,
    onTimeout: () => string,
  ): Promise<void> {
    const { timers } = this.deps;
    return new Promise<void>((resolve, reject) => {
      if (channel.readyState === 'open') {
        resolve();
        return;
      }
      const finish = (outcome: () => void): void => {
        timers.clearTimeout(timer);
        signal.removeEventListener('abort', aborted);
        channel.onopen = null;
        outcome();
      };
      const timer = timers.setTimeout(() => finish(() => reject(new Error(onTimeout()))), deadlineMs);
      const aborted = (): void => finish(() => reject(new Error(WEBRTC_CANCELLED_REASON)));
      signal.addEventListener('abort', aborted);
      channel.onopen = () => finish(resolve);
    });
  }
}

/** What a signaller needs: one request through a carrier that already reaches the daemon. */
export type WebRtcIntroducerRequest = (path: string, init?: RequestInit) => Promise<Response>;

/**
 * The offer, posted through an introducer, read as the daemon meant it.
 *
 * Every refusal carries the daemon’s own sentence, and an answer that does not parse is refused rather than handed to the browser's WebRTC stack.
 */
export function webrtcSignaller(request: WebRtcIntroducerRequest): WebRtcSignaller {
  return async (offerSdp, signal) => {
    const response = await request('/v1/webrtc/offer', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(WebRtcOfferRequestSchema.parse({ sdp: offerSdp })),
      cache: 'no-store',
      signal,
    });

    const body: unknown = await response.json().catch(() => undefined);
    if (response.ok) {
      const parsed = WebRtcOfferAnswerSchema.safeParse(body);
      return parsed.success
        ? { kind: 'answered', sdp: parsed.data.sdp }
        : { kind: 'refused', reason: 'the machine answered the WebRTC offer with something that is not an answer' };
    }
    const said = (body as { error?: unknown } | undefined)?.error;
    return {
      kind: 'refused',
      reason: typeof said === 'string' && said.trim() !== '' ? said : `the machine refused WebRTC (${response.status})`,
    };
  };
}

/** The part of one WebRTC attempt the dialer reads — the router's `WebRtcDialContext`, structurally. */
export interface WebRtcAttempt {
  readonly daemon: { readonly daemonId: string };
  readonly request: WebRtcIntroducerRequest;
  readonly signal: AbortSignal;
}

/**
 * The composition root's WebRTC dialer: one {@link WebRtcCarrier} per daemon, reused by every session.
 *
 * An attempt the router abandons ends that attempt alone. When the pairing was replaced or removed, or the person chose a
 * carrier without WebRTC, the router says so ({@link release}) and that daemon's connection closes, so nothing keeps a
 * peer-to-peer path open to a machine this browser no longer means to reach. `rttMs` is what the Connection status reads.
 */
export class WebRtcDialer {
  readonly #carriers = new Map<string, WebRtcCarrier>();

  constructor(private readonly deps: Omit<WebRtcCarrierDependencies, 'signal'>) {}

  readonly dial = async (attempt: WebRtcAttempt): Promise<RelayCarrierSocket> => {
    const daemonId = attempt.daemon.daemonId;
    let carrier = this.#carriers.get(daemonId);
    if (carrier === undefined) {
      carrier = new WebRtcCarrier({ ...this.deps, signal: webrtcSignaller(attempt.request) });
      this.#carriers.set(daemonId, carrier);
    }
    return await carrier.dial(attempt.signal);
  };

  /** Whether this daemon's connection is up: a session over it costs no offer and no wait. */
  standing(daemonId: string): boolean {
    return this.#carriers.get(daemonId)?.standing() === true;
  }

  /** Whether the page's own traffic explains an answer over this daemon's connection that took `ms` and has just come. */
  busy(daemonId: string, ms: number): boolean {
    return this.#carriers.get(daemonId)?.busy(ms) === true;
  }

  /** The round trip of this daemon's peer-to-peer path, or `undefined` when it has none. */
  async rttMs(daemonId: string): Promise<number | undefined> {
    return await this.#carriers.get(daemonId)?.rttMs();
  }

  /** The path's own loss figure (see {@link WebRtcCarrier.lossPercent}), or `undefined` when it has none. */
  async lossPercent(daemonId: string): Promise<number | undefined> {
    return await this.#carriers.get(daemonId)?.lossPercent();
  }

  /** Close this daemon's connection: it was unpaired or re-paired, or the person chose a carrier without WebRTC. */
  release(daemonId: string): void {
    const carrier = this.#carriers.get(daemonId);
    if (carrier !== undefined) this.#forget(daemonId, carrier);
  }

  /** Drop every connection: the network changed, and a path found on the old one is not worth trusting. */
  networkChanged(): void {
    for (const [daemonId, carrier] of [...this.#carriers]) this.#forget(daemonId, carrier);
  }

  #forget(daemonId: string, carrier: WebRtcCarrier): void {
    carrier.close();
    if (this.#carriers.get(daemonId) === carrier) this.#carriers.delete(daemonId);
  }
}

/** The slice of a browser global the default dialer reads. */
export interface WebRtcGlobals {
  readonly RTCPeerConnection?: new (configuration: {
    readonly iceServers: readonly { readonly urls: string }[];
  }) => unknown;
}

/**
 * The dialer a real browser gets, or `undefined` where there is no `RTCPeerConnection` to dial with —
 * a test environment, or a browser that switched WebRTC off. Absent, the router passes WebRTC over and
 * says so (`WEBRTC_UNAVAILABLE`), which is the honest answer for that browser.
 */
export function browserWebRtcDialer(
  globals: WebRtcGlobals = globalThis as unknown as WebRtcGlobals,
): WebRtcDialer | undefined {
  const Peer = globals.RTCPeerConnection;
  if (typeof Peer !== 'function') return undefined;
  return new WebRtcDialer({
    // The DOM's own types describe event handlers with a `this` and an event this module never reads,
    // so the native object is seen through the narrow shape it is driven by.
    createPeer: configuration => new Peer(configuration) as WebRtcPeerLike,
    iceServers: DEFAULT_WEBRTC_ICE_SERVERS,
    timers: {
      setTimeout: (action, milliseconds) => globalThis.setTimeout(action, milliseconds),
      clearTimeout: handle => globalThis.clearTimeout(handle as ReturnType<typeof globalThis.setTimeout>),
      now: () => performance.now(),
    },
  });
}
