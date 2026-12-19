import { definePort } from '@ferretry/kernel/contract';
import type { ChannelKind } from './channel.ts';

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

/**
 * The seam other plugins reach worker machines through. A machine is named by what the worker CALLS itself (display text it
 * chose, not an identity): two live links with one name are refused, never guessed between. A launch never falls back to
 * this machine when the worker is not there.
 */
export interface RemotesApi {
  /** A machine is a worker's name or its device id. */
  state(machine: string): RemoteMachineState;
  /** Starts one process of `kind` on the machine. `launch` is the one text that kind's worker program reads. */
  open(machine: string, kind: ChannelKind, launch: string, options?: RemoteOpenOptions): Promise<RemoteOpen>;
}

export interface RemoteOpenOptions {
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
}

export const RemotesPort = definePort<RemotesApi>('remotes');
