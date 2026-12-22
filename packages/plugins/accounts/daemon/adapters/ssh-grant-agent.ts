/** Authenticates a connected local agent before opening the Vault. The verified descriptor is also the loading channel:
 * a later pathname replacement cannot redirect the private key. Linux SO_PEERCRED / Darwin LOCAL_PEERPID.
 */
import { dlopen, FFIType, ptr } from 'bun:ffi';
import { read, write } from 'node:fs';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import type { AgentRestriction } from '../lib/ssh-keys/agent-wire.ts';
import { constrainedIdentity } from '../lib/ssh-keys/agent-wire.ts';
import { type DescriptorFlag, type Fcntl, switchFlag } from '../lib/ssh-keys/descriptor-flags.ts';
import type { GrantFolder } from '../lib/ssh-keys/grant-agents.ts';

class AgentNotReady extends Error {
  readonly retry = true;
}
class AgentPeerMismatch extends Error {
  constructor() {
    super('The SSH agent peer is not the daemon’s spawned agent; the key was not opened.');
  }
}

const darwin = process.platform === 'darwin';
// Apple arm64 takes a variadic argument from the stack: six unused ones fill the registers, so the value lands there.
const stacked = darwin && process.arch === 'arm64';
const REGISTERS = [0n, 0n, 0n, 0n, 0n, 0n];
const libc = dlopen(darwin ? 'libSystem.B.dylib' : 'libc.so.6', {
  socket: { args: [FFIType.i32, FFIType.i32, FFIType.i32], returns: FFIType.i32 },
  connect: { args: [FFIType.i32, FFIType.ptr, FFIType.u32], returns: FFIType.i32 },
  getsockopt: { args: [FFIType.i32, FFIType.i32, FFIType.i32, FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
  setsockopt: { args: [FFIType.i32, FFIType.i32, FFIType.i32, FFIType.ptr, FFIType.u32], returns: FFIType.i32 },
  fcntl: {
    args: stacked
      ? [FFIType.i32, FFIType.i32, ...REGISTERS.map(() => FFIType.i64), FFIType.i64]
      : [FFIType.i32, FFIType.i32, FFIType.i32],
    returns: FFIType.i32,
  },
  close: { args: [FFIType.i32], returns: FFIType.i32 },
}).symbols;
const fcntl: Fcntl = (fd, command, value) =>
  Number(Reflect.apply(libc.fcntl, undefined, [fd, command, ...(stacked ? [...REGISTERS, BigInt(value)] : [value])]));
const CLOSE_ON_EXEC: DescriptorFlag = { get: 1, set: 2, bit: 1 };
const NON_BLOCKING: DescriptorFlag = { get: 3, set: 4, bit: darwin ? 4 : 0x800 };

function authenticated(path: string, expectedPid: number): number {
  if (!Number.isSafeInteger(expectedPid) || expectedPid <= 0 || Buffer.byteLength(path) > 100)
    throw new AgentPeerMismatch();
  const fd = libc.socket(1, 1, 0);
  if (fd < 0) throw new AgentNotReady('SSH agent socket unavailable');
  try {
    // Connect must never block behind a replaced socket's backlog.
    if (!switchFlag(fcntl, fd, CLOSE_ON_EXEC, true) || !switchFlag(fcntl, fd, NON_BLOCKING, true))
      throw new AgentPeerMismatch();
    const address = Buffer.alloc(darwin ? 106 : 110);
    // sockaddr_un starts with its length and family on macOS, and with a two-byte family on Linux. AF_UNIX is 1.
    address.set(darwin ? [address.length, 1] : [1, 0]);
    address.write(path, 2);
    if (libc.connect(fd, ptr(address), address.length) !== 0)
      throw new AgentNotReady('SSH agent socket is not listening');
    const credentials = new Int32Array(darwin ? 1 : 3);
    const length = new Uint32Array([credentials.byteLength]);
    if (
      libc.getsockopt(fd, darwin ? 0 : 1, darwin ? 2 : 17, ptr(credentials), ptr(length)) !== 0 ||
      length[0] !== credentials.byteLength ||
      credentials[0] !== expectedPid
    )
      throw new AgentPeerMismatch();
    if (!switchFlag(fcntl, fd, NON_BLOCKING, false)) throw new AgentPeerMismatch();
    const timeout = new BigInt64Array([5n, 0n]);
    // SO_RCVTIMEO, then SO_SNDTIMEO: both must hold, or a silent peer could keep the loader waiting.
    const bounded = (darwin ? [0x1006, 0x1005] : [20, 21]).every(
      option => libc.setsockopt(fd, darwin ? 0xffff : 1, option, ptr(timeout), timeout.byteLength) === 0,
    );
    if (!bounded) throw new AgentPeerMismatch();
    return fd;
  } catch (error) {
    libc.close(fd);
    throw error;
  }
}

export async function loadGrantKey(
  path: string,
  expectedPid: number,
  readKey: () => Promise<string | undefined>,
  restriction: AgentRestriction,
): Promise<void> {
  const fd = authenticated(path, expectedPid);
  try {
    const privateKey = await readKey();
    if (privateKey === undefined) throw new Error('The SSH key could not be opened');
    const frame = constrainedIdentity(privateKey, restriction);
    try {
      let sent = 0;
      while (sent < frame.length) {
        const count = await new Promise<number>((resolve, reject) =>
          write(fd, frame, sent, frame.length - sent, null, (error, written) =>
            error === null ? resolve(written) : reject(error),
          ),
        );
        if (count === 0) throw new Error('The SSH agent closed the loading channel');
        sent += count;
      }
      const reply = Buffer.alloc(5);
      let received = 0;
      while (received < reply.length) {
        const count = await new Promise<number>((resolve, reject) =>
          read(fd, reply, received, reply.length - received, null, (error, bytesRead) =>
            error === null ? resolve(bytesRead) : reject(error),
          ),
        );
        if (count === 0) throw new Error('The SSH agent closed the loading channel');
        received += count;
      }
      if (reply.readUInt32BE(0) !== 1 || reply[4] !== 6)
        throw new Error('The SSH agent did not accept the constrained key. OpenSSH 8.9 or newer is required.');
    } finally {
      frame.fill(0);
    }
  } finally {
    libc.close(fd);
  }
}

/** A fresh directory created by the daemon, owned by its UID, 0700; no path is accepted from a ferret. Same-UID GAP is explicit. */
export async function createGrantFolder(parent: string): Promise<GrantFolder> {
  await mkdir(parent, { recursive: true, mode: 0o700 });
  const path = await mkdtemp(`${parent}/sg-`);
  await chmod(path, 0o700);
  return {
    path,
    publish: async (name, text) => {
      if (name !== 'key.pub' && name !== 'known_hosts') throw new Error('Unexpected SSH grant file');
      await writeFile(`${path}/${name}`, text, { mode: 0o600, flag: 'wx' });
    },
    destroy: async () => await rm(path, { force: true, recursive: true }),
    disconnect: async () => await rm(`${path}/agent.sock`, { force: true }),
  };
}
