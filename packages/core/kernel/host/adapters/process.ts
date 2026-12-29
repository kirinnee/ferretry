import { close as closeDescriptor } from 'node:fs';
import { type Duration, END_ORDER, milliseconds } from '@ferretry/std';
import type { ChildEnvironment, ChildEnvironmentOpener } from '../../contract/bound.ts';
import type {
  ChildHandle,
  FetchPort,
  SpawnBytesOptions,
  SpawnBytesResult,
  SpawnOptions,
  SpawnPort,
  SpawnResult,
  WebSocketClient,
  WebSocketPort,
  WorkerHandle,
  WorkersPort,
} from '../../contract/ports.ts';
import { detachedAsked, detachedHandle, plainEnvironment } from '../detached.ts';
import { inSlice } from '../slices.ts';
import { PLUGIN_CHILD_FLAG } from '../plugin-child.ts';
import { tiedAsked } from '../tied-start.ts';
import { programName } from '../../manifest/reach.ts';
import { embeddedWorkerUrl } from './embedded-worker.ts';
import { childEndsBefore } from './end-order.ts';
import { ABANDONED, readCapped } from './process-capture.ts';
import { tieHelper, watchTiedChild } from './tied-watch.ts';
import {
  type AppleToolsFacts,
  programNotFoundError,
  realAppleToolsFacts,
  wouldRunAppleGitStub,
} from './apple-git-stub.ts';

/** What a child gets when its caller names no deadline or byte cap (CORE-1); a long-lived `start` has neither. */
export interface SpawnLimits {
  readonly timeout: Duration;
  readonly maxBytes: number;
}
export const DEFAULT_SPAWN_LIMITS: SpawnLimits = Object.freeze({
  timeout: milliseconds(60_000),
  maxBytes: 1024 * 1024,
});

/** How long a killed child's pipes are waited on: a grandchild may hold them open past the kill. */
const PIPE_GRACE_MS = 1_000;

/**
 * The unrestricted spawn adapter; the host wraps it per plugin (`restrictSpawn`). The child sees the base the host
 * names plus the caller's env, except `--plugin-child` launches of the daemon itself, whose environment is kernel-only.
 * A Vault `ChildEnvironment` is opened HERE, at exec time, by the bound opener, so its
 * values go straight into the child and never back to the caller (lead decision 9). A handle with no opener bound, or
 * one the opener does not recognise, refuses the start: it is never passed through as if it were plain values.
 */
/**
 * The spawn call a detached start makes (`Bun.spawn` in the daemon); a unit test passes a recorder instead, so it
 * can see `detached: true` and the ignored streams reach the call and `unref` run, with no real orphan left behind.
 */
export type DetachedSpawnCall = (
  argv: readonly string[],
  options: {
    readonly cwd?: string;
    readonly env: Readonly<Record<string, string>>;
    readonly stdin: 'ignore';
    readonly stdout: 'ignore';
    readonly stderr: 'ignore';
    readonly detached: true;
  },
) => { readonly pid: number; unref(): void };

const bunDetachedSpawn: DetachedSpawnCall = (argv, options) =>
  Bun.spawn([...argv], { ...options, env: { ...options.env } });

/**
 * A detached start (`SpawnOptions.detached`): its own session and process group (Bun's `detached` is `setsid`), all
 * three streams ignored, unreferenced so the daemon never waits on it. The gate (`allowDetachedSpawn`) already refused
 * every option a detached child cannot carry; this refuses them again so the adapter alone never starts one with a
 * pipe, a held folder or a secret environment.
 */
export function startDetached(
  program: string,
  args: readonly string[],
  options: SpawnOptions,
  env: (program: string, options: SpawnOptions | undefined, args: readonly string[]) => Record<string, string>,
  call: DetachedSpawnCall = bunDetachedSpawn,
): ChildHandle {
  const cwd = options.cwd;
  if (
    options.extraPipes !== undefined ||
    options.stdin !== undefined ||
    options.forFerret !== undefined ||
    options.timeout !== undefined ||
    options.signal !== undefined ||
    (cwd !== undefined && typeof cwd !== 'string') ||
    (options.env !== undefined && !plainEnvironment(options.env))
  )
    throw new Error(
      'A detached child takes no pipes, stdin, ferret, timeout, signal, held folder or secret environment.',
    );
  const child = call([program, ...args], {
    ...(cwd === undefined ? {} : { cwd }),
    env: env(program, options, args),
    stdin: 'ignore',
    stdout: 'ignore',
    stderr: 'ignore',
    detached: true,
  });
  child.unref();
  return detachedHandle(child.pid);
}

