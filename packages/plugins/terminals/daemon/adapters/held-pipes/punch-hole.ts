import { dlopen, FFIType, suffix } from 'bun:ffi';

/** Gives the disk back for the first `to` bytes of an open file, keeping its length (a hole). One call, not one process. */
export interface PunchHole {
  /** True when the hole was made. A disk that cannot (or a refusal of any kind) answers false and nothing changed. */
  punch(fd: number, to: number): boolean;
}

/** `FALLOC_FL_KEEP_SIZE | FALLOC_FL_PUNCH_HOLE`: the file keeps its length, so every later place stays right. */
const KEEP_SIZE_PUNCH_HOLE = 3;

/**
 * `fallocate(2)` through bun:ffi, as the other adapters of this repository reach the C library: integers only, no struct layout. A
 * batch of erases is a batch of calls in this process, never a process each (a `fallocate` program per call would be a fork per
 * erase for every resting ferret). Linux only: macOS's `F_PUNCHHOLE` is a later piece.
 */
export function loadPunchHole(): PunchHole {
  const { symbols } = dlopen(`libc.${suffix}.6`, {
    fallocate: { args: [FFIType.i32, FFIType.i32, FFIType.i64, FFIType.i64], returns: FFIType.i32 },
  });
  return {
    punch: (fd, to) => to <= 0 || symbols.fallocate(fd, KEEP_SIZE_PUNCH_HOLE, 0n, BigInt(to)) === 0,
  };
}
