import type { ApiResponse } from './http.ts';
import type { CallContext, CallStanding, ScopedRoute } from './route.ts';

export type SocketFrame = string | ArrayBuffer | ArrayBufferView;

export const SOCKET_MAX_FRAME_BYTES = 64 * 1024;
export const SOCKET_MAX_PENDING_FRAMES = 16;

/**
 * The ONE catch-up policy of a live stream a reader may resume: how much history a returning reader is handed before it is
 * told to re-read instead, how many live changes may wait while that happens, and how far a slow reader may fall behind
 * before it is closed. The journal event stream and Device Sync both read it from here; neither keeps its own copy.
 */
export const STREAM_CATCH_UP = {
  /** A resume more than this many changes behind is a reset (or a `reset` frame), not a replay. */
  maxEvents: 128,
  /** The same bound in bytes ON THE STREAM (what the reader has to take), for a gap of few but large changes. */
  maxBytes: 1_024 * 1_024,
  /** Live changes admitted while the catch-up is still being worked out. */
  maxPending: 4_096,
  /** A slow reader may hold at most this much in the host socket before it is closed. */
  maxBufferBytes: 1_024 * 1_024,
} as const;

export const SOCKET_CLOSES = {
  /** A sealed stream lost admission; a fresh open may ask for the device's passkey. */
  admissionLost: { code: 1008, reason: 'this stream is no longer allowed' },
  handshakeOverflow: { code: 1009, reason: 'socket handshake queue exceeded' },
  unavailable: { code: 1011, reason: 'socket handler unavailable' },
  shuttingDown: { code: 1000, reason: 'daemon shutting down' },
  /** A provider of this caller's kind went away, or its standing changed (§7.1 fail-closed lifecycle). */
  unauthorized: { code: 4401, reason: 'this session is no longer admitted' },
} as const;

export type SocketClose = (typeof SOCKET_CLOSES)[keyof typeof SOCKET_CLOSES];

/**
 * The downstream a socket handler writes to. `permit` is the per-frame final check (§7.3): true while what the frame
 * shows may still be shown, asked again by the kernel immediately before the socket write.
 */
export interface SocketDownstream {
  /**
   * `permit` is asked just before the write. When it says no, the stream ends (the caller lost standing) — unless
   * `onDenied` is given: then ONLY this frame is dropped (its bytes are never written), `onDenied` runs, and the stream
   * goes on. `onDenied` is for a denial that belongs to one thing the stream shows (one followed object); a caller that
   * lost standing is still ended by the transport itself, whatever `onDenied` is.
   */
  send(frame: string | Uint8Array, permit?: () => boolean, onDenied?: () => void): number | undefined;
  close(code: number, reason: string): void;
  bufferedBytes(): number;
  /**
   * Run `listener` once, when `bufferedBytes()` next falls (or at once when nothing is buffered); returns the cancel. A
   * handler that has more to say than the downstream should hold writes only while this is what it waits for. A
   * downstream that cannot say when it drains leaves this out, and a handler then writes without pacing.
   */
  drained?(listener: () => void): () => void;
}

export interface SocketEnded {
  readonly code: number;
  readonly reason: string;
}

export interface SocketHandler {
  open(): Promise<void>;
  fromClient(frame: SocketFrame): void;
  close(ended?: SocketEnded): void;
}

export type SocketAttachment = (downstream: SocketDownstream) => Promise<SocketHandler>;

export type SocketAccept<Standing extends object = CallStanding> = (
  call: CallContext<Standing>,
) => Promise<SocketAttachment>;

/** What a manifest declares for one socket: the full descriptor, no handler. */
export interface SocketDescriptor extends ScopedRoute {}

export interface SocketRoute<Standing extends object = CallStanding> extends SocketDescriptor {
  accept: SocketAccept<Standing>;
}

export type SocketUpgradeDecision =
  | { readonly outcome: 'accepted'; readonly attach: SocketAttachment }
  | { readonly outcome: 'unclaimed' }
  | { readonly outcome: 'refused'; readonly response: ApiResponse };