/** A stream with nothing in it, already closed: what an ignored stdout or stderr reads as. */
const emptyStream = (): ReadableStream<Uint8Array> =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      controller.close();
    },
  });

/** Bun's `signalCode` as text: its name (`'SIGTERM'`), and `null` for a child no signal ended. */
const signalName = (code: string | number | null): string | null => (code === null ? null : String(code));

/** The most extra pipes one child may have (Chrome's DevTools pipe needs two). */
const MAX_EXTRA_PIPES = 4;

/**
 * WHO CLOSES THE DAEMON'S END OF AN EXTRA PIPE depends on the runtime, and this is the one place that knows.
 * - Bun 1.4.0 and later: reading `child.stdio` hands the descriptors to the caller and finalization skips them, so
 *   `closePipes` is the only close there is (bun-v1.4.4 src/runtime/api/bun/subprocess.rs L903-L936, the getter, and
 *   L1292-L1301, finalize_streams closing only OwnedFd).
 * - Bun 1.3.x: Bun keeps the descriptors and closes them when the child is finalized (bun-v1.3.13
 *   src/bun.js/api/bun/subprocess.zig L726-L745, finalizeStreams), so a close here would be a second close of a number the
 *   next child may already hold.
 * One owner either way. FAIL SAFE: a version that is unknown or does not parse counts as "the caller owns them", because
 * a leaked descriptor per child is the worse failure on what ships (the pinned Bun is 1.4.x, nix/bun.nix).
 */
const callerOwnsExtraPipes = (): boolean => {
  const match = /^(\d+)\.(\d+)/u.exec(Bun.version);
  if (match === null) return true;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  return !(major === 1 && minor < 4);
};

/**
 * The NON-secret environment names `git` and `gh` children are given from the daemon's own environment, so a
 * keyring-backed `gh` (the session bus and runtime directory), its own config folder, an ssh agent for clones and an
 * operator's proxy keep working. Every other name, and every token (`GH_TOKEN`, `GITHUB_TOKEN`, ...), stays out: a
 * name is added here only when it can hold no credential of its own (the proxy variables are the one known exception: see docs/secrets.md).
 */
export const TOOL_ENVIRONMENT_NAMES: readonly string[] = Object.freeze([
  'XDG_CONFIG_HOME',
  'XDG_RUNTIME_DIR',
  'DBUS_SESSION_BUS_ADDRESS',
  'GH_CONFIG_DIR',
  'SSH_AUTH_SOCK',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'NO_PROXY',
  'http_proxy',
  'https_proxy',
  'no_proxy',
]);

/**
 * The ONLY names a SEALED child (`SpawnOptions.sealed`) inherits from the daemon, by name: v4's allowlist
 * (`bun-secret-child-runner.ts`). An allowlist, not a filter: the daemon loads its own configured secrets into its own
 * environment, and none of them, nor the proxy credentials of {@link TOOL_ENVIRONMENT_NAMES}, may reach a child whose output
 * a copy's masking cannot see into.
 */
export const SEALED_ENVIRONMENT_NAMES: readonly string[] = Object.freeze([
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'SHELL',
  'LANG',
  'LC_ALL',
  'TMPDIR',
  'TERM',
]);

/** The sealed names that are set in `source`: nothing else of it is copied. */
export function sealedEnvironment(source: Readonly<Record<string, string | undefined>>): Record<string, string> {
  const picked: Record<string, string> = {};
  for (const name of SEALED_ENVIRONMENT_NAMES) {
    const value = source[name];
    if (typeof value === 'string') picked[name] = value;
  }
  return picked;
}

/**
 * The ONLY names a host-manager child (`systemctl`, `systemd-run`, and `tmux`, see {@link MANAGER_PROGRAMS}) is given
 * from the daemon's own environment: the two by which a `--user` manager is found. Without them the child cannot reach the session bus, so Terminals' resource-limit
 * probe falls to "no manager" and the limits silently stop protecting the host (v4 inherited the whole environment here).
 * Deliberately not {@link TOOL_ENVIRONMENT_NAMES}: no proxy, no ssh agent, no config folder, and never a token.
 */
