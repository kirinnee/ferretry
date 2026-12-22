/**
 * Turning one descriptor flag on or off through fcntl, and reading it back: a return code of 0 does not say the flag took.
 *
 * `fcntl` is variadic. Apple's arm64 ABI reads a variadic argument from the STACK, so a plain three-argument binding hands the
 * kernel an arbitrary value there and still gets 0 back. The read-back is what makes that a refusal instead of a socket that blocks.
 */
export type Fcntl = (fd: number, command: number, value: number) => number;

/**
 * The arguments after `fd` and `command`. With `stacked` (Apple arm64), six unused ones fill the registers, so the value is
 * passed on the stack, where the variadic callee reads it.
 */
export function variadicValue(stacked: boolean, value: number): readonly (number | bigint)[] {
  return stacked ? [0n, 0n, 0n, 0n, 0n, 0n, BigInt(value)] : [value];
}

export interface DescriptorFlag {
  /** F_GETFD or F_GETFL. */
  readonly get: number;
  /** F_SETFD or F_SETFL. */
  readonly set: number;
  readonly bit: number;
}

export function switchFlag(fcntl: Fcntl, fd: number, flag: DescriptorFlag, on: boolean): boolean {
  const before = fcntl(fd, flag.get, 0);
  if (before < 0) return false;
  if (fcntl(fd, flag.set, on ? before | flag.bit : before & ~flag.bit) < 0) return false;
  const after = fcntl(fd, flag.get, 0);
  return after >= 0 && ((after & flag.bit) !== 0) === on;
}
