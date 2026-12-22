import type { ScratchDirectory } from './scratch.ts';
import type { FencedPath } from '../bound.ts';
import type { BoundProgram } from './paths.ts';

/**
 * A one-shot, peer-attested channel from the daemon to ONE helper program that a child of ours starts (docker's
 * credential helper). Only for a manifest with `permissions.helperChannel`, and only one plugin may hold that. Linux only:
 * on macOS {@link HelperChannelPort.open} refuses (`linux_only`).
 *
 * WHY A SEALED FOLDER AND NOT A CHALLENGE TO THE HELPER. The token goes to the connection of a process the kernel names.
 * What a kernel fact cannot say is what that process did BEFORE it was looked at: a program put in the helper's place
 * could set up its own standard output, or hold the other end of the connection, and then run the genuine helper (the
 * pid, the parent and the start time all survive an `exec`). The argument that closes it:
 *
 *   IF nothing docker could start was changed from before docker started until the bytes are written, THEN the process
 *   docker started IS the genuine helper from its first instruction, so it opened its own connection, and its output
 *   goes to docker, because docker is the one that chose it.
 *
 * "Nothing docker could start" is three things, held as follows ({@link HelperChannel.seal}). (a) THE PROGRAM: the channel opens the
 * bound program once, compares that descriptor with the identity recorded at bind and keeps it open; the helper entry is a link
 * whose text is exactly `/proc/<daemon pid>/fd/<m>` ({@link HelperChannel.program}), so the kernel starts that very file whatever
 * its path, or any folder above it, was renamed to; `verify()` still catches bytes changed in place. (b) `config.json`: not a file
 * the seal watches but a memory file (`memfd`) sealed against write, grow, shrink and further sealing, the seals read back and a
 * missing one refusing, reached by a sealed link through the daemon's descriptor. The kernel refuses the write seal while any
 * writable mapping exists and refuses a writable mapping after it, so nothing opened before the seal can change what docker
 * reads. (c) THE NAMES: the daemon holds the run folder's descriptor and docker is given every path THROUGH it
 * (`ScratchDirectory.anchored`); after the caller's last write the channel records device, inode and change time (ns) of the folder,
 * each directory, the helper entry and each file, waits out the clock tick of the newest (20 ms; at most 250 ms, and a time
 * further ahead than that refuses), lists the run folder and every sealed folder and refuses any name that was not declared
 * (`h.sock` and the caller's `unsealed` names are; each of those must be an empty real folder), and records again. Before the bytes
 * are written (and at every look) the same facts are read again; any difference refuses with `folder`.
 *
 * ASSUMPTIONS, stated because the argument rests on them (the full list is in `docs/secrets.md`): docker is bound and root-owned;
 * its system plugin folders are root's and `PATH` is the sealed `bin` only; its working directory is the anchored folder; its
 * standard output is not a terminal; the caller gives an EXACT value for every environment name; the folder, the program and the
 * sealed files stay held until docker has ended (the deadline only stops listening, the caller's `close()` ends them); an install
 * the user can write is trusted as it was when bound; the filesystem stamps a change time on every rename, link, unlink and ordinary
 * write with a clock not behind this one by more than the tick (a write through a shared writable mapping may not be stamped, which
 * is why `config.json` is a sealed memory file); docker writes no name into a sealed folder; the folder's content changes only
 * through names in it (a same-user process that writes the daemon's memory has the token without this channel: the declared
 * same-user limit); the helper itself takes nothing from `HOME`, which is not watched after the seal; its loader and system libraries are root's; `h.sock` is not compared with the daemon's own socket (a replacement before the seal gets no token but could give docker a false answer); after the helper, docker sends the sign-in to `DOCKER_HOST`, and an exact value does not prove who listens there (rootless docker). The arguments and environment read from `/proc` are NOT the proof, since a process may rewrite its own memory;
 * the argument rests on the program being genuine from its first instruction. If any assumption holds not, the argument does not
 * either, and the doc says so.
 *
 * The daemon accepts connections on a `0600` Unix socket inside the run folder and gives bytes to a peer only when the
 * KERNEL says, about that peer, that it is: this user's, a direct child of the exact process the caller named with
 * {@link HelperChannel.parent}, the same live process (its start time has not changed), running the file the helper
 * program had when it was BOUND, started with exactly the expected arguments and an environment of only the allowed
 * names (and the exact values where one is given); then the request must be exactly `get` for the approved server,
 * within the delivery cap, while the channel is open. Every fact is read by the kernel (`SO_PEERCRED` for the pid,
 * `/proc` for the rest), never claimed by the peer. A check that fails, or that cannot be made, REFUSES: nothing falls
 * back, and the refusal is recorded by reason code only.
 */
export interface HelperChannelPort {
  /**
   * One socket at `<run folder>/h.sock`, `0600`, in an existing kernel scratch folder; {@link HelperChannel.path} names it
   * THROUGH the daemon's descriptor. Nothing listens before this call. Refuses on macOS with `code: 'linux_only'`.
   */
  open(folder: ScratchDirectory, spec: HelperChannelSpec): Promise<HelperChannel>;
}

/** One name of the helper's environment, and the exact value it must have when `value` is given. */
export interface HelperEnvironmentName {
  readonly name: string;
  readonly value?: string;
}

