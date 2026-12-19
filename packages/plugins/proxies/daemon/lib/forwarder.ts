import { createHash, timingSafeEqual } from 'node:crypto';
import { type AddressInfo, createServer, type Server, type Socket } from 'node:net';
import type { MachineSwitch, ProxyResolution } from '../../contract/index.ts';
import { FORWARDER_USER } from '../../contract/index.ts';
import { type Destination, readUntil, splice } from './stream.ts';
import { dial, headEnd, openThrough, type Upstream } from './upstream.ts';

const MAX_HEAD = 16 * 1024;
const HEAD_MS = 10_000;
const CONNECT_MS = 15_000;

/** What the forwarder asks the rest of the daemon, at every connection (so an edit the owner confirmed is in the next one). */
export interface ForwarderSources {
  machine(): MachineSwitch;
  resolve(name: string): Promise<ProxyResolution | undefined>;
}

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const digest = (value: string): Buffer => createHash('sha256').update(value).digest();
const reply = (code: number, text: string, extra = ''): string =>
  `HTTP/1.1 ${code} ${text}\r\n${extra}Content-Length: 0\r\nConnection: close\r\n\r\n`;
const refusal = (why: string): string =>
  `HTTP/1.1 502 Bad Gateway\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: ${Buffer.byteLength(why) + 1}\r\nConnection: close\r\n\r\n${why}\n`;

/** Hop-by-hop and the forwarder's own sign-in: none of it is passed on, and the caller's token never leaves the machine. */
const DROPPED = new Set(['connection', 'proxy-connection', 'proxy-authorization', 'keep-alive']);

interface Head {
  readonly method: string;
  readonly target: string;
  readonly version: string;
  readonly headers: readonly (readonly [string, string])[];
}

function parseHead(text: string): Head | undefined {
  const [line = '', ...rest] = text.split('\r\n');
  const match = /^([A-Z]+) (\S+) (HTTP\/1\.[01])$/u.exec(line);
  if (match === null) return undefined;
  const headers: (readonly [string, string])[] = [];
  for (const header of rest.filter(one => one !== '')) {
    const colon = header.indexOf(':');
    if (colon <= 0) return undefined;
    headers.push([header.slice(0, colon).trim(), header.slice(colon + 1).trim()]);
  }
  return { method: match[1] as string, target: match[2] as string, version: match[3] as string, headers };
}

function authorityOf(value: string): Destination | undefined {
  const match = /^(?:\[([0-9A-Fa-f:.]+)\]|([^\s:/[\]]+)):(\d{1,5})$/u.exec(value);
  const host = match?.[1] ?? match?.[2];
  const port = Number(match?.[3]);
  return host === undefined || port < 1 || port > 65_535 ? undefined : { host, port };
}

/**
 * The machine forwarder (docs/proxies.md): a loopback HTTP proxy the machine switch points a ferret's tools at. It holds the
 * proxies' credentials, signs in for the caller and splices bytes with no buffering (SSE and long polls arrive as written).
 *
 * Who may use it: it binds `127.0.0.1` only, drops any peer that is not loopback, and answers only a caller that presents
 * the machine's forwarder token (the panes the daemon started were given it; nothing else on the box has it), so it is no
 * open proxy for another user or for the LAN. It routes ONLY what reaches it: the daemon's own sockets (the relay, the
 * tunnel, WebRTC) never come here, so nothing here can reroute them.
 *
 * When the proxy is down (unreachable, refused our sign-in, a secret missing) `onDown: stop` answers 502 and reaches
 * nothing; `direct` dials the target itself. A proxy that is up and refuses ONE target (a 403 for a host) is not down:
 * that request is answered 502 under either setting, never sent around the proxy's own block. `via: off` is direct by definition: a pane that kept the variables still works.
 */
export class MachineForwarder {
  private readonly sockets = new Set<Socket>();

  private constructor(
    private readonly server: Server,
    private readonly sources: ForwarderSources,
    private readonly token: Buffer,
  ) {}