export const MANAGER_ENVIRONMENT_NAMES: readonly string[] = Object.freeze([
  'XDG_RUNTIME_DIR',
  'DBUS_SESSION_BUS_ADDRESS',
]);

/** The manager names that are set in `source`: nothing else of it is copied. */
export function managerEnvironment(source: Readonly<Record<string, string | undefined>>): Record<string, string> {
  const picked: Record<string, string> = {};
  for (const name of MANAGER_ENVIRONMENT_NAMES) {
    const value = source[name];
    if (typeof value === 'string' && value !== '') picked[name] = value;
  }
  return picked;
}

/** What `realAdapters` is given besides the plain base: the tool overlay, the manager overlay and the sealed allowlist, all from one source. */
export function childEnvironments(source: Readonly<Record<string, string | undefined>>): {
  readonly toolEnv: Record<string, string>;
  readonly managerEnv: Record<string, string>;
  readonly sealedEnv: Record<string, string>;
} {
  return {
    toolEnv: toolEnvironment(source),
    managerEnv: managerEnvironment(source),
    sealedEnv: sealedEnvironment(source),
  };
}

/** The programs that are given {@link TOOL_ENVIRONMENT_NAMES}. */
const TOOL_PROGRAMS: ReadonlySet<string> = new Set(['git', 'gh']);

/**
 * The programs that are given {@link MANAGER_ENVIRONMENT_NAMES}. `tmux` is one because a limited pane's FIRST program is
 * `systemd-run --user --scope` (Terminals' ferret limits), and a pane sees only the tmux server's environment and what its
 * launching client copies in: a server started with nothing but the base had a pane whose `systemd-run` could not reach
 * the user manager ("Failed to connect to bus: No medium found"), so every limited ferret, agent terminal and agent job
 * exited 1 at once while the daemon's own probe, run as `systemd-run` with these names, said the scope worked.
 */
/** Verified keychain helpers (gjs/security) get the same two non-secret session names. */
const MANAGER_PROGRAMS: ReadonlySet<string> = new Set(['systemctl', 'systemd-run', 'tmux', 'gjs', 'security']);

/**
 * The programs whose number in the end order the daemon leaves alone (`end-order.ts`): `tmux`, because the server that holds
 * every ferret is born from such a child and must not be ended before the ferrets in it, and what only asks the user manager.
 */
const KEEPS_ITS_NUMBER: ReadonlySet<string> = new Set(['tmux', 'systemctl', 'systemd-run', 'busctl']);

/** A daemon worker inherits only these names from the kernel's base, never caller values or tool overlays. */
const DAEMON_CHILD_ENVIRONMENT_NAMES = ['PATH', 'HOME'] as const;

/** The allow-listed names that are set in `source`: nothing else of it is copied. */
export function toolEnvironment(source: Readonly<Record<string, string | undefined>>): Record<string, string> {
  const picked: Record<string, string> = {};
  for (const name of TOOL_ENVIRONMENT_NAMES) {
    const value = source[name];
    if (typeof value === 'string' && value !== '') picked[name] = value;
  }
  return picked;
}

/**
 * What a child sees: the host's base, the allow-listed tool environment when the program is `git` or `gh`, the manager
 * environment when it is `systemctl` or `systemd-run`, then the caller's own env (which wins). A token the caller hands
 * over is the caller's act; the host adds none.
 */
export function childEnvironment(
  program: string,
  baseEnv: Readonly<Record<string, string>>,
  tools: Readonly<Record<string, string>>,
  extra: Record<string, string>,
  managers: Readonly<Record<string, string>> = {},
): Record<string, string> {
  const name = program.slice(program.lastIndexOf('/') + 1);
  return {
    ...baseEnv,
    ...(TOOL_PROGRAMS.has(name) ? tools : {}),
    ...(MANAGER_PROGRAMS.has(name) ? managers : {}),
    ...extra,
  };
}

