/**
 * The helper program the helper-channel tests run as docker's child (the integration file and the realworld file share it): it
 * connects to HELPER_SOCKET, then by HELPER_MODE sends the line (send), one byte at a time (slow), nothing (silent), or sends it
 * through a raw descriptor and never reads the answer (deaf).
 */
export const helperClientSource = `const out: Uint8Array[] = [];
const mode = process.env.HELPER_MODE ?? 'send';
if (mode === 'deaf') {
  const { dlopen, FFIType, ptr } = await import('bun:ffi');
  const { writeSync } = await import('node:fs');
  const libc = dlopen('libc.so.6', {
    socket: { args: [FFIType.i32, FFIType.i32, FFIType.i32], returns: FFIType.i32 },
    connect: { args: [FFIType.i32, FFIType.ptr, FFIType.u32], returns: FFIType.i32 },
  }).symbols;
  const fd = libc.socket(1, 1, 0);
  const address = Buffer.alloc(110);
  address.set([1, 0]);
  address.write(process.env.HELPER_SOCKET!, 2);
  if (libc.connect(fd, ptr(address), 110) < 0) process.exit(3);
  writeSync(fd, (process.env.HELPER_LINE ?? '') + '\\n');
  // It never reads a byte of the answer, and leaves by itself.
  setTimeout(() => process.exit(0), 4000);
  await new Promise(() => undefined);
}
await Bun.connect({
  unix: process.env.HELPER_SOCKET!,
  socket: {
    open(s) {
      if (mode === 'send') s.write((process.env.HELPER_LINE ?? '') + '\\n');
      if (mode === 'slow') setInterval(() => s.write('g'), 50);
    },
    data(_s, d) { out.push(d); },
    close() { process.stdout.write(Buffer.concat(out)); process.exit(0); },
    error() { process.exit(2); },
  },
}).catch(() => process.exit(3));
`;
