/**
 * A RENDEZVOUS ON LOOPBACK, for a test that needs the browser's session to cross a relay.
 *
 * What is real: the Durable Object class that ships (`RendezvousDurableObject`), every frame it carries, the daemon's own
 * relay carrier and the browser's. What is a stand-in: the Workers runtime under it (the same fakes the Connections suite
 * uses), the edge's `fy-ping` auto-response, and the clock. It also serves the directory advertisement
 * (`GET /v1/default-relay`) the app reads, so one origin is both. Loopback only, a port in 7480–7499.
 */
import type { Server, ServerWebSocket } from 'bun';
import {
  type RelayEnvironment,
  RendezvousDurableObject,
  type RelaySocket,
} from '../../../packages/plugins/connections/worker/src/adapters/worker.ts';
import {
  FakeObjectState,
  FakeSocket,
  testRuntime,
} from '../../../packages/plugins/connections/tests/support/worker/workers-fakes.ts';

const environment: RelayEnvironment = {
  RENDEZVOUS: { idFromName: name => name, get: () => ({ fetch: async () => new Response(null) }) },
};

/** A server-side socket that writes what the rendezvous sends to the real WebSocket behind it. */
class WireSocket extends FakeSocket {
  wire: ServerWebSocket<Conn> | undefined;
  /** What the rendezvous said while the real socket was not yet attached (its first words, to a socket it is still accepting). */
  readonly #early: (ArrayBuffer | string)[] = [];
  attach(wire: ServerWebSocket<Conn>): void {
    this.wire = wire;
    for (const data of this.#early.splice(0)) this.send(data);
  }
  override send(data: ArrayBuffer | string): void {
    this.sent.length = 0;
    if (this.wire === undefined) {
      this.#early.push(data);
      return;
    }
    trace('out', typeof data === 'string' ? data : data.byteLength, this.wire.data.url.split('/').slice(-1)[0]);
    this.wire.send(typeof data === 'string' ? data : new Uint8Array(data));
  }
  override close(code?: number, reason?: string): void {
    super.close(code, reason);
    trace('close by rendezvous', code, reason);
    const wire = this.wire;
    this.wire = undefined;
    // 1005/1006 may not be sent in a close frame.
    if (wire !== undefined)
      wire.close(code !== undefined && code >= 1000 && code !== 1005 && code !== 1006 ? code : 1000, reason);
  }
}

interface Conn {
  readonly url: string;
  fake?: WireSocket;
  object?: Rendezvous;
}

interface Rendezvous {
  readonly state: FakeObjectState;
  readonly object: RendezvousDurableObject;
}

export interface RelayCount {
  readonly daemon: { readonly messages: number; readonly bytes: number };
  readonly client: { readonly messages: number; readonly bytes: number };
  readonly pings: number;
}

export interface LocalRelay {
  /** `http://127.0.0.1:<port>`: the directory origin the app is built with. */
  readonly origin: string;
  /** `ws://127.0.0.1:<port>`: what the daemon dials. */
  readonly url: string;
  /** Sessions currently open on the rendezvous, by role. */
  open(): { readonly daemon: number; readonly client: number };
  /** What came INTO the relay so far, by who sent it: messages (what an operator is billed for) and bytes, and the pings apart. */
  came(): RelayCount;
  /** From now on the directory names this address instead of the relay's own: a shaped link in front of it. */
  advertise(url: string): void;
  /** Ends every client socket from the relay's side (a relay that dropped the phone). */
  stop(): void;
}

const DEBUG = process.env.FY_LOCAL_RELAY_DEBUG === '1';
const trace = (...parts: unknown[]): void => {
  if (DEBUG) console.log('[relay]', ...parts);
};

export const startLocalRelay = (): LocalRelay => {
  const rendezvous = new Map<string, Rendezvous>();
  const roles = new Map<ServerWebSocket<Conn>, 'daemon' | 'client'>();
  const came = { daemon: { messages: 0, bytes: 0 }, client: { messages: 0, bytes: 0 }, pings: 0 };
  let queue: Promise<void> = Promise.resolve();
  const later = (work: () => Promise<void>): void => {
    queue = queue.then(work).catch(() => undefined);
  };
  const runtime = () => {
    const base = testRuntime({ now: () => Date.now() });
    return Object.assign(base, {
      createSocketPair: () => {
        const pair = { client: new WireSocket(), server: new WireSocket() };
        base.pairs.push(pair);
        return pair;
      },
    });
  };
  const rendezvousOf = (id: string): Rendezvous => {
    let held = rendezvous.get(id);
    if (held === undefined) {
      const state = new FakeObjectState();
      held = { state, object: new RendezvousDurableObject(state, environment, runtime()) };
      rendezvous.set(id, held);
    }
    return held;
  };
  let server: Server<Conn> | undefined;
  let advertised: string | undefined;
  for (let port = 7480; port <= 7499 && server === undefined; port += 1) {
    try {
      server = Bun.serve<Conn>({
        hostname: '127.0.0.1',
        port,
        fetch: (request, self) => {
          const url = new URL(request.url);
          if (url.pathname === '/v1/default-relay')
            return Response.json(
              { version: 1, relayUrl: advertised ?? `ws://127.0.0.1:${port}` },
              { headers: { 'cache-control': 'no-store', 'access-control-allow-origin': '*' } },
            );
          if (!url.pathname.startsWith('/v1/rendezvous/')) return new Response('not found', { status: 404 });
          return self.upgrade(request, { data: { url: request.url } })
            ? undefined
            : new Response('upgrade required', { status: 426 });
        },
        websocket: {
          open: wire => {
            later(async () => {
              const url = new URL(wire.data.url);
              const id = url.pathname.split('/')[3] ?? '';
              const held = rendezvousOf(id);
              await held.object.fetch(new Request(wire.data.url, { headers: { Upgrade: 'websocket' } }));
              const fake = held.state.sockets.at(-1) as WireSocket;
              fake.attach(wire);
              wire.data.fake = fake;
              wire.data.object = held;
              roles.set(wire, url.pathname.endsWith('/daemon') ? 'daemon' : 'client');
              held.state.lastSeen.set(fake as RelaySocket, new Date());
            });
          },
          message: (wire, message) => {
            if (message === 'fy-ping') {
              came.pings += 1;
              const fake = wire.data.fake;
              if (fake !== undefined && wire.data.object !== undefined)
                wire.data.object.state.lastSeen.set(fake as RelaySocket, new Date());
              wire.send('fy-pong');
              return;
            }
            const sender = came[new URL(wire.data.url).pathname.endsWith('/daemon') ? 'daemon' : 'client'];
            sender.messages += 1;
            sender.bytes += typeof message === 'string' ? message.length : message.byteLength;
            trace(
              'in',
              typeof message === 'string' ? message : message.byteLength,
              wire.data.url.split('/').slice(-1)[0],
            );
            const bytes =
              typeof message === 'string' ? message : (new Uint8Array(message).buffer.slice(0) as ArrayBuffer);
            later(async () => {
              const { fake, object } = wire.data;
              if (fake === undefined || object === undefined) return;
              object.state.lastSeen.set(fake as RelaySocket, new Date());
              await object.object.webSocketMessage(fake as RelaySocket, bytes);
            });
          },
          close: (wire, code, reason) => {
            trace('socket closed', wire.data.url.split('/').slice(-1)[0], code, reason);
            roles.delete(wire);
            later(async () => {
              const { fake, object } = wire.data;
              if (fake === undefined || object === undefined) return;
              fake.wire = undefined;
              await object.object.webSocketClose(fake as RelaySocket);
            });
          },
        },
      });
    } catch {
      server = undefined;
    }
  }
  if (server === undefined) throw new Error('no free port in 7480-7499 for the local relay');
  const bound = server;
  return {
    origin: `http://127.0.0.1:${bound.port}`,
    url: `ws://127.0.0.1:${bound.port}`,
    open: () => ({
      daemon: [...roles.values()].filter(role => role === 'daemon').length,
      client: [...roles.values()].filter(role => role === 'client').length,
    }),
    came: () => structuredClone(came),
    advertise: url => {
      advertised = url;
    },
    stop: () => void bound.stop(true),
  };
};
