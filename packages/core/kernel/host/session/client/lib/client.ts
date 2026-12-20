/**
 * THE SEALED SESSION, CLIENT END, for a process that is not a browser (docs/relay-protocol.md §6, §7, §18).
 *
 * The browser's session client does the same job in `packages/app`; this one is written against the kernel's own wire
 * (`../../wire`), so the two ends of a session share ONE handshake, ONE record layer and ONE flow-control module and can
 * only drift together. It owns what every mode shares and nothing a mode decides: the handshake against a PINNED daemon
 * fingerprint, sealing and opening records in strict sequence, the credit window in both directions, and the carrier's end.
 *
 * It never waits on the network inside a call: `send` queues, a pump seals and writes as credit allows, and `buffered`
 * says how much is still waiting so the caller can hold its own data instead of this queue growing (it is bounded by
 * what the caller chooses to hand it, which a host link keeps under one window).
 */
import type { Cancel } from '../../../../contract/ports/clock.ts';
import {
  type ChannelState,
  CREDIT_WINDOW_FRAMES,
  isEndToEndKind,
  completeClientHandshake,
  creditToReturn,
  decodeCreditPayload,
  decodeDaemonHello,
  decodeFrame,
  encodeCreditPayload,
  encodeFrame,
  encodeHandshakeMessage,
  FRAME_KINDS,
  grantCredit,
  HANDSHAKE_FRAME_SEQUENCE,
  maySend,
  newReceiveWindow,
  newSendWindow,
  openChannel,
  openRecord,
  type ReceiveWindow,
  recordConsumed,
  recordCredited,
  recordSent,
  type SendWindow,
  sealRecord,
  SESSION_CLOSE_CODES,
  type SessionCrypto,
  type SessionFrame,
  type SessionId,
  sessionIdFromBytes,
  startClientHandshake,
  utf8Bytes,
} from '../../wire/index.ts';

/** Why a carrier ended: a WebSocket's own close code and reason, or the client's own when it ended the session. */
export interface CarrierEnd {
  readonly code: number;
  readonly reason: string;
}

/**
 * What a carrier is to the client: whole session frames in, whole session frames out, and an end. A direct WebSocket and
 * a rendezvous both are one (§3); the client never learns which.
 */
export interface ClientCarrier {
  /** Assigned by the carrier ready frame before any handshake is sent. */
  readonly sessionId?: SessionId;
  send(bytes: Uint8Array): void;
  onFrame(listener: (bytes: Uint8Array) => void): Cancel;
  /** Called once, whoever ended it. */
  onEnd(listener: (end: CarrierEnd) => void): Cancel;
  close(code: number, reason: string): void;
}

export type HandshakeOutcome =
  | { readonly ok: true; readonly transcript: Uint8Array }
  | { readonly ok: false; readonly reason: string };

export interface SessionClientDeps {
  readonly crypto: SessionCrypto;
  /** The fingerprint pinned out of band. A daemon that does not hold its key is refused before any key is derived. */
  readonly daemonId: string;
  readonly carrier: ClientCarrier;
}

export class SessionClient {
  private readonly records = new Set<(plaintext: Uint8Array) => void>();
  private readonly ends = new Set<(end: CarrierEnd) => void>();
  private readonly drains = new Set<() => void>();
  private readonly queue: Uint8Array[] = [];
  private queuedBytes = 0;
  private sessionId: SessionId | undefined;
  private channel: ChannelState | undefined;
  private transcriptHash: Uint8Array | undefined;
  private send_: SendWindow = newSendWindow();
  private receive: ReceiveWindow = newReceiveWindow();
  private receivedFrames = 0;
  private pumping = false;
  private ended = false;
  private inbox: Promise<void> = Promise.resolve();
  private awaitingHello: ((hello: SessionFrame) => void) | undefined;
  private readonly stops: Cancel[];

