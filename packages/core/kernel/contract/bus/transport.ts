import type { Cancel } from '../ports/clock.ts';
import type { HostToProcessFrame, ProcessToHostFrame } from './frames.ts';

/**
 * The TRANSPORT IS A PORT: a `MessagePort`, a pair of stdio pipes or a socket each implement this, and the bus engine
 * (CORE-30) neither knows nor cares which. Encoding is the transport's (structured clone, length-prefixed JSON + bytes,
 * …); ordering and loss-free delivery while open are what it promises.
 *
 * - `send` NEVER waits. `full` is backpressure: hold the frame and send again on `onDrain`. `closed`: it is over.
 * - A transport measures each inbound frame BEFORE decoding it and closes the bus `too-large` past `maxFrameBytes`.
 * - It hands up decoded values as `unknown`: the engine parses every frame at this boundary, and one that does not parse
 *   closes the bus `malformed`. Nothing typed is trusted because it arrived.
 */
export type TransportSend = 'sent' | 'full' | 'closed';

/** Why a bus closed, and the one sentence each carries. */
export const BUS_CLOSE_SENTENCES = {
  ended: 'The other side closed the connection.',
  'too-large': 'The other side sent a message larger than the bus allows.',
  malformed: 'The other side sent a message the bus could not read.',
  refused: 'The daemon refused the process at its hello.',
  'missed-beats': 'The process stopped answering and was ended.',
  drained: 'The process finished its work and stopped.',
  overflow: 'This side closed the connection because the other side stopped reading.',
} as const;

export type BusCloseCode = keyof typeof BUS_CLOSE_SENTENCES;

export interface BusClosed {
  readonly code: BusCloseCode;
  readonly sentence: string;
}

export interface BusTransport<Out> {
  send(frame: Out): TransportSend;
  onFrame(listener: (frame: unknown) => void): Cancel;
  onDrain(listener: () => void): Cancel;
  /** Called once. Every request still waiting on this bus then answers `closed`. */
  onClosed(listener: (closed: BusClosed) => void): Cancel;
  close(closed?: BusClosed): void;
}

/** The host's end of one bus. */
export type HostTransport = BusTransport<HostToProcessFrame>;
/** The process's end. */
export type ProcessTransport = BusTransport<ProcessToHostFrame>;
