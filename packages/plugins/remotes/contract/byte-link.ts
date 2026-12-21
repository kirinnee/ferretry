import type { Cancel } from '@ferretry/kernel/contract';

/**
 * A byte link: the five calls the kernel's own stdio, socket and message-port links implement, spelled here because a plugin
 * does not import the kernel's engine. `write` never waits: it takes what the link can take NOW, answers how many bytes that
 * was, and calls `onWritable` when it can take more.
 *
 * Three things are byte links in this plugin and all three are read the same way: the daemon's whole worker link (over a stream
 * session's `data` frames), the worker's own end of it, and each LANE of it ({@link LaneMux}).
 */
export interface ByteLink {
  /** A guarded write carries the same final permit through every buffer to the authenticated carrier write. */
  write(bytes: Uint8Array, permit?: () => boolean): number;
  /** All bytes accepted but not yet sent, including lower layers; absent means unknown (refuse sensitive writes). */
  bufferedBytes?(): number;
  onData(listener: (chunk: Uint8Array) => void): Cancel;
  onWritable(listener: () => void): Cancel;
  /** The link ended, from either side. Called once. */
  onClose(listener: () => void): Cancel;
  close(): void;
}
