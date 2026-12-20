/**
 * THE HOST'S LINK TO THE DAEMON, kept alive (docs/relay-protocol.md §18).
 *
 * A Tail host (or any hosted process on another machine) holds ONE link: it walks the carriers in order — DIRECT first, then the
 * relay — until one opens a sealed session, proves its host key, and hands the bus transport that rides it to the caller. When the
 * link drops it says so and walks again after a backoff. The bus above is the caller's and is built FRESH for each connection with the
 * SAME hello (same identity, same epoch): the epoch is the process's, not the connection's, so a stream resumes from the last
 * version it holds and an id replayed after the drop is answered from the daemon's ledger (docs/process-bus.md "Exactly once").
 *
 * Nothing here waits unbounded: every attempt has a deadline, every wait is a backoff the clock owns, and `stop` ends whatever is open.
 */
import { milliseconds } from '@ferretry/std';
import type { Cancel, Clock } from '../../../contract/ports/clock.ts';
import { type ByteLink, FramedTransport } from '../../../bus/lib/framed.ts';
import { SessionClient, type CarrierEnd, type ClientCarrier } from '../../session/client/lib/client.ts';
import { APP_SESSION_BYTES, SESSION_CLOSE_CODES, type SessionCrypto, toBase64Url } from '../../session/wire/index.ts';
import { type HostKeySigner, openHostLink } from './open-link.ts';

/** The carriers a link may use, in the order they are tried. */
export type LinkCarrierName = 'direct' | 'relay';

/** One way to reach the daemon. `dial` answers a carrier, or `undefined` when this way has nothing to offer right now. */
export interface LinkDial {
  readonly carrier: LinkCarrierName;
  dial(signal?: AbortSignal): Promise<ClientCarrier | undefined>;
  /** Why the last dial offered nothing, as a sentence for the person; absent when there is nothing more to say. */
  why?(): string | undefined;
}

export interface Backoff {
  readonly initialMs: number;
  readonly maxMs: number;
}

export const DEFAULT_LINK_BACKOFF: Backoff = { initialMs: 500, maxMs: 30_000 };

/** How long one carrier gets to dial, handshake and be accepted before the next is tried. */
export const LINK_ATTEMPT_DEADLINE_MS = 10_000;

/** The one bus frame size the link carries, the bus's own (docs/process-bus.md "Limits"). */
export const LINK_MAX_FRAME_BYTES = 1024 * 1024;

export type LinkState =
  | { readonly state: 'idle' }
  | { readonly state: 'connecting'; readonly attempt: number }
  | { readonly state: 'linked'; readonly carrier: LinkCarrierName }
  | { readonly state: 'waiting'; readonly sentence: string; readonly retryInMs: number };

export interface HostLinkOptions {
  readonly crypto: SessionCrypto;
  readonly clock: Clock;
  /** The pinned daemon fingerprint: a daemon that does not hold its key is refused before any key is derived. */
  readonly daemonId: string;
  readonly signer: HostKeySigner;
  readonly dials: readonly LinkDial[];
  readonly backoff?: Backoff;
  /** The daemon said this host is revoked (`4406`). */
  readonly onRevoked?: () => void;
  /** A new bus transport rode a new connection: build a fresh engine on it, with the SAME hello. */
  readonly onConnected: (transport: FramedTransport<unknown>, carrier: LinkCarrierName) => void;
  /** The state moved (for a status chip and a log line). */
  readonly onState?: (state: LinkState) => void;
}

interface Attempt {
  carrier: ClientCarrier | undefined;
  readonly controller: AbortController;
  cancel(end: CarrierEnd): void;
}
const STOPPED: CarrierEnd = { code: SESSION_CLOSE_CODES.protocolError, reason: 'the host stopped its link' };
const TIMED_OUT: CarrierEnd = { code: SESSION_CLOSE_CODES.heartbeatTimeout, reason: 'the link did not open in time' };

interface Opened {
  readonly client: SessionClient;
  readonly link: ByteLink;
}

export class HostLink {
  private current: LinkState = { state: 'idle' };
  private running = false;
  private attempt = 0;
  private delayMs = 0;
  private cancelWait: Cancel | undefined;
  private active: Attempt | undefined;
  private generation = 0;
  private closeLink: (() => void) | undefined;

  constructor(private readonly options: HostLinkOptions) {}

  get state(): LinkState {
    return this.current;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.delayMs = 0;
    void this.connect(++this.generation);
  }

  /**
   * The daemon welcomed the bus on the current link: the next drop walks again after the shortest wait. An opened session
   * alone is not enough, since a refused hello opens and closes one every time.
   */
  welcomed(): void {
    this.delayMs = 0;
  }