  constructor(private readonly deps: SessionClientDeps) {
    this.stops = [
      deps.carrier.onFrame(bytes => {
        if (this.ended) return;
        const decoded = decodeFrame(bytes);
        if (!decoded.ok) {
          this.end(decoded.code, decoded.reason);
          return;
        }
        const frame = decoded.frame;
        if (this.sessionId === undefined || frame.sessionId.text !== this.sessionId.text) {
          this.end(SESSION_CLOSE_CODES.protocolError, 'a frame named another session');
          return;
        }
        // Hop-by-hop work must not wait behind asynchronous record crypto.
        if (frame.kind === FRAME_KINDS.credit) {
          this.onCredit(frame);
          return;
        }
        if (!isEndToEndKind(frame.kind)) {
          this.end(SESSION_CLOSE_CODES.protocolError, 'a frame arrived that this session does not carry');
          return;
        }
        // Reserve credit before retaining bytes or beginning asynchronous crypto work.
        this.receivedFrames += 1;
        if (this.receivedFrames > this.receive.credited + CREDIT_WINDOW_FRAMES) {
          this.end(SESSION_CLOSE_CODES.flowViolation, 'the peer exceeded its credit window');
          return;
        }
        this.inbox = this.inbox
          .then(() => this.handle(frame))
          .catch(() => this.end(SESSION_CLOSE_CODES.relayInternal, 'the session failed'));
      }),
      // The end waits for what already arrived: a far end may say its last word and close at once, and records open in turn.
      deps.carrier.onEnd(end => {
        // An end listener that throws is its own failure: it must never surface as an unhandled rejection.
        this.inbox = this.inbox.then(() => this.finish(end)).catch(() => undefined);
      }),
    ];
  }

  /** Open the session: say hello, check the daemon against the pin, key both directions. Once. */
  async handshake(): Promise<HandshakeOutcome> {
    const { crypto, carrier, daemonId } = this.deps;
    const freshId = carrier.sessionId ?? sessionIdFromBytes(crypto.randomBytes(16));
    // `randomBytes(16)` is sixteen bytes by contract; a port that broke it has no session to speak of.
    if (freshId === null) return { ok: false, reason: 'the crypto port gave no session id' };
    this.sessionId = freshId;
    const pending = await startClientHandshake(crypto, freshId, daemonId);
    const answered = new Promise<SessionFrame>(resolve => {
      this.awaitingHello = resolve;
    });
    this.send_ = recordSent(this.send_);
    carrier.send(
      encodeFrame({
        kind: FRAME_KINDS.handshake,
        sessionId: freshId,
        sequence: HANDSHAKE_FRAME_SEQUENCE,
        payload: encodeHandshakeMessage(pending.hello),
      }),
    );
    const frame = await Promise.race([answered, this.endedFirst()]);
    if (frame === undefined) return { ok: false, reason: 'the connection ended before the daemon answered' };
    const hello = decodeDaemonHello(frame.payload);
    if (hello === null) return this.refuse('the daemon answered with something that is not a hello');
    const completed = await completeClientHandshake(crypto, pending, hello);
    if (!completed.ok) return this.refuse(completed.reason);
    this.channel = openChannel(freshId, completed.keys, 'client');
    this.transcriptHash = completed.keys.transcriptHash;
    this.receive = recordConsumed(this.receive);
    return { ok: true, transcript: completed.keys.transcriptHash };
  }

  /** The transcript hash both ends hold: what a credential proof signs. Absent before the handshake. */
  get transcript(): Uint8Array | undefined {
    return this.transcriptHash;
  }

  /** Queue one record's plaintext. It is sealed and written as credit allows. `false`: the session is over. */
  send(plaintext: Uint8Array): boolean {
    if (this.ended || this.channel === undefined) return false;
    this.queue.push(plaintext);
    this.queuedBytes += plaintext.length;
    void this.pump();
    return true;
  }

  /** Plaintext bytes accepted by `send` that are not yet on the wire. */
  buffered(): number {
    return this.queuedBytes;
  }

  onRecord(listener: (plaintext: Uint8Array) => void): Cancel {
    this.records.add(listener);
    return () => this.records.delete(listener);
  }

  onEnd(listener: (end: CarrierEnd) => void): Cancel {
    this.ends.add(listener);
    return () => this.ends.delete(listener);
  }

  /** Called whenever the queue shrinks: the moment a writer that was told "full" may try again. */
  onDrained(listener: () => void): Cancel {
    this.drains.add(listener);
    return () => this.drains.delete(listener);
  }

  /** End the session from this side. The carrier's own end then reports it. */
  close(code: number, reason: string): void {
    this.end(code, reason);
  }

