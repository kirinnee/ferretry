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
import { SessionClient, type ClientCarrier } from '../../session/client/lib/client.ts';
import { APP_SESSION_BYTES, SESSION_CLOSE_CODES, type SessionCrypto, toBase64Url } from '../../session/wire/index.ts';
import { type HostKeySigner, openHostLink } from './open-link.ts';

/** The carriers a link may use, in the order they are tried. */
export type LinkCarrierName = 'direct' | 'relay';

/** One way to reach the daemon. `dial` answers a carrier, or `undefined` when this way has nothing to offer right now. */
export interface LinkDial {
  readonly carrier: LinkCarrierName;
  dial(): Promise<ClientCarrier | undefined>;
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
  /** A new bus transport rode a new connection: build a fresh engine on it, with the SAME hello. */
  readonly onConnected: (transport: FramedTransport<unknown>, carrier: LinkCarrierName) => void;
  /** The state moved (for a status chip and a log line). */
  readonly onState?: (state: LinkState) => void;
}

interface Attempt {
  carrier: ClientCarrier | undefined;
}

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
  private cancelDeadline: Cancel | undefined;
  private closeLink: (() => void) | undefined;

  constructor(private readonly options: HostLinkOptions) {}

  get state(): LinkState {
    return this.current;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.delayMs = 0;
    void this.connect();
  }

  /** End the link and stop walking. Safe to call at any time, any number of times. */
  stop(): void {
    this.running = false;
    this.cancelWait?.();
    this.cancelDeadline?.();
    this.cancelWait = undefined;
    this.cancelDeadline = undefined;
    this.closeLink?.();
    this.closeLink = undefined;
    this.set({ state: 'idle' });
  }

  private set(state: LinkState): void {
    this.current = state;
    this.options.onState?.(state);
  }

  private async connect(): Promise<void> {
    this.attempt += 1;
    this.set({ state: 'connecting', attempt: this.attempt });
    for (const dial of this.options.dials) {
      if (!this.running) return;
      const linked = await this.tryDial(dial);
      if (linked) return;
    }
    if (this.running) this.wait('no way to reach the daemon is open right now');
  }

  /** One carrier: dial, handshake, prove, open. `true` once linked; a failure of any step is "try the next". */
  private async tryDial(dial: LinkDial): Promise<boolean> {
    const attempt: Attempt = { carrier: undefined };
    const timedOut = new Promise<undefined>(resolve => {
      this.cancelDeadline = this.options.clock.after(milliseconds(LINK_ATTEMPT_DEADLINE_MS), () => {
        resolve(undefined);
      });
    });
    const work = this.openOn(dial, attempt).catch((): undefined => undefined);
    const opened = await Promise.race([work, timedOut]);
    this.cancelDeadline?.();
    this.cancelDeadline = undefined;
    if (opened === undefined) {
      // Closing the carrier ends the session at whatever step it had reached, so late work opens nothing.
      attempt.carrier?.close(SESSION_CLOSE_CODES.heartbeatTimeout, 'the link did not open in time');
      return false;
    }
    return this.linked(opened, dial.carrier);
  }

  private async openOn(dial: LinkDial, attempt: Attempt): Promise<Opened | undefined> {
    const carrier = await dial.dial();
    if (carrier === undefined) return undefined;
    attempt.carrier = carrier;
    const client = new SessionClient({ crypto: this.options.crypto, daemonId: this.options.daemonId, carrier });
    if (!(await client.handshake()).ok) return undefined;
    const appSession = toBase64Url(this.options.crypto.randomBytes(APP_SESSION_BYTES));
    const link = await openHostLink(client, this.options.signer, appSession);
    return link.ok ? { client, link: link.link } : undefined;
  }

  private linked(opened: Opened, carrier: LinkCarrierName): boolean {
    if (!this.running) {
      opened.client.close(SESSION_CLOSE_CODES.protocolError, 'the host stopped its link');
      return true;
    }
    const transport = new FramedTransport<unknown>(opened.link, LINK_MAX_FRAME_BYTES);
    this.closeLink = () => opened.client.close(SESSION_CLOSE_CODES.protocolError, 'the host stopped its link');
    this.delayMs = 0;
    this.set({ state: 'linked', carrier });
    transport.onClosed(closed => {
      this.closeLink = undefined;
      if (this.running) this.wait(closed.sentence);
    });
    this.options.onConnected(transport, carrier);
    return true;
  }

  /** Say why, wait the backoff the clock owns, and walk again. */
  private wait(sentence: string): void {
    const backoff = this.options.backoff ?? DEFAULT_LINK_BACKOFF;
    this.delayMs = this.delayMs === 0 ? backoff.initialMs : Math.min(this.delayMs * 2, backoff.maxMs);
    this.set({ state: 'waiting', sentence, retryInMs: this.delayMs });
    this.cancelWait = this.options.clock.after(milliseconds(this.delayMs), () => {
      this.cancelWait = undefined;
      if (this.running) void this.connect();
    });
  }
}
