/**
 * Test helper for `slot-files.test.ts`: the stand-in for a hostile container. Run as `bun slot-swapper.ts <a> <b>`, it swaps
 * the two directory entries `a` and `b` over and over with `renameat2(RENAME_EXCHANGE)` (atomic: there is never an instant
 * without both names), prints `ready` once it has swapped, and runs until its parent kills it. Linux only, like the reader.
 */
import { dlopen, FFIType } from 'bun:ffi';

const AT_FDCWD = -100;
const RENAME_EXCHANGE = 2;

const [first, second] = process.argv.slice(2);
if (first === undefined || second === undefined) throw new Error('usage: slot-swapper.ts <a> <b>');

const libc = dlopen('libc.so.6', {
  renameat2: {
    args: [FFIType.i32, FFIType.cstring, FFIType.i32, FFIType.cstring, FFIType.u32],
    returns: FFIType.i32,
  },
});
const a = Buffer.from(`${first}\0`);
const b = Buffer.from(`${second}\0`);

let announced = false;
for (;;) {
  const result = libc.symbols.renameat2(AT_FDCWD, a, AT_FDCWD, b, RENAME_EXCHANGE);
  if (result !== 0) throw new Error(`renameat2 failed: ${result}`);
  if (!announced) {
    announced = true;
    process.stdout.write('ready\n');
  }
}