  private endedFirst(): Promise<undefined> {
    return new Promise(resolve => {
      this.ends.add(() => resolve(undefined));
    });
  }

  private refuse(reason: string): HandshakeOutcome {
    this.end(SESSION_CLOSE_CODES.protocolError, reason);
    return { ok: false, reason };
  }

  private async handle(frame: SessionFrame): Promise<void> {
    if (this.ended) return;
    if (frame.kind === FRAME_KINDS.handshake) {
      const resolve = this.awaitingHello;
      this.awaitingHello = undefined;
      if (resolve === undefined || frame.sequence !== HANDSHAKE_FRAME_SEQUENCE) {
        this.end(SESSION_CLOSE_CODES.protocolError, 'a handshake arrived out of turn');
        return;
      }
      resolve(frame);
      return;
    }
    if (frame.kind !== FRAME_KINDS.data || this.channel === undefined) {
      this.end(SESSION_CLOSE_CODES.protocolError, 'a frame arrived that this session does not carry');
      return;
    }
    const opened = await openRecord(this.deps.crypto, this.channel, frame);
    if (this.ended) return;
    if (!opened.ok) {
      this.end(opened.code, opened.reason);
      return;
    }
    // Only this direction's counter: sealing runs on its own and writing the whole channel back would rewind it.
    this.channel = { ...(this.channel ?? opened.state), receiveSequence: opened.state.receiveSequence };
    // Admission already reserved credit; return it only after this record was consumed.
    this.receive = recordConsumed(this.receive);
    this.returnCredit();
    for (const listener of [...this.records]) listener(opened.plaintext);
  }

  private returnCredit(): void {
    const owed = creditToReturn(this.receive);
    if (owed === 0 || this.sessionId === undefined) return;
    this.receive = recordCredited(this.receive, owed);
    this.deps.carrier.send(
      encodeFrame({
        kind: FRAME_KINDS.credit,
        sessionId: this.sessionId,
        sequence: 0,
        payload: encodeCreditPayload(owed),
      }),
    );
  }

  private onCredit(frame: SessionFrame): void {
    const frames = decodeCreditPayload(frame.payload);
    if (frames === null) {
      this.end(SESSION_CLOSE_CODES.flowViolation, 'malformed credit');
      return;
    }
    const granted = grantCredit(this.send_, frames);
    // A grant that changes nothing is a protocol violation (§8): the window is a cap, not a starting point.
    if (granted.allowed === this.send_.allowed) {
      this.end(SESSION_CLOSE_CODES.flowViolation, 'credit grant had no effect');
      return;
    }
    this.send_ = granted;
    void this.pump();
  }

  /** Seal and write queued records while the window has room, one at a time (the nonce IS the sequence number). */
  private async pump(): Promise<void> {
    if (this.pumping) return;
    this.pumping = true;
    try {
      while (!this.ended && this.channel !== undefined && this.queue[0] !== undefined && maySend(this.send_)) {
        const plaintext = this.queue[0];
        const sealed = await sealRecord(this.deps.crypto, this.channel, plaintext);
        if (this.ended) return;
        if (!sealed.ok) {
          this.end(sealed.code, sealed.reason);
          return;
        }
        this.queue.shift();
        this.queuedBytes -= plaintext.length;
        this.channel = { ...this.channel, sendSequence: sealed.state.sendSequence };
        this.send_ = recordSent(this.send_);
        this.deps.carrier.send(encodeFrame(sealed.frame));
        for (const listener of [...this.drains]) listener();
      }
    } finally {
      this.pumping = false;
    }
  }

  private end(code: number, reason: string): void {
    if (this.ended) return;
    this.deps.carrier.close(code, reason);
    this.finish({ code, reason });
  }

  private finish(end: CarrierEnd): void {
    if (this.ended) return;
    this.ended = true;
    this.queue.length = 0;
    this.queuedBytes = 0;
    for (const stop of this.stops) stop();
    for (const listener of [...this.ends]) listener(end);
    this.records.clear();
    this.drains.clear();
  }
}

/** A JSON record's plaintext, as every §14 record is spelled. */
export const recordBytes = (message: unknown): Uint8Array => utf8Bytes(JSON.stringify(message));
