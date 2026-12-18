import { connect, type Socket } from 'node:net';
import { type Destination, readUntil } from './stream.ts';

/** The proxy to go through, its sign-in revealed. Lives only inside the daemon, for one dial. */
export interface Upstream {
  readonly scheme: 'http' | 'socks5';
  readonly host: string;
  readonly port: number;
  readonly credentials?: { readonly username: string; readonly password: string };
}

/** A tunnel to the target, or the sentence saying why there is none (never a credential). */
type Dialled =
  | { readonly ok: true; readonly socket: Socket; readonly rest: Buffer }
  | { readonly ok: false; readonly why: string };

const HEAD_END = Buffer.from('\r\n\r\n');
export const headEnd = (buffer: Buffer): number | undefined => {
  const at = buffer.indexOf(HEAD_END);
  return at < 0 ? undefined : at + HEAD_END.length;
};

/** `scheme://host:port` of a proxy; the address only, as the owner wrote it. */
const upstreamUrl = (upstream: Upstream): string => `${upstream.scheme}://${upstream.host}:${upstream.port}`;

export function dial(host: string, port: number, timeoutMs: number): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = connect({ host, port });
    socket.setTimeout(timeoutMs, () => socket.destroy(new Error('timed out')));
    socket.once('error', reject);
    socket.once('connect', () => {
      // A later error (the tunnel is read by one reader after another) ends the socket; it never reaches the daemon unhandled.
      socket
        .off('error', reject)
        .on('error', () => socket.destroy())
        .setTimeout(0)
        .setNoDelay(true);
      resolve(socket);
    });
  });
}

const authority = (to: Destination): string => `${to.host.includes(':') ? `[${to.host}]` : to.host}:${to.port}`;

/** A tunnel to `to` through the proxy: HTTP `CONNECT` with Basic sign-in, or SOCKS5 (RFC 1928, user name and password RFC 1929). */
export async function openThrough(upstream: Upstream, to: Destination, timeoutMs: number): Promise<Dialled> {
  const where = upstreamUrl(upstream);
  let socket: Socket | undefined;
  try {
    socket = await dial(upstream.host, upstream.port, timeoutMs);
    const answered =
      upstream.scheme === 'http'
        ? await httpConnect(socket, upstream, to, timeoutMs)
        : await socksConnect(socket, upstream, to, timeoutMs);
    if (typeof answered === 'string') {
      socket.destroy();
      return { ok: false, why: `the proxy at ${where} ${answered}` };
    }
    return { ok: true, socket, rest: answered };
  } catch {
    socket?.destroy();
    return { ok: false, why: `the proxy at ${where} could not be reached` };
  }
}

async function httpConnect(socket: Socket, up: Upstream, to: Destination, ms: number): Promise<Buffer | string> {
  const sign =
    up.credentials === undefined
      ? ''
      : `Proxy-Authorization: Basic ${Buffer.from(`${up.credentials.username}:${up.credentials.password}`).toString('base64')}\r\n`;
  socket.write(`CONNECT ${authority(to)} HTTP/1.1\r\nHost: ${authority(to)}\r\n${sign}\r\n`);
  const { head, rest } = await readUntil(socket, headEnd, ms);
  const code = /^HTTP\/1\.[01] (\d{3})/u.exec(head.toString('latin1'))?.[1];
  if (code === '200') return rest;
  return code === '407' ? 'refused the sign-in' : `answered ${code ?? 'something that is not HTTP'}`;
}

async function socksConnect(socket: Socket, up: Upstream, to: Destination, ms: number): Promise<Buffer | string> {
  const credentials = up.credentials;
  socket.write(credentials === undefined ? Buffer.from([5, 1, 0]) : Buffer.from([5, 2, 0, 2]));
  const picked = await readUntil(socket, buffer => (buffer.length >= 2 ? 2 : undefined), ms);
  if (picked.head[0] !== 5 || (picked.head[1] !== 0 && picked.head[1] !== 2))
    return 'accepts no way of signing in we offer';
  let extra = picked.rest;
  if (picked.head[1] === 2) {
    const user = Buffer.from(credentials?.username ?? '');
    const pass = Buffer.from(credentials?.password ?? '');
    if (user.length === 0 || user.length > 255 || pass.length === 0 || pass.length > 255)
      return 'cannot take that sign-in';
    socket.write(Buffer.concat([Buffer.from([1, user.length]), user, Buffer.from([pass.length]), pass]));
    const auth = await readUntil(socket, buffer => (buffer.length >= 2 ? 2 : undefined), ms);
    if (auth.head[1] !== 0) return 'refused the sign-in';
    extra = auth.rest;
  }
  if (extra.length > 0) return 'answered out of turn';
  const name = Buffer.from(to.host);
  if (name.length > 255) return 'cannot be asked for that host';
  socket.write(
    Buffer.concat([Buffer.from([5, 1, 0, 3, name.length]), name, Buffer.from([to.port >> 8, to.port & 0xff])]),
  );
  const reply = await readUntil(
    socket,
    buffer => {
      if (buffer.length < 5) return undefined;
      const size = buffer[3] === 1 ? 10 : buffer[3] === 4 ? 22 : 7 + (buffer[4] ?? 0);
      return buffer.length >= size ? size : undefined;
    },
    ms,
  );
  return reply.head[1] === 0 ? reply.rest : `could not open the connection (code ${reply.head[1]})`;
}
