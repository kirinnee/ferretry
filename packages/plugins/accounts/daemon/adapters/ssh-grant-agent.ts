/** Authenticates a connected local agent before opening the Vault. The verified descriptor is also the loading channel:
 * a later pathname replacement cannot redirect the private key. Linux SO_PEERCRED / Darwin LOCAL_PEERPID.
 */
import { dlopen, FFIType, ptr } from 'bun:ffi';
import { Socket } from 'node:net';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import type { AgentRestriction } from '../lib/ssh-keys/agent-wire.ts';
import { constrainedIdentity } from '../lib/ssh-keys/agent-wire.ts';
import type { GrantFolder } from '../lib/ssh-keys/grant-agents.ts';

export class AgentNotReady extends Error {
  readonly retry = true;
}
export class AgentPeerMismatch extends Error {
  constructor() {
    super('The SSH agent peer is not the daemon’s spawned agent; the key was not opened.');
  }
}

const darwin = process.platform === 'darwin';
const libc = dlopen(darwin ? 'libSystem.B.dylib' : 'libc.so.6', {
  socket: { args: [FFIType.i32, FFIType.i32, FFIType.i32], returns: FFIType.i32 },
  connect: { args: [FFIType.i32, FFIType.ptr, FFIType.u32], returns: FFIType.i32 },
  getsockopt: { args: [FFIType.i32, FFIType.i32, FFIType.i32, FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
  fcntl: { args: [FFIType.i32, FFIType.i32, FFIType.i32], returns: FFIType.i32 },
  close: { args: [FFIType.i32], returns: FFIType.i32 },
}).symbols;

function authenticated(path: string, expectedPid: number): Socket {
  if (!Number.isSafeInteger(expectedPid) || expectedPid <= 0 || Buffer.byteLength(path) > 100)
    throw new AgentPeerMismatch();
  const fd = libc.socket(1, 1, 0);
  if (fd < 0) throw new AgentNotReady('SSH agent socket unavailable');
  try {
    if (libc.fcntl(fd, 2, 1) < 0) throw new AgentPeerMismatch(); // FD_CLOEXEC
    const address = Buffer.alloc(darwin ? 106 : 110);
    if (darwin) {
      address[0] = address.length;
      address[1] = 1;
    } else address.writeUInt16LE(1);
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
    return new Socket({ fd, readable: true, writable: true });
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
  const socket = authenticated(path, expectedPid);
  // Read errors are handled from the instant the descriptor is adopted, even while the Vault is opening.
  let failure: Error | undefined;
  socket.on('error', error => {
    failure = error;
  });
  try {
    const privateKey = await readKey();
    if (privateKey === undefined || failure !== undefined) throw new Error('The SSH key could not be opened');
    const frame = constrainedIdentity(privateKey, restriction);
    try {
      await new Promise<void>((resolve, reject) => {
        let bytes = Buffer.alloc(0);
        const failed = () =>
          reject(new Error('The SSH agent did not accept the constrained key. OpenSSH 8.9 or newer is required.'));
        socket.setTimeout(5_000, failed);
        socket.once('error', failed);
        socket.once('end', failed);
        socket.on('data', chunk => {
          bytes = Buffer.concat([bytes, typeof chunk === 'string' ? Buffer.from(chunk) : chunk]);
          if (bytes.length > 5) {
            failed();
            return;
          }
          if (bytes.length === 5) {
            if (bytes.readUInt32BE(0) === 1 && bytes[4] === 6) resolve();
            else failed();
          }
        });
        socket.write(frame, error => {
          frame.fill(0);
          if (error !== null && error !== undefined) failed();
        });
      });
    } finally {
      frame.fill(0);
    }
  } finally {
    socket.destroy();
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
  };
}
