/**
 * THE DAEMON NEVER WRITES A CORE DUMP (docs/secrets.md §Core dumps). Everything the daemon holds in memory — proxy
 * credentials, the CapSolver key, every `${secret:NAME}` it resolves for a child — would be copied into a core file if the
 * process crashed on a host with core dumps enabled. Two closes, both made at the very start of `fyd`, before any secret is read:
 *
 * - `RLIMIT_CORE` soft AND hard = 0, on Linux and macOS. The hard limit goes too, so nothing this process starts can raise it,
 *   and every child inherits it (a plugin child, a ferret): their memory holds secrets too.
 * - `prctl(PR_SET_DUMPABLE, 0)` on Linux, daemon only. It also closes the other doors a dumpable process leaves open: the
 *   kernel's `core_pattern` pipe handlers and a same-user `ptrace` / `/proc/<pid>/mem` read. The kernel resets it on `exec`,
 *   so no child inherits it (a plugin child is a process the daemon reads in `/proc`, which a non-dumpable one would refuse).
 *
 * The state is READ back from the kernel, never remembered, so the doctor and `fyd --check` report what is true now.
 */
import { dlopen, FFIType, ptr } from 'bun:ffi';
import { LIBC } from './pinned/directory-syscalls.ts';

/** `RLIMIT_CORE` is 4 on both supported platforms. */
const RLIMIT_CORE = 4;
const PR_GET_DUMPABLE = 3;
const PR_SET_DUMPABLE = 4;
/** `rlim_t` is an unsigned 64-bit integer; "no limit" is its maximum. */
const UNLIMITED = 2n ** 64n - 1n;

/** What the kernel says about this process right now. `undefined` where it could not be asked or the host has no such thing. */
export interface CoreDumpState {
  readonly platform: string;
  /** The soft core-file limit in bytes; `'unlimited'` when there is none. */
  readonly soft: number | 'unlimited' | undefined;
  readonly hard: number | 'unlimited' | undefined;
  /** Whether the process may be dumped or ptraced (`PR_GET_DUMPABLE`); `undefined` off Linux or when it could not be read. */
  readonly dumpable: boolean | undefined;
}

/** How much to close. A plugin child gets the limit only; the daemon gets the limit and the dumpable flag. */
export type CoreDumpClose = 'limit' | 'limit-and-dumpable';

const limitOf = (value: bigint): number | 'unlimited' => (value === UNLIMITED ? 'unlimited' : Number(value));

/** `prctl(option, value)` where there is one (Linux); `undefined` elsewhere or when it cannot be called. */
function prctl(option: number, value: bigint): number | undefined {
  if (process.platform !== 'linux') return undefined;
  try {
    const library = dlopen(LIBC, {
      prctl: { args: [FFIType.i32, FFIType.u64, FFIType.u64, FFIType.u64, FFIType.u64], returns: FFIType.i32 },
    });
    try {
      return library.symbols.prctl(option, value, 0n, 0n, 0n);
    } finally {
      library.close();
    }
  } catch {
    return undefined;
  }
}

/** Reads the state; every failure (no libc, an unsupported platform) is `undefined` for that fact. */
export function readCoreDumpState(): CoreDumpState {
  const platform = process.platform;
  if (platform !== 'linux' && platform !== 'darwin')
    return { platform, soft: undefined, hard: undefined, dumpable: undefined };
  try {
    const library = dlopen(LIBC, { getrlimit: { args: [FFIType.i32, FFIType.ptr], returns: FFIType.i32 } });
    try {
      const limits = new BigUint64Array(2);
      const read = library.symbols.getrlimit(RLIMIT_CORE, ptr(limits)) === 0;
      const flag = prctl(PR_GET_DUMPABLE, 0n);
      return {
        platform,
        soft: read ? limitOf(limits[0] ?? UNLIMITED) : undefined,
        hard: read ? limitOf(limits[1] ?? UNLIMITED) : undefined,
        dumpable: flag === 0 || flag === 1 || flag === 2 ? flag !== 0 : undefined,
      };
    } finally {
      library.close();
    }
  } catch {
    return { platform, soft: undefined, hard: undefined, dumpable: undefined };
  }
}

/** Whether the state is the closed one this module makes: core limit 0 (soft and hard) and, where it applies, not dumpable. */
export function coreDumpsClosed(state: CoreDumpState, close: CoreDumpClose = 'limit-and-dumpable'): boolean {
  const limit = state.soft === 0 && state.hard === 0;
  return close === 'limit' || state.platform !== 'linux' ? limit : limit && state.dumpable === false;
}

/**
 * Closes core dumps for this process and answers what the kernel then says. Never throws: a host where it cannot be done
 * answers its state as it stands, and the caller says so (a refused boot would leave the operator without a daemon at all).
 */
function closeCoreDumps(close: CoreDumpClose): CoreDumpState {
  const platform = process.platform;
  if (platform === 'linux' || platform === 'darwin') {
    try {
      const library = dlopen(LIBC, { setrlimit: { args: [FFIType.i32, FFIType.ptr], returns: FFIType.i32 } });
      try {
        library.symbols.setrlimit(RLIMIT_CORE, ptr(new BigUint64Array(2))); // soft 0, hard 0
        if (close === 'limit-and-dumpable') prctl(PR_SET_DUMPABLE, 0n);
      } finally {
        library.close();
      }
    } catch {
      // Reported by the read below: the state is what counts, not whether a call was made.
    }
  }
  return readCoreDumpState();
}

/**
 * What `fyd` does first after its own start-up guard: closes core dumps and, when the kernel does not confirm it, says so once on
 * `warn` (the daemon still starts: a refused boot would leave the operator with no daemon at all, and the doctor keeps saying it).
 */
export function closeCoreDumpsAtStart(pluginChild: boolean, warn: (line: string) => void): void {
  const close: CoreDumpClose = pluginChild ? 'limit' : 'limit-and-dumpable';
  if (!coreDumpsClosed(closeCoreDumps(close), close))
    warn('core dumps could not be closed; a crash could write the secrets this process holds to a core file.');
}
