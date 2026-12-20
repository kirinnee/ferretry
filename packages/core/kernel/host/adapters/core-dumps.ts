/**
 * THE DAEMON NEVER WRITES A CORE DUMP (docs/secrets.md §Core dumps). Everything the daemon holds in memory — proxy
 * credentials, the CapSolver key, every `${secret:NAME}` it resolves for a child — would be copied into a core file if the
 * process crashed on a host with core dumps enabled. One close, made at the very start of `fyd`, before any secret is read:
 *
 * - `RLIMIT_CORE` soft AND hard = 0, on Linux and macOS. The hard limit goes too, so nothing this process starts can raise it,
 *   and every child inherits it (a plugin child, a ferret): their memory holds secrets too.
 *
 * There is deliberately NO `prctl(PR_SET_DUMPABLE, 0)`. A non-dumpable process makes `/proc/<pid>/fd` root-owned, so the
 * daemon's own children could no longer chdir into a pinned folder (`cwd: /proc/<daemon>/fd/<n>`, see
 * `ProcfsSessionRootPinner`) and it could no longer read another `fyd`'s descriptors. The limit already stops a core file.
 *
 * The state is READ back from the kernel, never remembered, so the doctor and `fyd --check` report what is true now.
 */
import { dlopen, FFIType, ptr } from 'bun:ffi';
import { LIBC } from './pinned/directory-syscalls.ts';

/** `RLIMIT_CORE` is 4 on both supported platforms. */
const RLIMIT_CORE = 4;
/** `rlim_t` is an unsigned 64-bit integer; "no limit" is its maximum on Linux, `2^63-1` on macOS. */
const UNLIMITED = 2n ** 64n - 1n;
const UNLIMITED_DARWIN = 2n ** 63n - 1n;

/**
 * What the process asks of the host: which platform it is, which libc to call and which limit to close. The real one is
 * `THIS_HOST`; a test hands another (a platform, a library that is absent, a limit the kernel refuses) instead of skipping.
 */
export interface CoreDumpHost {
  readonly platform: string;
  readonly libc: string;
  readonly resource: number;
}

/** This process on this machine. */
export const THIS_HOST: CoreDumpHost = { platform: process.platform, libc: LIBC, resource: RLIMIT_CORE };

/** What the kernel says about this process right now. `undefined` where it could not be asked or the host has no such thing. */
export interface CoreDumpState {
  readonly platform: string;
  /** The soft core-file limit in bytes; `'unlimited'` when there is none. */
  readonly soft: number | 'unlimited' | undefined;
  readonly hard: number | 'unlimited' | undefined;
}

const limitOf = (value: bigint): number | 'unlimited' =>
  value === UNLIMITED || value === UNLIMITED_DARWIN ? 'unlimited' : Number(value);

/** Reads the state; every failure (no libc, an unsupported platform) is `undefined` for that fact. */
export function readCoreDumpState(host: CoreDumpHost = THIS_HOST): CoreDumpState {
  const { platform } = host;
  if (platform !== 'linux' && platform !== 'darwin') return { platform, soft: undefined, hard: undefined };
  try {
    const library = dlopen(host.libc, { getrlimit: { args: [FFIType.i32, FFIType.ptr], returns: FFIType.i32 } });
    try {
      const limits = new BigUint64Array(2);
      const read = library.symbols.getrlimit(host.resource, ptr(limits)) === 0;
      return {
        platform,
        soft: read ? limitOf(limits[0] ?? UNLIMITED) : undefined,
        hard: read ? limitOf(limits[1] ?? UNLIMITED) : undefined,
      };
    } finally {
      library.close();
    }
  } catch {
    return { platform, soft: undefined, hard: undefined };
  }
}

/** Whether the state is the closed one this module makes: core limit 0, soft and hard, on every platform. */
export function coreDumpsClosed(state: CoreDumpState): boolean {
  return state.soft === 0 && state.hard === 0;
}

/**
 * Closes core dumps for this process and answers what the kernel then says. Never throws: a host where it cannot be done
 * answers its state as it stands, and the caller says so (a refused boot would leave the operator without a daemon at all).
 */
function closeCoreDumps(host: CoreDumpHost): CoreDumpState {
  const { platform } = host;
  if (platform === 'linux' || platform === 'darwin') {
    try {
      const library = dlopen(host.libc, { setrlimit: { args: [FFIType.i32, FFIType.ptr], returns: FFIType.i32 } });
      try {
        library.symbols.setrlimit(host.resource, ptr(new BigUint64Array(2))); // soft 0, hard 0
      } finally {
        library.close();
      }
    } catch {
      // Reported by the read below: the state is what counts, not whether a call was made.
    }
  }
  return readCoreDumpState(host);
}

/**
 * What `fyd` does first after its own start-up guard: closes core dumps and, when the kernel does not confirm it, says so once on
 * `warn` (the daemon still starts: a refused boot would leave the operator with no daemon at all, and the doctor keeps saying it).
 */
export function closeCoreDumpsAtStart(warn: (line: string) => void, host: CoreDumpHost = THIS_HOST): void {
  if (!coreDumpsClosed(closeCoreDumps(host)))
    warn('core dumps could not be closed; a crash could write the secrets this process holds to a core file.');
}

/** Standalone workers do not lend /proc/<pid>/fd paths to children, so they can also close Linux piped dumps. */
function linuxWorkerDumpsOff(host: CoreDumpHost): boolean {
  try {
    const library = dlopen(host.libc, {
      prctl: { args: [FFIType.i32, FFIType.u64, FFIType.u64, FFIType.u64, FFIType.u64], returns: FFIType.i32 },
    });
    try {
      return library.symbols.prctl(4, 0n, 0n, 0n, 0n) === 0 && library.symbols.prctl(3, 0n, 0n, 0n, 0n) === 0;
    } finally {
      library.close();
    }
  } catch {
    return false;
  }
}

/** Refuse secret-bearing input unless both limits, and Linux dumpability, are confirmed closed. */
export function secretMemoryRefusal(
  host: CoreDumpHost = THIS_HOST,
  protectLinux: (host: CoreDumpHost) => boolean = linuxWorkerDumpsOff,
): string | undefined {
  // RLIMIT_CORE alone is ignored for a Linux core_pattern pipe (core(5)). The daemon's FD-pinning gap stays separate.
  const closed = host.platform !== 'linux' || protectLinux(host);
  return coreDumpsClosed(closeCoreDumps(host)) && closed
    ? undefined
    : 'This machine could not confirm crash dumps are off, so the sign-in was refused before it was read. Enable core-dump protection and retry.';
}
