import { type Cancel, definePort } from '@ferretry/kernel/contract';
import type { RemoteCapability, RemoteWorker } from './wire.ts';

/**
 * The byte link a worker's channel rides: the same five calls the kernel's own stdio, socket and message-port links
 * implement, spelled here because a plugin does not import the kernel's engine. `write` never waits: it takes what the
 * session can take NOW, answers how many bytes that was, and calls `onWritable` when it can take more.
 */
export interface ByteLink {
  write(bytes: Uint8Array): number;
  onData(listener: (chunk: Uint8Array) => void): Cancel;
  onWritable(listener: () => void): Cancel;
  /** The link ended, from either side. Called once. */
  onClose(listener: () => void): Cancel;
  close(): void;
}

/** One worker whose link is up, with the way to talk to it. The id is the device id the session proved. */
export interface LinkedWorker extends RemoteWorker {
  readonly bytes: ByteLink;
  /** Ends the link now, with the close that says its channel carried a frame nobody can read. */
  endBadChannel(): void;
}

/**
 * What Remotes lends another plugin that runs something over a worker's link (a phone screen today): who is linked, and
 * the bytes of each link. A listener is told of every worker as it links, BEFORE the worker's first channel bytes are
 * read, so it sees them all; end a link's use by `bytes.onClose`.
 */
export interface RemotesApi {
  linked(): readonly LinkedWorker[];
  onLinked(listener: (worker: LinkedWorker) => void): Cancel;
  /** The capabilities a worker said it offers, when it is linked. */
  offers(id: string): readonly RemoteCapability[] | undefined;
}

export const RemotesPort = definePort<RemotesApi>('remotes');