  /** Binds `port` when it is free, else any free loopback port: the caller reads where it landed from {@link port}. */
  static async start(sources: ForwarderSources, token: string, port?: number): Promise<MachineForwarder> {
    const server = createServer();
    const forwarder = new MachineForwarder(server, sources, digest(`${FORWARDER_USER}:${token}`));
    server.on('connection', socket => void forwarder.serve(socket));
    const listen = (wanted: number): Promise<void> =>
      new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(wanted, '127.0.0.1', () => {
          server.off('error', reject);
          resolve();
        });
      });
    await listen(port ?? 0).catch(async (error: NodeJS.ErrnoException) => {
      if (port === undefined || error.code !== 'EADDRINUSE') throw error;
      await listen(0);
    });
    return forwarder;
  }

  get port(): number {
    return (this.server.address() as AddressInfo).port;
  }

  async close(): Promise<void> {
    for (const socket of this.sockets) socket.destroy();
    await new Promise<void>(resolve => this.server.close(() => resolve()));
  }

  private async serve(client: Socket): Promise<void> {
    this.sockets.add(client);
    client.once('close', () => this.sockets.delete(client));
    client.on('error', () => client.destroy());
    if (client.remoteAddress === undefined || !LOOPBACK.has(client.remoteAddress)) return void client.destroy();
    try {
      const { head: raw, rest } = await readUntil(
        client,
        buffer => headEnd(buffer) ?? (buffer.length > MAX_HEAD ? buffer.length : undefined),
        HEAD_MS,
      );
      const head = raw.length > MAX_HEAD ? undefined : parseHead(raw.toString('latin1'));
      if (head === undefined) return void client.end(reply(400, 'Bad Request'));
      if (!this.signedIn(head))
        return void client.end(
          reply(407, 'Proxy Authentication Required', 'Proxy-Authenticate: Basic realm="ferretry"\r\n'),
        );
      if (head.method === 'CONNECT') {
        const to = authorityOf(head.target);
        return to === undefined ? void client.end(reply(400, 'Bad Request')) : await this.tunnel(client, to, rest);
      }
      await this.plain(client, head, rest);
    } catch {
      client.destroy();
    }
  }

  private signedIn(head: Head): boolean {
    const given = head.headers.find(([name]) => name.toLowerCase() === 'proxy-authorization')?.[1] ?? '';
    const decoded = /^Basic (\S+)$/iu.exec(given)?.[1];
    return (
      decoded !== undefined && timingSafeEqual(digest(Buffer.from(decoded, 'base64').toString('utf8')), this.token)
    );
  }

  /** The way out for one connection now: the proxy, or direct, or `why` it is refused. */
  private async route(): Promise<{ readonly via: Upstream | undefined } | { readonly why: string }> {
    const machine = this.sources.machine();
    if (machine.via === 'off' || !machine.scope.includes('ferrets')) return { via: undefined };
    const found = await this.sources.resolve(machine.via);
    if (found?.ok === true) {
      const url = new URL(found.proxy.url);
      const credentials = found.proxy.credentials;
      return {
        via: {
          scheme: found.proxy.scheme,
          host: url.hostname.replace(/^\[(.*)\]$/u, '$1'),
          port: Number(url.port) || (found.proxy.scheme === 'socks5' ? 1080 : 80),
          ...(credentials === undefined
            ? {}
            : { credentials: { username: credentials.username.reveal(), password: credentials.password.reveal() } }),
        },
      };
    }
    return machine.onDown === 'direct' ? { via: undefined } : { why: this.down(machine, found) };
  }

  private down(machine: MachineSwitch, found: ProxyResolution | undefined): string {
    const why =
      found?.ok === false
        ? `its secret ${found.unusable.secret} is not usable (${found.unusable.why})`
        : `it is not in the pool`;
    return `the machine proxy "${machine.via}" cannot be used (${why}) and onDown is stop, so nothing leaves this machine`;
  }

  /** A connection to `to`: through the proxy; when the proxy is DOWN, direct only when the owner said `direct`. */
  private async open(to: Destination): Promise<{ socket: Socket; rest: Buffer } | string> {
    const routed = await this.route();
    if ('why' in routed) return routed.why;
    if (routed.via !== undefined) {
      const tunnel = await openThrough(routed.via, to, CONNECT_MS);
      if (tunnel.ok) return { socket: tunnel.socket, rest: tunnel.rest };
      // The proxy was reached and answered for THIS target (a 403, a refused host): that is the proxy's own block, not the
      // proxy being down, so it is never a reason to go direct, whatever onDown says.
      if (tunnel.refusedTarget) return `${tunnel.why}, so this request is not sent around it`;
      if (this.sources.machine().onDown === 'stop')
        return `${tunnel.why}, and onDown is stop, so nothing leaves this machine`;
    }
    try {
      return { socket: await dial(to.host, to.port, CONNECT_MS), rest: Buffer.alloc(0) };
    } catch {
      return `${to.host}:${to.port} could not be reached`;
    }
  }

  private async tunnel(client: Socket, to: Destination, early: Buffer): Promise<void> {
    const opened = await this.open(to);
    if (typeof opened === 'string') return void client.end(refusal(opened));
    this.sockets.add(opened.socket);
    client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    splice(client, opened.socket, { toA: opened.rest, toB: early });
  }

  /** A plain `http://` request in absolute form: sent on in origin form through the tunnel (one request per connection). */
  private async plain(client: Socket, head: Head, early: Buffer): Promise<void> {
    let url: URL;
    try {
      url = new URL(head.target);
    } catch {
      return void client.end(reply(400, 'Bad Request'));
    }
    if (url.protocol !== 'http:') return void client.end(reply(400, 'Bad Request'));
    const to = { host: url.hostname.replace(/^\[(.*)\]$/u, '$1'), port: Number(url.port) || 80 };
    const opened = await this.open(to);
    if (typeof opened === 'string') return void client.end(refusal(opened));
    this.sockets.add(opened.socket);
    const lines = head.headers.filter(([name]) => !DROPPED.has(name.toLowerCase())).map(([n, v]) => `${n}: ${v}`);
    opened.socket.write(
      `${head.method} ${url.pathname}${url.search} ${head.version}\r\n${lines.join('\r\n')}\r\nConnection: close\r\n\r\n`,
    );
    splice(client, opened.socket, { toA: opened.rest, toB: early });
  }
}
