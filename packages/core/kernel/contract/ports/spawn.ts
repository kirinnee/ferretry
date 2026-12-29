import type { Duration } from '@ferretry/std';
import type { ChildEnvironment, FencedPath } from '../bound.ts';
import type { FerretId } from '../ids.ts';
import type { PinnedWorkingDirectory } from '../pinned.ts';

/** Separately authorized Git metadata, held by this plugin's roots for this read. */
export interface GitReadMetadata {
  readonly gitDirectory: PinnedWorkingDirectory;
  readonly commonDirectory: PinnedWorkingDirectory;
}

/**
 * The byte cap on what a child keeps (CORE-1; a root read's cap is its own `limitBytes`). Optional here: the host applies 1 MiB (and a 60 s deadline,
 * `SpawnOptions.timeout` / `RootReadLimits.timeout` in roots.ts) when a caller names none, once CORE-1 enforces it. A read cut
 * at the cap is an ERROR unless `allowTruncated` is set (a cut `git` or `capture-pane` output must never be parsed as
 * whole); with it the answer says it was cut.
 */
export interface ByteCapOptions {
  /** The most bytes of output kept; past it the child is killed at once (no blocked pipe). */
  readonly maxBytes?: number;
  /** Accept a cut answer: the result carries `truncated: true` instead of failing. */
  readonly allowTruncated?: true;
}

export interface SpawnOptions {
  /**
   * A fenced folder, or a directory held open by `RootHandle.pin` (`policyCwd`): the child starts INSIDE the held
   * object, installed for the instant of the spawn. A pin this plugin's roots did not mint is refused.
   */
  readonly cwd?: FencedPath | PinnedWorkingDirectory;
  /** Exact external Git metadata only: both live pins are rechecked by native path and device/inode at use. */
  readonly gitMetadata?: GitReadMetadata;
  /**
   * Plain values the half owns, or a Vault {@link ChildEnvironment} (secrets resolved for this child). A handle is
   * opened inside the kernel's adapter at exec time; its values never pass through the plugin (lead decision 9).
   */
  readonly env?: Readonly<Record<string, string>> | ChildEnvironment;
  readonly stdin?: string | Uint8Array;
  readonly timeout?: Duration;
  readonly signal?: AbortSignal;
  /**
   * A SEALED child (a secure copy's command capture): it sees only the host's sealed environment (the nine names a
   * child may inherit: `PATH`, `HOME`, `USER`, `LOGNAME`, `SHELL`, `LANG`, `LC_ALL`, `TMPDIR`, `TERM`) and what its caller
   * hands over in `env`. The host's tool environment (the proxy, ssh-agent and config variables a `git` or `gh` child is given)
   * is NEVER added, whatever the program is called: a name is no evidence that a program is the trusted tool.
   */
  readonly sealed?: true;
  /** `false` inherits no names at all, including sealed/tool overlays; only explicit `env` is supplied. */
  readonly inheritEnv?: false;
  /** Runs inside this ferret's limits. */
  readonly forFerret?: FerretId;
  /**
   * `start` only: the child starts in this systemd slice below the ferrets' one (the unit Terminals' `placement.voice()` prepared and
   * said), so its memory is counted there and ends there. The slice's last word must be in the manifest's `permissions.slices`. Give it
   * only when Terminals said the slice is ready: without a user manager the start fails. The child keeps its pid and its pipes.
   */
  readonly slice?: string;
  /**
   * `start` only: this many extra pipes beyond stdio 0-2, the child's fds 3, 4, … (today's Chrome launch,
   * `--remote-debugging-pipe` on 3 and 4). The daemon's ends are {@link ChildHandle.pipes}. At most 4.
   */
  readonly extraPipes?: number;
  /**
   * `start` only: the child gets its own session and process group (setsid), its stdio is ignored and it is
   * unreferenced, so it outlives this daemon (Browsers' platform link opener). Only for a program the manifest lists in
   * `permissions.detached` (a subset of `permissions.spawn`). Refused, before anything starts, with `run`/`runBytes`,
   * `forFerret`, `extraPipes`, `stdin`, a pinned `cwd`, `timeout`, `signal` or a Vault {@link ChildEnvironment}. The
   * handle's streams are empty and closed, `write` and `kill` throw, and `exited` is `null` at once: the kernel never
   * waits on it. The kernel logs the program's name and pid, never its arguments.
   */
  readonly detached?: true;
  /**
   * `start` only: the child leads its OWN process group (its stdio stays piped and the daemon still waits on it), and
   * `ChildHandle.kill` signals the whole group, so a manager's descendants end with it. It needs no manifest
   * entry: it only widens what `kill` reaches, to processes the child itself started. GAPS: Bun's `detached` is setsid,
   * so the group is its own session and on macOS (launchd stop, a terminal Ctrl-C) the manager can OUTLIVE the daemon,
   * which no longer signals it; and a descendant that calls setsid() itself leaves the group and escapes the group kill.
   */
  readonly ownGroup?: true;
  /**
   * `start` only: the child cannot outlive this daemon. The kernel checks `program` against the plugin's own
   * `permissions.spawn` as for any start, starts it exactly as it would untied (its arguments, environment, stdio and
   * `extraPipes`), and runs a watcher of its own BESIDE it (`host/tied-start.ts`) that ends it (SIGTERM,
   * {@link TIED_GRACE_SECONDS} seconds, SIGKILL) once the daemon is no longer its parent. The watcher takes nothing from
   * the child's options: its environment, shell and helpers are the kernel's, and a host without them refuses the start.
   * It needs no manifest entry beyond the program itself. Refused with `run`/`runBytes` and with `detached`.
   */
  readonly tied?: true;
}

