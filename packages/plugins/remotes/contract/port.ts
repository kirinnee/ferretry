import { type Cancel, definePort } from '@ferretry/kernel/contract';
import type { ChannelKind } from './process-channel.ts';
import type { ByteLink } from './byte-link.ts';
import type { LaneName } from './lanes.ts';
import type { RemoteCapability, RemoteWorker } from './wire.ts';

/** What this daemon knows of a named worker machine: its link is up, it was seen and is down, or it has never been seen. */
export type RemoteMachineState = 'online' | 'offline' | 'unknown';

/** How a remote process ended: its exit code (`null` when stopped by a signal) and one sentence a person can read. */
export interface RemoteEnd {
  readonly code: number | null;
  readonly sentence: string;
}

/**
 * One process running on a worker machine, driven like a child this daemon started: text in, text out, an end. It never
 * throws and never rejects: a link that drops is an end, with the sentence that says whose machine it was.
 */
export interface RemoteProcess {
  /** What the process wrote, in order. Closes when it ends. */
  readonly output: ReadableStream<Uint8Array>;
  /** Sends text to the process. Text sent after the end is dropped. */
  write(text: string): void;
  /** Asks the far end to stop it. */
  close(): void;
  /** Settles once, when it has ended for any reason. */
  readonly ended: Promise<RemoteEnd>;
}

export type RemoteOpen =
  | { readonly ok: true; readonly process: RemoteProcess }
  | { readonly ok: false; readonly sentence: string };

export interface RemoteOpenOptions {
  /** Bind an open to the exact link seen by the policy producer, including across an awaited audit. */
  readonly linkToken?: object;
  /**
   * Reach only the worker whose DEVICE ID is `machine`, never one that merely calls itself that. A name is text a worker chose;
   * the id is the identity its session proved. For a launch that carries a secret.
   */
  readonly byId?: true;
  /**
   * Runs once the worker is chosen and before anything is sent to it, with its device id. A throw refuses the open and sends
   * nothing (the audit record of a secret sent is written here, so no secret goes unrecorded).
   */
  readonly before?: (worker: string) => Promise<void>;
  /** Synchronous final check after the audit, immediately before the launch is sent. */
  readonly current?: () => boolean;
}

/** One worker whose link is up, with the way to talk to it. The id is the device id the session proved. */
export interface LinkedWorker extends RemoteWorker {
  readonly linkToken?: object;
  /**
   * One lane of this worker's link: a byte stream of its own that nothing else on the link can read or write (contract/lanes.ts).
   * A plugin takes the lane for what it runs and frames it as it likes.
   */
  lane(name: LaneName): ByteLink;
  /** Ends the link now, with the close that says its channel carried a frame nobody can read. */
  endBadChannel(): void;
}

/**
 * What Remotes lends another plugin that runs something over a worker's link. TWO WAYS IN, one link:
 *
 * - A LANE, for a plugin with a wire of its own (a phone's screen: pictures, touches, a text tree): who is linked, and a byte
 *   stream per link. A listener is told of every worker as it links, BEFORE the worker's first bytes are read, so it sees them
 *   all; end a lane's use by `lane(…).onClose`.
 * - A PROCESS, for a plugin that runs a program on the worker and drives it as text in and out (a remote browser): Remotes
 *   owns the channel numbering, the open/refused handshake, the caps and the end of each process.
 *
 * A machine is named by what the worker CALLS itself (display text it chose, not an identity): two live links with one name are
 * refused, never guessed between. A launch never falls back to this machine when the worker is not there.
 */
export interface RemotesApi {
  /** Registered worker labels for per-device placement controls, including offline workers. No key material. */
  registered?(): Promise<readonly { readonly id: string; readonly name: string }[]>;
  linked(): readonly LinkedWorker[];
  onLinked(listener: (worker: LinkedWorker) => void): Cancel;
  /** The capabilities a worker said it offers, when it is linked. */
  offers(id: string): readonly RemoteCapability[] | undefined;
  /** A machine is a worker's name or its device id. */
  state(machine: string): RemoteMachineState;
  /** Starts one process of `kind` on the machine. `launch` is the one text that kind's worker program reads. */
  open(machine: string, kind: ChannelKind, launch: string, options?: RemoteOpenOptions): Promise<RemoteOpen>;
  /** Stop admitting inherited launches immediately; settle only once the old policy is retired on that link. */
  retireProxy?(worker: string, linkToken?: object): Promise<void>;
}

export const RemotesPort = definePort<RemotesApi>('remotes');
