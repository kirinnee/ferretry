import type { ScratchDirectory } from './scratch.ts';
import type { FencedPath } from '../bound.ts';
import type { BoundProgram } from './paths.ts';

/**
 * A one-shot, peer-attested channel from the daemon to ONE helper program that a child of ours starts (docker's
 * credential helper). Only for a manifest with `permissions.helperChannel`, and only one plugin may hold that.
 *
 * The daemon accepts connections on a `0600` Unix socket inside a kernel scratch folder and gives bytes to a peer only
 * when the KERNEL says, about that peer, that it is: this user's, a direct child of the exact process the caller named
 * with {@link HelperChannel.parent}, the same live process (its start time has not changed), running the bound helper
 * program, with no loader injection in its environment; then the request must be exactly `get` for the approved server,
 * within the delivery cap, while the channel is open. Every fact is read by the kernel (`SO_PEERCRED` /
 * `LOCAL_PEERPID` for the pid, `/proc` or `ps` for the rest), never claimed by the peer. A check that fails, or that
 * cannot be made, REFUSES: nothing falls back, and the refusal is recorded by reason code only.
 */
export interface HelperChannelPort {
  /** One socket at `<folder>/h.sock`, `0600`, in an existing kernel scratch folder. Nothing listens before this call. */
  open(folder: ScratchDirectory, spec: HelperChannelSpec): Promise<HelperChannel>;
}

export interface HelperChannelSpec {
  /** The program the peer must be running, bound by `kernel.paths.bindProgram`. */
  readonly helper: BoundProgram;
  /** The one server a `get` may name (docker Hub: `https://index.docker.io/v1/`), compared exactly. */
  readonly server: string;
  /** How many `get`s may be answered with bytes, for this server only. */
  readonly maxDeliveries: 1 | 2 | 3 | 4;
  /** The channel closes itself this long after it opened, whatever happens (at most 10 minutes). */
  readonly deadlineMs: number;
  /** Told, by reason code only, of every connection the channel refused. Never a name, a path or a byte. */
  readonly refused?: (reason: HelperRefusal) => void;
}

/** Why a connection got nothing. A code, never a sentence from the peer. */
export type HelperRefusal =
  /** The peer is not this user's. */
  | 'uid'
  /** A fact about the peer or the parent could not be read: unknowable is refused. */
  | 'unreadable'
  /** `parent()` was not called before the connection (or was never called). */
  | 'early'
  /** The peer is not a direct child of the process named by `parent()`. */
  | 'parent'
  /** The named parent, or the peer, is not the same live process it was (a reused pid), or the peer is older than its parent. */
  | 'reused'
  /** The peer does not run the bound helper program (a swapped link, a shell wrapper). */
  | 'executable'
  /** The peer's environment carries a loader variable (`LD_*`, `DYLD_*`). */
  | 'loader'
  /** The request is not one well-formed line. */
  | 'request'
  /** A `get` for a server other than the approved one. */
  | 'server'
  /** The delivery cap was reached. */
  | 'deliveries'
  /** The channel was closed. */
  | 'closed';

export interface HelperChannel {
  /** The socket's path, given to the helper through an environment variable (it is not a secret). */
  readonly path: FencedPath;
  /**
   * The child the helper must descend from, called right after it was spawned. A connection that arrives before this is
   * waited for (a bounded moment) and then refused as `early`.
   */
  parent(child: { readonly pid: number }): void;
  /**
   * Each attested `get` calls this; the bytes it returns are written to the peer, and `undefined` answers "not found".
   * Called at most `maxDeliveries` times. This is where the caller re-checks its own approval right before delivery.
   */
  serve(answer: (request: HelperRequest) => Promise<Uint8Array | undefined>): void;
  /** Unlinks the socket and refuses everything after. Idempotent. Always call it in `finally`. */
  close(): Promise<void>;
}

/** What the peer asked. Only a `get` for the approved server is ever answered with bytes. */
export interface HelperRequest {
  readonly verb: 'get';
  readonly server: string;
}
