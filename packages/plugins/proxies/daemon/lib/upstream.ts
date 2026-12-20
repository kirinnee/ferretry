import { connect, type Socket } from 'node:net';
import { type Destination, readUntil } from './stream.ts';

/** The proxy to go through, its sign-in revealed. Lives only inside the daemon, for one dial. */
export interface Upstream {
  readonly scheme: 'http' | 'socks5';
  readonly host: string;
  readonly port: number;
  readonly credentials?: { readonly username: string; readonly password: string };
}

/**
 * A tunnel to the target, or the sentence saying why there is none (never a credential). `refusedTarget` is true when the
 * proxy was reached and working and said no to THIS target (a 403, a SOCKS ruleset refusal, a host it cannot reach): the
 * proxy is not down, so `onDown: direct` must not send that request around it. It is false when the proxy itself failed.
 */
type Dialled =
  | { readonly ok: true; readonly socket: Socket; readonly rest: Buffer }
  | { readonly ok: false; readonly why: string; readonly refusedTarget: boolean };

/** What a handshake says when it did not open a tunnel: the sentence, and whether the proxy turned this target away. */
interface Refusal {
  readonly why: string;
  readonly refusedTarget: boolean;
}
const down = (why: string): Refusal => ({ why, refusedTarget: false });
const refusedTarget = (why: string): Refusal => ({ why, refusedTarget: true });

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
    if ('why' in answered) {
      socket.destroy();
      return { ok: false, why: `the proxy at ${where} ${answered.why}`, refusedTarget: answered.refusedTarget };
    }
    return { ok: true, socket, rest: answered };
  } catch {
    socket?.destroy();
    return { ok: false, why: `the proxy at ${where} could not be reached`, refusedTarget: false };
  }
}

async function httpConnect(socket: Socket, up: Upstream, to: Destination, ms: number): Promise<Buffer | Refusal> {
  const sign =
    up.credentials === undefined
      ? ''
      : `Proxy-Authorization: Basic ${Buffer.from(`${up.credentials.username}:${up.credentials.password}`).toString('base64')}\r\n`;
  socket.write(`CONNECT ${authority(to)} HTTP/1.1\r\nHost: ${authority(to)}\r\n${sign}\r\n`);
  const { head, rest } = await readUntil(socket, headEnd, ms);
  const code = /^HTTP\/1\.[01] (\d{3})/u.exec(head.toString('latin1'))?.[1];
  if (code === '200') return rest;
  if (code === undefined) return down('answered something that is not HTTP');
  // 407 is the proxy refusing US (a bad sign-in: it is unusable). Any other code is the proxy answering about this target.
  return code === '407' ? down('refused the sign-in') : refusedTarget(`answered ${code}`);
}

async function socksConnect(socket: Socket, up: Upstream, to: Destination, ms: number): Promise<Buffer | Refusal> {
  const credentials = up.credentials;
  socket.write(credentials === undefined ? Buffer.from([5, 1, 0]) : Buffer.from([5, 2, 0, 2]));
  const picked = await readUntil(socket, buffer => (buffer.length >= 2 ? 2 : undefined), ms);
  if (picked.head[0] !== 5 || (picked.head[1] !== 0 && picked.head[1] !== 2))
    return down('accepts no way of signing in we offer');
  let extra = picked.rest;
  if (picked.head[1] === 2) {
    const user = Buffer.from(credentials?.username ?? '');
    const pass = Buffer.from(credentials?.password ?? '');
    if (user.length === 0 || user.length > 255 || pass.length === 0 || pass.length > 255)
      return down('cannot take that sign-in');
    socket.write(Buffer.concat([Buffer.from([1, user.length]), user, Buffer.from([pass.length]), pass]));
    const auth = await readUntil(socket, buffer => (buffer.length >= 2 ? 2 : undefined), ms);
    if (auth.head[1] !== 0) return down('refused the sign-in');
    extra = auth.rest;
  }
  if (extra.length > 0) return down('answered out of turn');
  const name = Buffer.from(to.host);
  if (name.length > 255) return refusedTarget('cannot be asked for that host');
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
  return reply.head[1] === 0 ? reply.rest : refusedTarget(`could not open the connection (code ${reply.head[1]})`);
}
