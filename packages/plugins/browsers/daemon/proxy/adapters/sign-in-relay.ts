import { type AddressInfo, createServer, type Server, type Socket } from 'node:net';
import { BrowserControlError, listenerHeldRefusal } from '../../worker/control/index.ts';
import {
  badRequest,
  basicProxyAuthorization,
  CONNECT_ESTABLISHED,
  type Destination,
  forwardedHead,
  gatewayFailure,
  headEnd,
  MAX_HEAD_BYTES,
  type ProxyEndpoint,
  parseAuthority,
  parsePlainTarget,
  parseRequestHead,
  proxyUnreachable,
} from '../index.ts';
import { dial, openTunnel, type ProxyCredentials, Reader } from './tunnel.ts';
import { proxyFailureDecision } from '@ferretry/plugin-proxies/contract';

const CONNECT_TIMEOUT_MS = 15_000;

/** Where the relay listens. */
export interface SignInRelayListen {
  readonly generation?: number;
  readonly onDown?: 'stop' | 'direct';
  /** A loopback port to take; absent (or `0`) lets the kernel pick a free one, which nobody can race. */
  readonly port?: number;
  /** Who holds a port the bind found taken, for the refusal. Required: the refusal names the holder from real evidence. */
  readonly holder: (port: number) => Promise<number | undefined>;
}

/**
 * A loopback HTTP proxy that signs in to the real proxy for Chrome. Chrome's `--proxy-server` cannot carry a
 * username or password, and putting them on the command line would show them in every process list, so Chrome
 * is pointed here instead and this holds the credentials in memory for as long as the browser runs. It listens
 * on 127.0.0.1 only, and it reaches nothing but the one proxy it was started for.
 *
 * The daemon binds it itself, so a listener on its port is this relay or the bind failed — there is nothing to
 * prove afterwards, unlike the Chrome and x11vnc ports a child binds. A GIVEN port that is already taken therefore
 * refuses, naming the port and its holder, rather than falling back to another one: Chrome would be pointed at a
 * port somebody else answers on.
 */
export class ProxySignInRelay {
  private readonly sockets = new Set<Socket>();
  private closed = false;

  private constructor(
    private readonly server: Server,
    private readonly upstream: ProxyEndpoint,
    private credentials: ProxyCredentials | undefined,
    private readonly connectTimeoutMs: number,
    readonly generation?: number,
    private readonly onDown?: 'stop' | 'direct',
  ) {}

