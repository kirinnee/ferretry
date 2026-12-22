import { beforeEach, afterEach, mock } from 'bun:test';
import { EventEmitter } from 'node:events';
import * as realNet from 'node:net';
import { Duplex } from 'node:stream';

/**
 * A network in memory for the forwarder's unit tests: `node:net`'s `createServer` and `connect` are answered by sockets that
 * are two ends of one pipe, so a "listening" port is a row in a table and a connection is a handful of event-loop turns.
 * Nothing opens a real socket; what only a real socket can prove (loopback-only binding, an unbuffered splice) lives in
 * `tests/integration/forwarder.test.ts`.
 *
 * `installMemoryNet()` turns it on for one test at a time (the unit tier shares one process, so everything outside those tests
 * still gets the real module).
 */

/** One end of an in-memory connection. */
export class MemorySocket extends Duplex {
  peer: MemorySocket | undefined;
  remoteAddress: string | undefined = '127.0.0.1';
  timeoutMs: number | undefined;
  onTimeout: (() => void) | undefined;

  constructor() {
    super({ allowHalfOpen: false });
  }

  override _read(): void {}

  override _write(chunk: Buffer, _encoding: BufferEncoding, done: (error?: Error | null) => void): void {
    this.peer?.push(Buffer.from(chunk));
    done();
  }

  override _final(done: (error?: Error | null) => void): void {
    this.peer?.push(null);
    done();
  }

  override _destroy(error: Error | null, done: (error?: Error | null) => void): void {
    const peer = this.peer;
    this.peer = undefined;
    done(error);
    if (peer !== undefined && !peer.destroyed) peer.destroy();
  }

  setTimeout(ms: number, callback?: () => void): this {
    this.timeoutMs = ms;
    this.onTimeout = ms > 0 ? callback : undefined;
    return this;
  }

  setNoDelay(): this {
    return this;
  }
}

const refused = (port: number): Error =>
  Object.assign(new Error(`connect ECONNREFUSED 127.0.0.1:${port}`), { code: 'ECONNREFUSED' });

const servers = new Map<number, MemoryServer>();
let nextPort = 41_000;
/** A port number nothing has used in this process (monotonic, so a "dead" port stays dead). */
export const freshPort = (): number => {
  nextPort += 1;
  return nextPort;
};

/** `net.Server` with no socket under it. */
export class MemoryServer extends EventEmitter {
  private port: number | undefined;

  constructor(listener?: (socket: MemorySocket) => void) {
    super();
    if (listener !== undefined) this.on('connection', listener);
  }

  listen(wanted: number, host?: unknown, done?: () => void): this {
    if (!Number.isInteger(wanted) || wanted < 0 || wanted > 65_535)
      throw Object.assign(new RangeError(`options.port should be >= 0 and < 65536. Received ${String(wanted)}.`), {
        code: 'ERR_SOCKET_BAD_PORT',
      });
    const callback = typeof host === 'function' ? (host as () => void) : done;
    setImmediate(() => {
      if (servers.has(wanted)) {
        this.emit(
          'error',
          Object.assign(new Error(`listen EADDRINUSE: address already in use 127.0.0.1:${wanted}`), {
            code: 'EADDRINUSE',
          }),
        );
        return;
      }
      this.port = wanted === 0 ? freshPort() : wanted;
      servers.set(this.port, this);
      callback?.();
    });
    return this;
  }

  address(): { port: number; address: string; family: string } | null {
    return this.port === undefined ? null : { port: this.port, address: '127.0.0.1', family: 'IPv4' };
  }

  close(done?: (error?: Error) => void): this {
    if (this.port !== undefined && servers.get(this.port) === this) servers.delete(this.port);
    this.port = undefined;
    setImmediate(() => done?.());
    return this;
  }
}

/** `net.connect` to a port of the table: connects, or is refused. */
export function connectMemory(options: { port: number }, onConnect?: () => void): MemorySocket {
  const client = new MemorySocket();
  if (onConnect !== undefined) client.once('connect', onConnect);
  setImmediate(() => {
    const server = servers.get(options.port);
    if (server === undefined) {
      client.destroy(refused(options.port));
      return;
    }
    const inside = new MemorySocket();
    client.peer = inside;
    inside.peer = client;
    server.emit('connection', inside);
    client.emit('connect');
  });
  return client;
}

let active = false;
mock.module('node:net', () => {
  const wrapped = {
    ...realNet,
    createServer: (...args: unknown[]): unknown =>
      active
        ? new MemoryServer(typeof args[0] === 'function' ? (args[0] as (socket: MemorySocket) => void) : undefined)
        : (realNet.createServer as (...a: unknown[]) => unknown)(...args),
    connect: (...args: unknown[]): unknown =>
      active
        ? connectMemory(args[0] as { port: number }, args[1] as (() => void) | undefined)
        : (realNet.connect as (...a: unknown[]) => unknown)(...args),
  };
  return { ...wrapped, default: wrapped };
});

/** Turns the in-memory network on for every test of the file that calls it. */
export function installMemoryNet(): void {
  beforeEach(() => {
    active = true;
  });
  afterEach(() => {
    active = false;
  });
}