export interface HelperChannelSpec {
  /** The program the peer must be running, bound by `kernel.paths.bindProgram`; the peer is compared with the identity it had when it was bound. */
  readonly helper: BoundProgram;
  /** The one server a `get` may name (docker Hub: `https://index.docker.io/v1/`), compared exactly. */
  readonly server: string;
  /** How many `get`s may be answered with bytes, for this server only. */
  readonly maxDeliveries: 1 | 2 | 3 | 4;
  /** The channel closes itself this long after it opened, whatever happens (at most 10 minutes). */
  readonly deadlineMs: number;
  /** The helper's argument list, exactly (its `argv[0]` included): any other is refused as `arguments`. */
  readonly arguments: readonly string[];
  /**
   * The ONLY names the helper's environment may hold: what the daemon gives docker, what docker adds, and the variable
   * that names the socket. Any other name (`BUN_*`, `NODE_*`, `LD_*`, `DYLD_*`, `GLIBC_TUNABLES`, anything) refuses as
   * `environment`, an environment that is empty or cannot be read refuses, and a name given with a `value` must have it.
   */
  readonly environment: readonly HelperEnvironmentName[];
  /**
   * Told of the connections the channel refused, by reason code only (never a name, a path or a byte). Called for the
   * first refusal of a code and then when its count reaches a power of two, with the running count, so a flood is a
   * few calls and one count each, never one line per connection.
   */
  readonly refused: (reason: HelperRefusal, count: number) => void;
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
  /** The peer does not run the file the helper program had when it was bound. */
  | 'executable'
  /** The peer's arguments are not exactly the expected ones. */
  | 'arguments'
  /** The peer's environment is empty, unreadable, or holds a name (or a value) that is not allowed. */
  | 'environment'
  /** The run folder was not sealed, or something in it differs from the seal. */
  | 'folder'
  /** The request is not one well-formed line. */
  | 'request'
  /** A `get` for a server other than the approved one. */
  | 'server'
  /** The delivery cap was reached. */
  | 'deliveries'
  /** The channel was closed. */
  | 'closed'
  /** More connections were open than the channel allows. */
  | 'busy'
  /** A connection used up its total time: reading, the caller's answer, a fact read or a write. It is ended then, and its slot is free. */
  | 'timeout'
  /** An attested `get` arrived before the caller's `serve()`. */
  | 'unserved';

/** What the caller wrote into the run folder, to be recorded, checked and watched. Paths are relative to the run folder. */
export interface HelperSeal {
  /** Folders that must exist as folders: every folder above `helper` and each file, and any other the caller names. */
  readonly directories: readonly string[];
  /** The helper entry docker finds: it must be a link whose own text is exactly {@link HelperChannel.program}. */
  readonly helper: string;
  /**
   * Names directly in the run folder that exist but are NOT sealed (the caller's `HOME` for docker, an empty real folder: `seal()`
   * refuses it if it is missing, a link, or holds anything). Every other name in the run folder or in a sealed folder, found
   * by listing them after the clock tick, refuses the seal; `h.sock` is always allowed.
   */
  readonly unsealed?: readonly string[];
  /**
   * Files docker reads, with their exact bytes (docker's `config.json`). The caller does NOT write them: `seal()` makes each one a
   * memory file sealed against write, grow, shrink and further sealing (the seals read back; refused if one is missing) and makes the
   * name a link to it through the daemon's descriptor. A name that already exists refuses the seal.
   */
  readonly files: readonly { readonly rel: string; readonly bytes: Uint8Array }[];
}

export interface HelperChannel {
  /**
   * The socket's path THROUGH the daemon's descriptor of the run folder (`/proc/<daemon pid>/fd/<n>/h.sock`), given to the
   * helper through an environment variable (it is not a secret). The caller gives docker every other path the same way
   * (`ScratchDirectory.anchored`) and keeps the folder, and so the descriptor, open until docker has ended.
   */
  readonly path: FencedPath;
  /**
   * The bound helper program, named THROUGH the daemon's own read-only descriptor of it (`/proc/<daemon pid>/fd/<m>`). The channel
   * opened that descriptor once, in `open()`, compared it with the identity the program had when it was bound, and keeps it open
   * until {@link HelperChannel.close}. The helper entry the caller makes is a link whose text is EXACTLY this, so the kernel
   * starts that very file whatever its path, or any folder above it, is renamed to meanwhile; `seal()` refuses any other text.
   */
  readonly program: FencedPath;
  /**
   * Record the run folder, check what is there, and wait out the clock tick of the recorded times. Call it after the last
   * write and BEFORE docker is started; docker must be started only after the returned promise resolves. Refuses (throws)
   * when what is there is not what `seal` describes, or when the folder cannot be reached through the daemon's descriptor.
   */
  seal(seal: HelperSeal): Promise<void>;
  /**
   * The child the helper must descend from, called right after it was spawned. A connection that arrives before this is
   * waited for (a bounded moment) and then refused as `early`.
   */
  parent(child: { readonly pid: number }): void;
  /**
   * Each attested `get` calls this; the bytes it returns are written to the peer and then wiped, and `undefined` answers
   * "not found". Called at most `maxDeliveries` times, and a wait for it is bounded by the connection's own time limit.
   * This is where the caller re-checks its own approval right before delivery.
   */
  serve(answer: (request: HelperRequest) => Promise<Uint8Array | undefined>): void;
  /**
   * Ends every open connection, unlinks the socket, refuses everything after and ends the channel's descriptors of the program
   * (and of every sealed file). Idempotent. Always call it in `finally`, AFTER docker has ended: the channel closes itself at its
   * deadline, but only stops listening and delivering then, because docker may still be running and a descriptor number that was
   * closed could be given to another file, which docker would then start or read through the old path.
   */
  close(): Promise<void>;
}

/** What the peer asked. Only a `get` for the approved server is ever answered with bytes. */
export interface HelperRequest {
  readonly verb: 'get';
  readonly server: string;
}