  /** End the link and stop walking. Safe to call at any time, any number of times. */
  stop(): void {
    this.running = false;
    this.cancelWait?.();
    this.generation += 1;
    this.active?.cancel(STOPPED);
    this.active = undefined;
    this.cancelWait = undefined;
    this.closeLink?.();
    this.closeLink = undefined;
    this.set({ state: 'idle' });
  }

  private set(state: LinkState): void {
    this.current = state;
    this.options.onState?.(state);
  }

  private live(generation: number): boolean {
    return this.running && this.generation === generation;
  }

  private async connect(generation: number): Promise<void> {
    this.attempt += 1;
    this.set({ state: 'connecting', attempt: this.attempt });
    for (const dial of this.options.dials) {
      if (!this.live(generation)) return;
      const linked = await this.tryDial(dial, generation);
      if (linked) return;
    }
    if (this.live(generation)) this.wait(this.unreachable(), generation);
  }

  private unreachable(): string {
    const reasons = this.options.dials.flatMap(dial => dial.why?.() ?? []);
    const said = 'no way to reach the daemon is open right now';
    return reasons.length === 0 ? said : `${said}: ${reasons.join('; ')}`;
  }

  /** One carrier: dial, handshake, prove, open. `true` once linked; a failure of any step is "try the next". */
  private async tryDial(dial: LinkDial, generation: number): Promise<boolean> {
    let cancelDeadline: Cancel | undefined;
    const { promise: cancelled, resolve } = Promise.withResolvers<undefined>();
    const attempt: Attempt = {
      carrier: undefined,
      controller: new AbortController(),
      cancel: end => {
        if (attempt.controller.signal.aborted) return;
        attempt.controller.abort(end);
        cancelDeadline?.();
        attempt.carrier?.close(end.code, end.reason);
        resolve(undefined);
      },
    };
    this.active = attempt;
    cancelDeadline = this.options.clock.after(milliseconds(LINK_ATTEMPT_DEADLINE_MS), () => attempt.cancel(TIMED_OUT));
    const work = this.openOn(dial, attempt).catch((): undefined => undefined);
    const opened = await Promise.race([work, cancelled]);
    // Cleanup belongs to this attempt alone, even if stop/start installed a new active attempt meanwhile.
    cancelDeadline();
    if (this.active === attempt) this.active = undefined;
    if (opened === undefined || attempt.controller.signal.aborted || !this.live(generation)) {
      attempt.cancel(this.live(generation) ? TIMED_OUT : STOPPED);
      return false;
    }
    return this.linked(opened, dial.carrier, generation);
  }

  private async openOn(dial: LinkDial, attempt: Attempt): Promise<Opened | undefined> {
    const signal = attempt.controller.signal;
    const carrier = await dial.dial(signal);
    if (carrier === undefined) return undefined;
    if (signal.aborted) {
      const end = signal.reason as CarrierEnd;
      carrier.close(end.code, end.reason);
      return undefined;
    }
    attempt.carrier = carrier;
    const client = new SessionClient({ crypto: this.options.crypto, daemonId: this.options.daemonId, carrier });
    if (!(await client.handshake()).ok || signal.aborted) return undefined;
    const appSession = toBase64Url(this.options.crypto.randomBytes(APP_SESSION_BYTES));
    const link = await openHostLink(client, this.options.signer, appSession, this.options.onRevoked);
    return link.ok && !signal.aborted ? { client, link: link.link } : undefined;
  }

  private linked(opened: Opened, carrier: LinkCarrierName, generation: number): boolean {
    const transport = new FramedTransport<unknown>(opened.link, LINK_MAX_FRAME_BYTES);
    this.closeLink = () => opened.client.close(SESSION_CLOSE_CODES.protocolError, 'the host stopped its link');
    this.set({ state: 'linked', carrier });
    transport.onClosed(closed => {
      if (!this.live(generation)) return;
      this.closeLink = undefined;
      this.wait(closed.sentence, generation);
    });
    this.options.onConnected(transport, carrier);
    return true;
  }

  /** Say why, wait the backoff the clock owns, and walk again. */
  private wait(sentence: string, generation: number): void {
    const backoff = this.options.backoff ?? DEFAULT_LINK_BACKOFF;
    this.delayMs = this.delayMs === 0 ? backoff.initialMs : Math.min(this.delayMs * 2, backoff.maxMs);
    this.set({ state: 'waiting', sentence, retryInMs: this.delayMs });
    this.cancelWait = this.options.clock.after(milliseconds(this.delayMs), () => {
      this.cancelWait = undefined;
      if (this.live(generation)) void this.connect(generation);
    });
  }
}