/**
 * Seconds a tied child is given between SIGTERM and SIGKILL. A tied program that supervises another must finish its own
 * escalation inside this, or the watcher's SIGKILL of the supervisor would end it before it ended what it supervises.
 */
export const TIED_GRACE_SECONDS = 8;

/**
 * What `run` answers. A child that ended by a SIGNAL (its `timeout` ran out, its abort `signal` fired, or something
 * killed it) has no exit code of its own: `exitCode` is `null` and `signal` names the signal (`'SIGTERM'`). A child that
 * exited by itself answers its code and `signal: null`. So `exitCode === null` means a signal ended the child. It is
 * not a perfect timeout test: a child that catches the signal and exits by itself (say, with 143) still answers its own
 * code, so a timeout is not always told apart from a program's own non-zero verdict.
 */
export interface SpawnResult {
  readonly exitCode: number | null;
  readonly signal: string | null;
  readonly stdout: string;
  readonly stderr: string;
  /** `true` when `allowTruncated` was passed and the output was cut at `maxBytes` (CORE-1). */
  readonly truncated?: true;
}

/** What `run` takes: the options of every spawn, plus the byte cap. `runBytes` keeps its own per-stream caps. */
export interface SpawnRunOptions extends SpawnOptions, ByteCapOptions {
  /**
   * `run` only: ask for the exit code and nothing else. The child's stdout and stderr are IGNORED at spawn (never piped
   * into this process), so what it prints (an account name, say) can never be read, buffered or logged here; the result's
   * `stdout` and `stderr` are empty. The deadline, an abort and the exit code work as they do without it.
   */
  readonly discardOutput?: true;
}

/** `runBytes`: caps on what is kept of each stream (today's Git runner). */
export interface SpawnBytesOptions extends SpawnOptions {
  /** Default 1 MiB. Extra bytes are drained and discarded; `stdoutTruncated` is set. */
  readonly maxStdoutBytes?: number;
  /** Default 64 KiB. Extra bytes are drained and discarded; `stderrTruncated` is set. */
  readonly maxStderrBytes?: number;
  /** Opt in to killing the child and stopping both streams when either cap is exceeded. */
  readonly killOnOutputLimit?: boolean;
}

/** A finished child's raw stdout, capped (today's `GitExecution`). A timeout kills it (`SIGKILL`). */
export interface SpawnBytesResult {
  /** `-1` when capture abandons the child at a timeout, cancellation or output cap. */
  readonly exitCode: number;
  readonly stdout: Uint8Array;
  readonly stderr: string;
  readonly stdoutTruncated: boolean;
  readonly stderrTruncated: boolean;
  readonly timedOut: boolean;
}

export interface ChildHandle {
  readonly pid: number;
  readonly stdout: ReadableStream<Uint8Array>;
  readonly stderr: ReadableStream<Uint8Array>;
  write(chunk: string | Uint8Array): void;
  kill(signal?: string): void;
  readonly exited: Promise<number | null>;
  /**
   * The daemon's ends of the {@link SpawnOptions.extraPipes}, in order (the child's fd 3 first); empty without any.
   * Close-on-exec, so no other child inherits one. Hand them on (a worker's transport) and close with `closePipes`.
   */
  readonly pipes: readonly number[];
  /**
   * Releases the daemon's ends of the extra pipes, once; later calls do nothing. Call it when no read or write is in flight
   * on them. Where the runtime closes them itself when the child is finalized (Bun 1.3), this leaves that to it, so a
   * number is never closed twice.
   */
  closePipes(): void;
}

export interface SpawnPort {
  /** Only programs the manifest declared in `permissions.spawn`. */
  run(program: string, args: readonly string[], options?: SpawnRunOptions): Promise<SpawnResult>;
  /** The same, keeping stdout as bytes up to a cap and saying whether it was cut. */
  runBytes(program: string, args: readonly string[], options?: SpawnBytesOptions): Promise<SpawnBytesResult>;
  start(program: string, args: readonly string[], options?: SpawnOptions): ChildHandle;
}