export function bunSpawn(
  baseEnv: Readonly<Record<string, string>>,
  opener: () => ChildEnvironmentOpener | undefined = () => undefined,
  tools: Readonly<Record<string, string>> = {},
  /** What a SEALED child inherits ({@link sealedEnvironment}); absent, a sealed child sees only its caller's env. */
  sealedBase: Readonly<Record<string, string>> = {},
  /** What `systemctl` / `systemd-run` children inherit ({@link managerEnvironment}). */
  managers: Readonly<Record<string, string>> = {},
  /** The deadline and byte cap a caller that names none is given. */
  defaults: SpawnLimits = DEFAULT_SPAWN_LIMITS,
  /** How a tied start finds its helper and watches its child; the real ones, unless a test makes one fail. */
  tie: { readonly helper: () => string; readonly watch: (pid: number, sleep: string) => void } = {
    helper: tieHelper,
    watch: watchTiedChild,
  },
  /** What a Mac's developer tools look like (files only); the real look, unless a test injects facts. */
  appleTools: AppleToolsFacts = realAppleToolsFacts,
): SpawnPort {
  /**
   * macOS without the Command Line Tools: `/usr/bin/git` is Apple's stub, and RUNNING it opens an install window. Refuse such a
   * start as a program that is not there, so the daemon never opens that window from the background (the installer no longer
   * installs git first). Asked at every start, so git works right after the tools are installed.
   */
  const refuseAppleGitStub = (program: string): void => {
    if (wouldRunAppleGitStub(program, baseEnv.PATH, appleTools)) throw programNotFoundError(program);
  };
  // Fixed when the kernel builds the adapter. Loader/runtime options must not run code before --plugin-child dispatch.
  const daemonEnv: Record<string, string> = {};
  for (const name of DAEMON_CHILD_ENVIRONMENT_NAMES) {
    const value = baseEnv[name];
    if (value !== undefined) daemonEnv[name] = value;
  }
  Object.freeze(daemonEnv);
  const env = (program: string, options: SpawnOptions | undefined, args: readonly string[]): Record<string, string> =>
    program === process.execPath && args[0] === PLUGIN_CHILD_FLAG
      ? { ...daemonEnv }
      : options?.inheritEnv === false
        ? resolveEnv(options.env, opener())
        : options?.sealed === true
          ? // Never the tool overlay, whatever the program is called.
            { ...sealedBase, ...resolveEnv(options.env, opener()) }
          : childEnvironment(program, baseEnv, tools, resolveEnv(options?.env, opener()), managers);
  /**
   * One piped child. `signalCode` is read from the Bun subprocess after `exited` settles: a killed child (Bun's
   * `timeout`, an abort `signal`, `kill`) resolves `exited` with `128 + n` while `signalCode` names the signal, and
   * `run` answers that as `exitCode: null` plus the signal. The handle is the frozen `ChildHandle`, which has no such member.
   */
  const spawnChild = (
    program: string,
    args: readonly string[],
    options?: SpawnOptions & { readonly discardOutput?: true },
  ): { readonly handle: ChildHandle; readonly signalCode: () => string | null } => {
    refuseAppleGitStub(program);
    const cwd = options?.cwd;
    // A pin is installed for exactly the one spawn statement, no await inside the bracket, and the child is given
    // `.`: it inherits the held directory and resolves `.` against it, never a name re-resolved after the fact.
    const release = cwd === undefined || typeof cwd === 'string' ? undefined : cwd.install();
    const extra = options?.extraPipes ?? 0;
    if (!Number.isInteger(extra) || extra < 0 || extra > MAX_EXTRA_PIPES)
      throw new RangeError(`extraPipes must be a whole number from 0 to ${String(MAX_EXTRA_PIPES)}`);
    const discard = options?.discardOutput === true;
    const slice = options?.slice;
    let child: Bun.Subprocess<'pipe', 'pipe' | 'ignore', 'pipe' | 'ignore'>;
    try {
      child = Bun.spawn(slice === undefined ? [program, ...args] : [...inSlice(slice, program, args)], {
        ...(cwd === undefined ? {} : { cwd: typeof cwd === 'string' ? cwd : '.' }),
        // The child's own environment; in a slice also the two names that reach the user's manager.
        env: { ...env(program, options, args), ...(slice === undefined ? {} : managers) },
        ...(extra === 0
          ? { stdin: 'pipe', stdout: discard ? 'ignore' : 'pipe', stderr: discard ? 'ignore' : 'pipe' }
          : {
              stdio: [
                'pipe',
                discard ? 'ignore' : 'pipe',
                discard ? 'ignore' : 'pipe',
                ...Array.from({ length: extra }, () => 'pipe' as const),
              ],
            }),
        ...(options?.signal === undefined ? {} : { signal: options.signal }),
        ...(options?.timeout === undefined ? {} : { timeout: options.timeout }),
        ...(options?.ownGroup === true ? { detached: true } : {}),
      });
    } finally {
      release?.();
    }
    // Before anything is asked of it: when memory runs out this child is ended, not the daemon (docs/ferret-limits.md).
    if (!KEEPS_ITS_NUMBER.has(programName(program))) childEndsBefore(child.pid, END_ORDER.ferret);
    if (options?.stdin !== undefined) {
      child.stdin.write(options.stdin);
      void child.stdin.end();
    }
    // Reading `stdio` hands the daemon's ends over; Bun made them close-on-exec.
    const pipes = extra === 0 ? [] : (child.stdio as unknown as readonly (number | null)[]).slice(3, 3 + extra);
    let pipesOpen = pipes.length > 0;
    const ownsPipes = callerOwnsExtraPipes();
    const handle: ChildHandle = {
      pid: child.pid,
      pipes: pipes.filter((fd): fd is number => typeof fd === 'number'),
      closePipes: () => {
        if (!pipesOpen) return;
        pipesOpen = false;
        if (!ownsPipes) return;
        for (const fd of pipes) if (typeof fd === 'number') closeDescriptor(fd, () => undefined);
      },
      // An ignored stream is never piped, so there is nothing to read: the handle's is an empty, closed one.
      stdout: child.stdout ?? emptyStream(),
      stderr: child.stderr ?? emptyStream(),
      write: chunk => {
        // A child that ends before it has read everything says so by its end (`exited`): the broken pipe of a write that still waits is no
        // error of its own, and nobody could catch it.
        Promise.resolve(child.stdin.write(chunk)).catch(() => undefined);
      },
      kill: signal => {
        const name = (signal ?? 'SIGTERM') as NodeJS.Signals;
        if (options?.ownGroup !== true) return child.kill(name);
        // The child leads its own group (`ownGroup`): signal every member, then the child itself if the group is gone.
        try {
          process.kill(-child.pid, name);
        } catch {
          child.kill(name);
        }
      },
      exited: child.exited.then(code => code),
    };
    return { handle, signalCode: () => signalName(child.signalCode) };
  };
  const start = (program: string, args: readonly string[], options?: SpawnOptions): ChildHandle => {
    if (detachedAsked(options)) {
      refuseAppleGitStub(program);
      return startDetached(program, args, options, env);
    }
    if (!tiedAsked(options)) return spawnChild(program, args, options).handle;
    // The helper is resolved BEFORE anything runs; the child itself is started exactly as an untied one is, and its
    // watcher right after it. A child that cannot be watched is ended: tied or not at all.
    const sleep = tie.helper();
    const { handle } = spawnChild(program, args, options);
    try {
      tie.watch(handle.pid, sleep);
    } catch (error) {
      handle.kill('SIGKILL');
      throw error;
    }
    return handle;
  };
  return {
    start,
    runBytes: async (program, args, options): Promise<SpawnBytesResult> => {
      if (detachedAsked(options)) throw new Error('A detached child is started with start, never runBytes.');
      const maxStdout = checkedLimit(options?.maxStdoutBytes, DEFAULT_STDOUT_LIMIT, 'maxStdoutBytes');
      const maxStderr = checkedLimit(options?.maxStderrBytes, DEFAULT_STDERR_LIMIT, 'maxStderrBytes');
      // The timeout is ours (SIGKILL, then stop reading): a grandchild holding the pipe cannot hang the caller.
      const { timeout = defaults.timeout, signal, ...rest } = options ?? {};
      signal?.throwIfAborted();
      // The child leads its own process group, so every kill below takes its grandchildren with it (CORE-1).
      const child = start(program, args, { ...(rest as SpawnBytesOptions), ownGroup: true });
      let timedOut = false;
      const abandoned = Promise.withResolvers<typeof ABANDONED>();
      const stop = () => {
        child.kill('SIGKILL');
        abandoned.resolve(ABANDONED);
      };
      signal?.addEventListener('abort', stop, { once: true });
      if (signal?.aborted === true) stop();
      const timer = setTimeout(() => {
        timedOut = true;
        stop();
      }, timeout);
      try {
        const [exited, stdout, stderr] = await Promise.all([
          Promise.race([child.exited, abandoned.promise]),
          readCapped(
            child.stdout,
            maxStdout,
            abandoned.promise,
            options?.killOnOutputLimit === true ? stop : undefined,
          ),
          readCapped(
            child.stderr,
            maxStderr,
            abandoned.promise,
            options?.killOnOutputLimit === true ? stop : undefined,
          ),
        ]);
        return {
          exitCode: exited === ABANDONED || exited === null ? -1 : exited,
          stdout: stdout.bytes,
          stderr: new TextDecoder().decode(stderr.bytes),
          stdoutTruncated: stdout.truncated,
          stderrTruncated: stderr.truncated,
          timedOut,
        };
      } finally {
        if (timer !== undefined) clearTimeout(timer);
        signal?.removeEventListener('abort', stop);
      }
    },
    run: async (program, args, options): Promise<SpawnResult> => {
      if (detachedAsked(options)) throw new Error('A detached child is started with start, never run.');
      const maxBytes = checkedLimit(options?.maxBytes, defaults.maxBytes, 'maxBytes');
      const { signal: aborter, timeout: named, ...rest } = options ?? {};
      const timeout = named ?? defaults.timeout;
      aborter?.throwIfAborted();
      // The child leads its own process group and the deadline, the cap and an abort are ours: each kill signals the
      // whole group, so no grandchild is left running (CORE-1). Bun's own `timeout` / `signal` reach only the child.
      const { handle: child, signalCode } = spawnChild(program, args, { ...rest, ownGroup: true });
      const abandoned = Promise.withResolvers<typeof ABANDONED>();
      let capped = false;
      let ended = false;
      let hardKill: ReturnType<typeof setTimeout> | undefined;
      /** SIGTERM the group now; whatever still holds a pipe a moment later is SIGKILLed and the reads are given up. */
      const end = (): void => {
        if (ended) return;
        ended = true;
        child.kill('SIGTERM');
        hardKill = setTimeout(() => {
          child.kill('SIGKILL');
          abandoned.resolve(ABANDONED);
        }, PIPE_GRACE_MS);
      };
      const stop = (): void => {
        capped = true;
        ended = true;
        child.kill('SIGKILL');
        abandoned.resolve(ABANDONED);
      };
      const deadline = setTimeout(end, timeout);
      aborter?.addEventListener('abort', end, { once: true });
      try {
        const [stdout, stderr, exited] = await Promise.all([
          readCapped(child.stdout, maxBytes, abandoned.promise, stop),
          readCapped(child.stderr, maxBytes, abandoned.promise, stop),
          Promise.race([child.exited, abandoned.promise]),
        ]);
        if (capped && (stdout.truncated || stderr.truncated) && options?.allowTruncated !== true)
          throw new Error(
            `${programName(program)} wrote more than ${String(maxBytes)} bytes of output, so it was stopped and its output is not used. ` +
              'Raise the limit with maxBytes in the run options, or pass allowTruncated: true to accept a cut answer.',
          );
        const decoder = new TextDecoder();
        const out = decoder.decode(stdout.bytes);
        const err = decoder.decode(stderr.bytes);
        const cut = stdout.truncated || stderr.truncated ? ({ truncated: true } as const) : {};
        // A child ended by a signal (a timeout, an abort, a kill) has NO exit code: Bun's `exited` says 128 + n,
        // which a caller would read as the program's own verdict.
        const signal = signalCode() ?? (exited === ABANDONED || capped ? 'SIGKILL' : null);
        return signal === null
          ? { exitCode: exited as number, signal: null, stdout: out, stderr: err, ...cut }
          : { exitCode: null, signal, stdout: out, stderr: err, ...cut };
      } finally {
        clearTimeout(deadline);
        clearTimeout(hardKill);
        aborter?.removeEventListener('abort', end);
        // A deadline, cap or abort leaves nothing of the group behind, even a grandchild that holds no pipe.
        if (ended) child.kill('SIGKILL');
      }
    },
  };
}

