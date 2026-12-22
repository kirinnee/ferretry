import { describe, expect, it } from 'bun:test';
import {
  type DescriptorFlag,
  type Fcntl,
  switchFlag,
  variadicValue,
} from '../../../../daemon/lib/ssh-keys/descriptor-flags.ts';

const NON_BLOCKING: DescriptorFlag = { get: 3, set: 4, bit: 0x800 };
const OPEN_READ_WRITE = 2;

/** One descriptor's flags. `stores` is what the kernel keeps of a value it was given. */
function descriptor(start: number, stores: (given: number, held: number) => number = given => given) {
  let held = start;
  const fcntl: Fcntl = (_fd, command, value) => {
    if (command === NON_BLOCKING.get) return held;
    held = stores(value, held);
    return 0;
  };
  return { fcntl, held: () => held };
}

it('passes the value on the stack for Apple silicon: the eight registers are full before it', () => {
  expect(variadicValue(false, 0x800)).toEqual([0x800]);
  const stacked = variadicValue(true, 4);
  // fd and command take the first two of the eight argument registers.
  expect(stacked.slice(0, -1)).toHaveLength(8 - 2);
  expect(stacked.at(-1)).toBe(4n);
});

describe('switching one descriptor flag', () => {
  it('turns it on and off again and leaves the other flags alone', () => {
    const { fcntl, held } = descriptor(OPEN_READ_WRITE);
    expect(switchFlag(fcntl, 9, NON_BLOCKING, true)).toBe(true);
    expect(held()).toBe(OPEN_READ_WRITE | 0x800);
    expect(switchFlag(fcntl, 9, NON_BLOCKING, false)).toBe(true);
    expect(held()).toBe(OPEN_READ_WRITE);
  });

  it('says no when the call succeeds but the flag did not take (Apple silicon ignores a misplaced value)', () => {
    const ignored = (_given: number, held: number) => held;
    expect(switchFlag(descriptor(OPEN_READ_WRITE, ignored).fcntl, 9, NON_BLOCKING, true)).toBe(false);
    expect(switchFlag(descriptor(OPEN_READ_WRITE | 0x800, ignored).fcntl, 9, NON_BLOCKING, false)).toBe(false);
  });

  it('says no when a read or the write fails', () => {
    expect(switchFlag(() => -1, 9, NON_BLOCKING, true)).toBe(false);
    expect(switchFlag((_fd, command) => (command === NON_BLOCKING.set ? -1 : 0), 9, NON_BLOCKING, true)).toBe(false);
    let reads = 0;
    const secondReadFails: Fcntl = (_fd, command) => (command === NON_BLOCKING.get && ++reads === 2 ? -1 : 0);
    expect(switchFlag(secondReadFails, 9, NON_BLOCKING, true)).toBe(false);
  });
});
