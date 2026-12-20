import { dlopen, FFIType, ptr } from 'bun:ffi';
import { LIBC } from './pinned/directory-syscalls.ts';

/** Standalone secret holders refuse input until the kernel confirms core limits and Linux dumpability are closed. */
export function secretMemoryRefusal(
  host = { platform: process.platform as string, libc: LIBC, resource: 4 },
  load: typeof dlopen = dlopen,
): string | undefined {
  try {
    if (host.platform !== 'linux' && host.platform !== 'darwin') throw new Error('unsupported host');
    const library = load(host.libc, {
      setrlimit: { args: [FFIType.i32, FFIType.ptr], returns: FFIType.i32 },
      getrlimit: { args: [FFIType.i32, FFIType.ptr], returns: FFIType.i32 },
      ...(host.platform === 'linux'
        ? {
            prctl: {
              args: [FFIType.i32, FFIType.u64, FFIType.u64, FFIType.u64, FFIType.u64] as const,
              returns: FFIType.i32,
            },
          }
        : {}),
    });
    try {
      // Pin this ABI explicitly: Bun loses the argument tuple for a conditionally loaded symbol.
      const prctl = library.symbols.prctl as
        | ((option: number, a: bigint, b: bigint, c: bigint, d: bigint) => number)
        | undefined;
      const limits = new BigUint64Array(2);
      if (
        library.symbols.setrlimit(host.resource, ptr(limits)) !== 0 ||
        library.symbols.getrlimit(host.resource, ptr(limits)) !== 0 ||
        limits[0] !== 0n ||
        limits[1] !== 0n
      )
        throw new Error('core limits');
      if (host.platform === 'linux' && (prctl?.(4, 0n, 0n, 0n, 0n) !== 0 || prctl?.(3, 0n, 0n, 0n, 0n) !== 0))
        throw new Error('dumpability');
      return undefined;
    } finally {
      library.close();
    }
  } catch {
    return 'This machine could not confirm crash dumps are off, so the sign-in was refused before it was read. Enable core-dump protection and retry.';
  }
}
