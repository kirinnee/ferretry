import { createServer, type Server, type Socket } from 'node:net';

/** Loopback servers a test stands up (port `:0`), all closed by {@link Loopback.closeAll}. Nothing leaves the machine. */
export class Loopback {
  private readonly servers: Server[] = [];
  private readonly sockets = new Set<Socket>();

  /** Serves `onConnection` on a free loopback port; resolves to the port. */
  async serve(onConnection: (socket: Socket) => void): Promise<number> {
    const server = createServer(socket => {
      this.sockets.add(socket);
      socket.on('error', () => undefined);
      socket.once('close', () => this.sockets.delete(socket));
      onConnection(socket);
    });
    this.servers.push(server);
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    return (server.address() as { port: number }).port;
  }

  /**
   * A peer that answers the n-th thing it receives with `replies[n]` (a `null` reply stays silent, `'end'` closes), and
   * keeps everything it received in `received`: a scripted proxy for a client that speaks one step at a time.
   */
  async scripted(replies: readonly (Buffer | string | null | 'end')[]): Promise<{ port: number; received: Buffer[] }> {
    const received: Buffer[] = [];
    const port = await this.serve(socket => {
      socket.on('data', chunk => {
        const reply = replies[received.length];
        received.push(Buffer.from(chunk));
        if (reply === 'end') socket.end();
        else if (reply !== undefined && reply !== null) socket.write(reply);
      });
    });
    return { port, received };
  }

  /** A port nothing listens on (it was just free). */
  async deadPort(): Promise<number> {
    const server = createServer();
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;
    await new Promise<void>(resolve => server.close(() => resolve()));
    return port;
  }

  async closeAll(): Promise<void> {
    for (const socket of this.sockets) socket.destroy();
    await Promise.all(
      this.servers.splice(0).map(server => new Promise<void>(resolve => server.close(() => resolve()))),
    );
  }
}

/** A client on loopback that keeps everything it is sent and waits for what it expects, event by event, with a deadline that says what never came. */
export class Client {
  text = '';
  closed = false;
  private readonly wake = new Set<() => void>();

  private constructor(readonly socket: Socket) {
    socket.on('data', chunk => {
      this.text += Buffer.from(chunk).toString('latin1');
      this.ring();
    });
    socket.on('error', () => undefined);
    socket.on('close', () => {
      this.closed = true;
      this.ring();
    });
  }

  static async open(port: number): Promise<Client> {
    const { connect } = await import('node:net');
    const socket = connect({ host: '127.0.0.1', port });
    socket.setNoDelay(true);
    await new Promise<void>((resolve, reject) => socket.once('connect', resolve).once('error', reject));
    return new Client(socket);
  }

  write(text: string | Buffer): void {
    this.socket.write(text);
  }

  /** Waits until `done(text)` holds (or the connection closed), then returns everything received so far. */
  async until(done: (text: string) => boolean, what: string, deadlineMs = 10_000): Promise<string> {
    if (done(this.text) || this.closed) return this.text;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`never arrived: ${what}`)), deadlineMs);
      const check = (): void => {
        if (!done(this.text) && !this.closed) return;
        clearTimeout(timer);
        this.wake.delete(check);
        resolve();
      };
      this.wake.add(check);
    });
    return this.text;
  }

  /** Everything the other side sends until it closes. */
  async all(what = 'the connection to close'): Promise<string> {
    return await this.until(() => false, what);
  }

  private ring(): void {
    for (const check of [...this.wake]) check();
  }
}