  static async start(
    upstream: ProxyEndpoint,
    credentials: ProxyCredentials | undefined,
    connectTimeoutMs = CONNECT_TIMEOUT_MS,
    listen: SignInRelayListen,
  ): Promise<ProxySignInRelay> {
    const port = listen.port ?? 0;
    const server = createServer();
    const relay = new ProxySignInRelay(
      server,
      upstream,
      credentials,
      connectTimeoutMs,
      listen.generation,
      listen.onDown,
    );
    server.on('connection', socket => {
      relay.track(socket);
      void relay.serve(socket);
    });
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, '127.0.0.1', () => {
          server.off('error', reject);
          resolve();
        });
      });
    } catch (error) {
      if (port === 0 || (error as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw error;
      const holder = await listen.holder(port);
      throw new BrowserControlError('launch_failed', listenerHeldRefusal(port, holder));
    }
    return relay;
  }

  get port(): number {
    return (this.server.address() as AddressInfo).port;
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.credentials = undefined;
    for (const socket of this.sockets) socket.destroy();
    await new Promise<void>(resolve => this.server.close(() => resolve()));
  }

  private track(socket: Socket): void {
    if (this.closed) {
      socket.destroy();
      return;
    }
    this.sockets.add(socket);
    socket.once('close', () => this.sockets.delete(socket));
    socket.on('error', () => socket.destroy());
  }

  private async serve(client: Socket): Promise<void> {
    const reader = new Reader(client);
    try {
      const { result: end, buffer } = await reader.until(buffer => {
        const found = headEnd(buffer);
        if (found >= 0) return found;
        return buffer.length > MAX_HEAD_BYTES ? -1 : undefined;
      });
      if (end < 0) return this.refuse(client, badRequest());
      const head = parseRequestHead(new TextDecoder().decode(buffer.subarray(0, end)));
      if (head === undefined) return this.refuse(client, badRequest());
      reader.consume(end);
      if (head.method === 'CONNECT') {
        const destination = parseAuthority(head.target);
        if (destination === undefined) return this.refuse(client, badRequest());
        await this.tunnel(client, reader, destination);
        return;
      }
      const plain = parsePlainTarget(head.target);
      if (plain === undefined) return this.refuse(client, badRequest());
      await this.forward(client, reader, head, plain);
    } catch {
      this.refuse(client, gatewayFailure(proxyUnreachable(this.upstream)));
    }
  }

  private refuse(client: Socket, response: string): void {
    client.end(response);
  }

  private async tunnel(client: Socket, reader: Reader, destination: Destination): Promise<void> {
    const opened = await this.open(destination);
    if (typeof opened === 'string') return this.refuse(client, gatewayFailure(opened));
    client.write(CONNECT_ESTABLISHED);
    this.splice(client, reader, opened);
  }

  private async forward(
    client: Socket,
    reader: Reader,
    head: NonNullable<ReturnType<typeof parseRequestHead>>,
    plain: NonNullable<ReturnType<typeof parsePlainTarget>>,
  ): Promise<void> {
    if (this.upstream.scheme === 'socks5' || this.onDown !== undefined) {
      const opened = await this.open(plain.destination);
      if (typeof opened === 'string') return this.refuse(client, gatewayFailure(opened));
      opened.socket.write(forwardedHead(head, plain.path));
      this.splice(client, reader, opened);
      return;
    }
    const socket = await dial(this.upstream, this.connectTimeoutMs, socket => this.track(socket));
    const credentials = this.credentials;
    if (this.closed || credentials === undefined) {
      socket.destroy();
      return;
    }
    const auth = basicProxyAuthorization(credentials.username, credentials.password);
    socket.write(forwardedHead(head, head.target, auth));
    this.splice(client, reader, { socket, leftover: new Uint8Array(0) });
  }

  private splice(client: Socket, reader: Reader, upstream: { socket: Socket; leftover: Uint8Array }): void {
    const early = reader.release();
    if (early.length > 0) upstream.socket.write(early);
    if (upstream.leftover.length > 0) client.write(upstream.leftover);
    upstream.socket.on('error', () => client.destroy());
    client.on('error', () => upstream.socket.destroy());
    client.pipe(upstream.socket);
    upstream.socket.pipe(client);
  }

  /** A tunnel to `destination` through the upstream proxy, or the sentence saying why it could not be made. */
  private async open(destination: Destination): Promise<{ socket: Socket; leftover: Uint8Array } | string> {
    if (this.closed) return 'The machine proxy policy ended. Reconnect the worker and retry.';
    const tunnel = await openTunnel({
      upstream: this.upstream,
      credentials: this.credentials,
      destination,
      connectTimeoutMs: this.connectTimeoutMs,
      track: socket => this.track(socket),
    });
    if (tunnel.ok && this.closed) {
      tunnel.socket.destroy();
      return 'The machine proxy policy ended. Reconnect the worker and retry.';
    }
    if (tunnel.ok) return { socket: tunnel.socket, leftover: tunnel.leftover };
    if (this.closed) return 'The machine proxy policy ended. Reconnect the worker and retry.';
    if (this.onDown === undefined) return tunnel.sentence;
    const decision = proxyFailureDecision(this.onDown, { why: tunnel.sentence, refusedTarget: tunnel.refusedTarget });
    if (decision.kind === 'refuse') return decision.why;
    try {
      const socket = await dial(
        { scheme: 'http', host: destination.host, port: destination.port },
        this.connectTimeoutMs,
        socket => this.track(socket),
      );
      if (this.closed) {
        socket.destroy();
        return 'The machine proxy policy ended. Reconnect the worker and retry.';
      }
      return { socket, leftover: new Uint8Array(0) };
    } catch {
      return `${destination.host}:${destination.port} could not be reached`;
    }
  }
}