/** Today's Git runner limits. */
const DEFAULT_STDOUT_LIMIT = 1024 * 1024;
const DEFAULT_STDERR_LIMIT = 64 * 1024;

function checkedLimit(value: number | undefined, fallback: number, label: string): number {
  const limit = value ?? fallback;
  if (!Number.isSafeInteger(limit) || limit < 0) throw new RangeError(`${label} must be a non-negative safe integer`);
  return limit;
}

/** Plain values pass as they are; anything else must be a handle the bound opener recognises. */
export function resolveEnv(
  env: Readonly<Record<string, string>> | ChildEnvironment | undefined,
  opener: ChildEnvironmentOpener | undefined,
): Readonly<Record<string, string>> {
  if (env === undefined) return {};
  let opened: Readonly<Record<string, string>> | undefined;
  try {
    opened = opener?.open(env as ChildEnvironment);
  } catch {
    opened = undefined;
  }
  if (opened !== undefined) return opened;
  const entries = Object.entries(env as Record<string, unknown>);
  if (Object.getPrototypeOf(env) === Object.prototype && entries.every(([, value]) => typeof value === 'string'))
    return env as Readonly<Record<string, string>>;
  throw new Error('This child needs secrets the Vault did not open, so it was not started.');
}

export function globalFetch(): FetchPort {
  return { request: async (url, init) => await fetch(url, init) };
}

