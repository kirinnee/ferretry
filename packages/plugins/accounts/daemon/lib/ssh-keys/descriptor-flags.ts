/** Turning one descriptor flag on or off through fcntl. */
export type Fcntl = (fd: number, command: number, value: number) => number;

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
  return fcntl(fd, flag.set, on ? before | flag.bit : before & ~flag.bit) >= 0;
}
