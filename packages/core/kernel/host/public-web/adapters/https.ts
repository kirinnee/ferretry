import { Agent, request, type RequestOptions } from 'node:https';
import type { ClientRequest } from 'node:http';
import { connect, checkServerIdentity, type ConnectionOptions, type TLSSocket } from 'node:tls';
import { isIP, type TcpNetConnectOpts } from 'node:net';
import { Readable } from 'node:stream';
import { finished } from 'node:stream/promises';
import { createGunzip, createInflate, createBrotliDecompress } from 'node:zlib';
import type { Clock } from '../../../contract/ports/clock.ts';
import type { PublicWebIO } from '../lib/ports.ts';
import { sameAddress } from '../lib/address.ts';
import { HttpWireMeter } from '../lib/wire-meter.ts';
import { dnsAddresses } from './resolve.ts';
import { socketEnded } from './closed.ts';

/** Fresh checked socket per hop, no proxy/DNS inside the socket factory, cookies, retries or connection pool. */
export function httpsWebIO(
  clock: Clock,
  dial: (options: ConnectionOptions & TcpNetConnectOpts) => TLSSocket = connect,
  send: (options: RequestOptions) => ClientRequest = request,
): PublicWebIO {
  return {
    clock,
    resolve: async (name, signal) => await dnsAddresses(name, signal, clock),
    exchange: async input =>
      await new Promise((resolve, reject) => {
        const { url, address, signal } = input;
        const name = url.hostname.replace(/^\[|\]$/gu, '');
        const agent = new Agent({ keepAlive: false, maxSockets: 1, maxCachedSessions: 0 });
        const meter = new HttpWireMeter(input.maxHeaderBytes, input.chargePlaintext);
        let owned: TLSSocket | undefined;
        let approved: TLSSocket | undefined;
        let refused = false;
        let req: ClientRequest | undefined;
        const fail = (error: Error): void => {
          refused = true;
          const ended = Promise.all([socketEnded(owned), socketEnded(req?.socket)]);
          owned?.destroy();
          req?.destroy();
          agent.destroy();
          void ended.then(() => reject(error));
        };
        agent.createConnection = (_options, done) => {
          const socket = dial({
            host: address,
            port: 443,
            servername: isIP(name) === 0 ? name : '',
            rejectUnauthorized: true,
            checkServerIdentity: (_host, cert) => checkServerIdentity(name, cert),
            ALPNProtocols: ['http/1.1'],
            signal,
          });
          owned = socket;
          void socketEnded(socket);
          socket.on('data', (chunk: Buffer) => {
            try {
              meter.read(chunk);
            } catch {
              fail(new Error('Public web: response framing or byte budget refused.'));
            }
          });
          let completed = false;
          const finish = (error: Error | null): void => {
            if (completed) return;
            completed = true;
            if (error !== null) socket.destroy();
            else approved = socket;
            done?.(error, socket);
          };
          socket.once('error', error => finish(error));
          socket.once('secureConnect', () =>
            finish(
              socket.authorized && sameAddress(socket.remoteAddress, address)
                ? null
                : new Error('Public web: TLS peer was refused.'),
            ),
          );
          return undefined;
        };
        req = send({
          protocol: 'https:',
          hostname: name,
          port: 443,
          method: 'GET',
          path: url.pathname + url.search,
          agent,
          signal,
          maxHeaderSize: input.maxHeaderBytes,
          headers: { Accept: input.accept, 'Accept-Encoding': 'gzip, deflate, br', 'User-Agent': 'PublicWeb/1' },
        });
        req.once('error', fail);
        req.once('information', () => fail(new Error('Public web: informational response refused.')));
        req.once('response', reply => {
          if (refused || approved === undefined || reply.socket !== approved) {
            reply.destroy();
            fail(new Error('Public web: unverified response socket.'));
            return;
          }
          let closing: Promise<void> | undefined;
          resolve({
            status: reply.statusCode ?? 0,
            headers: reply.rawHeaders,
            headerBytes: meter.headerBytes,
            body: reply,
            close: () =>
              (closing ??= (async () => {
                const ended = Promise.all([socketEnded(owned), socketEnded(req?.socket)]);
                reply.destroy();
                req?.destroy();
                agent.destroy();
                await ended;
              })()),
          });
        });
        req.end();
      }),
    decode: decodeBody,
  };
}

/** Both upstream input and decompressor really end before this iterator gives its admission permit back. */
async function* decodeBody(
  encoding: string,
  body: AsyncIterable<Uint8Array>,
  stop?: () => void,
): AsyncIterable<Uint8Array> {
  if (encoding === 'identity' || encoding === '') {
    yield* body;
    return;
  }
  const decoder =
    encoding === 'gzip'
      ? createGunzip()
      : encoding === 'deflate'
        ? createInflate()
        : encoding === 'br'
          ? createBrotliDecompress()
          : undefined;
  if (decoder === undefined) throw new Error('Public web: unsupported content encoding.');
  const source = Readable.from(body);
  const ended = Promise.all([
    finished(source, { cleanup: true }).catch(() => undefined),
    finished(decoder, { cleanup: true }).catch(() => undefined),
  ]);
  source.on('error', error => decoder.destroy(error));
  source.pipe(decoder);
  try {
    for await (const chunk of decoder) yield new Uint8Array(chunk as Buffer);
  } finally {
    stop?.(); // Close HTTP before waiting for a producer that may be stalled in its next socket read.
    source.destroy();
    decoder.destroy();
    await ended;
  }
}
