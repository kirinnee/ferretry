import type { PluginId } from '../ids.ts';
import type { BusFence, BusPayload, BusRequestId } from './api.ts';
import type { BusResult } from './errors.ts';
import type { HelloFrame, RefusedFrame, WelcomeFrame } from './hello.ts';
import type { HostPrincipal } from './identity.ts';
import type { StreamFrame } from './streams.ts';

/**
 * Every frame on the bus, by direction. Requests, answers, events, cancels and streams go BOTH ways (the host asks the
 * process, the process asks the host); the handshake, beats and drains have one direction each. `t` names the frame.
 */

/** A request. The id is REQUIRED: there is no request without one (`./api.ts` `BusRequestId`). */
export interface RequestFrame {
  readonly t: 'req';
  readonly id: BusRequestId;
  /**
   * Who asks. From the host: the plugin it asks for (the host stamps it; a plugin cannot name another). From a
   * process: its own owner (the host refuses any other). Ids, answer memory and in-flight caps are kept per caller.
   */
  readonly caller: PluginId;
  readonly method: string;
  readonly body: BusPayload;
  /** Present exactly when the method is fenced: the host checks it before the request crosses (`./api.ts` `BusFence`). */
  readonly fence?: BusFence;
  /** Milliseconds from when it was sent, ≤ `maxDeadlineMs`. */
  readonly deadlineMs: number;
  /** Never set by a process: a principal is the host's to stamp (`HostRequestFrame`), so a process's request has none. */
  readonly principal?: never;
}

/**
 * A request the HOST sends a process: the same frame plus the `principal` it is on behalf of, stamped by the host on
 * every one. A process's own `RequestFrame` cannot carry one, so a process cannot forge who it is acting for.
 */
export interface HostRequestFrame extends Omit<RequestFrame, 'principal'> {
  readonly principal: HostPrincipal;
}

/** The one answer to a request. `replayed` is true when this is the first answer given again for a repeat. */
export interface ResponseFrame {
  readonly t: 'res';
  readonly id: BusRequestId;
  /** The caller the request came from: an id names a request only together with its caller. */
  readonly caller: PluginId;
  readonly result: BusResult<BusPayload>;
  readonly replayed: boolean;
  /**
   * A process echoes the `principal` of the host request it answers (and only then), so the host can tell two
   * principals' requests with one id apart. A host's answer to a process's request has none.
   */
  readonly principal?: HostPrincipal;
}

/** Stop working on a request; it still gets its one answer (the result, or `cancelled`). */
export interface CancelFrame {
  readonly t: 'cancel';
  readonly id: BusRequestId;
  readonly caller: PluginId;
  /** The host stamps the principal of the request it cancels; a process's cancel of its own request has none. */
  readonly principal?: HostPrincipal;
}

/** A one-way event: no id, no answer, at most once (a missed event is caught up by a read or a stream, never resent). */
export interface EventFrame {
  readonly t: 'evt';
  readonly topic: string;
  readonly body: BusPayload;
}

/** Process → host, every `heartbeatMs`. `n` rises by one per beat; `missedBeats` without one and the host ends it. */
export interface BeatFrame {
  readonly t: 'beat';
  readonly n: number;
}

/** Process → host: it knows it is broken and asks to be restarted. Counts against the crash budget. */
export interface UnwellFrame {
  readonly t: 'unwell';
  readonly sentence: string;
}

/** Host → process: finish what is in flight, take nothing new, answer `drained` (idle stop, update, owner stop). */
export interface DrainFrame {
  readonly t: 'drain';
  readonly deadlineMs: number;
}

/** Process → host: everything in flight is answered; it exits next. */
export interface DrainedFrame {
  readonly t: 'drained';
}

/** Frames either side may send once welcomed, apart from a request (the host's carries a principal, the process's none). */
export type ExchangeFrame = ResponseFrame | CancelFrame | EventFrame | StreamFrame;

export type ProcessToHostFrame = HelloFrame | BeatFrame | UnwellFrame | DrainedFrame | RequestFrame | ExchangeFrame;
export type HostToProcessFrame = WelcomeFrame | RefusedFrame | DrainFrame | HostRequestFrame | ExchangeFrame;
export type BusFrame = ProcessToHostFrame | HostToProcessFrame;