/**
 * How long `terminate()` waits for the thread to end. A statement inside native code cannot be interrupted, so a thread can outlive
 * the request to end it: past this the call answers anyway (a caller that must know waits for the exit it observes itself).
 */
const WORKER_END_WAIT_MS = 5_000;

export function bunWorkers(): WorkersPort {
  return {
    start: (moduleUrl, options): WorkerHandle => {
      // `workerData` carries only what the host put there (the resolved sqlite grants); `state` itself is the host's.
      const given = options as
        | { readonly workerData?: unknown; readonly transferList?: readonly unknown[] }
        | undefined;
      const data = given?.workerData;
      // A compiled binary holds its worker programs embedded beside the entry, not where the plugin's URL points.
      const worker = new Worker(embeddedWorkerUrl(moduleUrl), {
        ...(options?.name === undefined ? {} : { name: options.name }),
        ...(options?.env === undefined ? {} : { env: { ...options.env } }),
        ...(data === undefined ? {} : { workerData: data }),
        ...(given?.transferList === undefined ? {} : { transferList: [...given.transferList] }),
      } as WorkerOptions);
      // The thread's end, whichever way it came: a terminate that answers before it would tell a caller that what the thread held is let go.
      const ended = new Promise<void>(resolve => worker.addEventListener('close', () => resolve(), { once: true }));
      return {
        post: (message, transfer) => worker.postMessage(message, [...(transfer ?? [])]),
        onMessage: listener => {
          const handler = (event: MessageEvent): void => listener(event.data);
          worker.addEventListener('message', handler);
          return () => worker.removeEventListener('message', handler);
        },
        onExit: listener => {
          let reason: string | undefined;
          let told = false;
          const onError = (event: ErrorEvent): void => {
            reason = event.message || String(event.error ?? 'the worker failed');
          };
          const onClose = (event: Event): void => {
            if (told) return;
            told = true;
            const given = (event as Event & { readonly code?: number }).code ?? 0;
            // an uncaught error is a failure even when the runtime reports the thread's code as 0
            const code = reason !== undefined && given === 0 ? 1 : given;
            listener(reason === undefined ? { code } : { code, reason });
          };
          worker.addEventListener('error', onError);
          worker.addEventListener('close', onClose);
          return () => {
            worker.removeEventListener('error', onError);
            worker.removeEventListener('close', onClose);
          };
        },
        terminate: async () => {
          worker.terminate();
          let timer: ReturnType<typeof setTimeout> | undefined;
          const bound = new Promise<void>(resolve => {
            timer = setTimeout(resolve, WORKER_END_WAIT_MS);
          });
          await Promise.race([ended, bound]);
          clearTimeout(timer);
        },
      };
    },
  };
}

/** Today's relay carrier dial, `new WebSocket(url)` and nothing more; the host narrows it per plugin. */
export function bunWebSockets(): WebSocketPort {
  return { connect: url => new WebSocket(url) as unknown as WebSocketClient };
}

/** The adapter a host without one gets: every dial refused, so a test can never reach the network by accident. */
export function noWebSockets(): WebSocketPort {
  return {
    connect: () => {
      throw new Error('This host opens no WebSocket connections.');
    },
  };
}
