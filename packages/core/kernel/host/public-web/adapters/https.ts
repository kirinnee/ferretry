import { lookup } from 'node:dns/promises';
import { Agent, request, type RequestOptions } from 'node:https';
import type { ClientRequest } from 'node:http';
import { connect, checkServerIdentity, type ConnectionOptions, type TLSSocket } from 'node:tls';
import { isIP, type TcpNetConnectOpts } from 'node:net';
import { Readable } from 'node:stream';
import { createGunzip, createInflate, createBrotliDecompress } from 'node:zlib';
import type { Clock } from '../../../contract/ports/clock.ts';
import type { PublicWebIO } from '../lib/ports.ts';
import { sameAddress } from '../lib/address.ts';

/** No fetch, proxy, DNS lookup inside the socket factory, cookie jar, retry or connection pool. */
export function httpsWebIO(
  clock: Clock,
  dial: (options: ConnectionOptions & TcpNetConnectOpts) => TLSSocket = connect,
  send: (options: RequestOptions) => ClientRequest = request,
): PublicWebIO {
  return {
    clock,
    resolve: async name => (await lookup(name, { all: true, verbatim: true })).map(answer => answer.address),
    exchange: async input =>
      await new Promise((resolve, reject) => {
        const { url, address, signal } = input;
        const name = url.hostname.replace(/^\[|\]$/gu, '');
        const agent = new Agent({ keepAlive: false, maxSockets: 1, maxCachedSessions: 0 });
        let headerBytes = 0;
        let approvedSocket: TLSSocket | undefined;
        let responseRefused = false;
        // Hand HTTP a socket ONLY AFTER TLS and the peer address both passed. Returning it early lets
        // an Agent send request bytes before the peer check; asynchronous completion avoids that race.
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
          let tail = 0;
          let headerComplete = false;
          let statusPrefix = '';
          socket.on('data', (chunk: Buffer) => {
            if (headerComplete) return;
            for (const byte of chunk) {
              headerBytes++;
              if (headerBytes <= 12) statusPrefix += String.fromCharCode(byte);
              if (headerBytes === 12 && /^HTTP\/1\.[01] 1\d\d$/u.test(statusPrefix)) {
                responseRefused = true;
                const error = new Error('Public web: informational response refused.');
                socket.destroy(error);
                reject(error);
                return;
              }
              if (headerBytes > input.maxHeaderBytes) {
                socket.destroy(new Error('Public web: header budget exceeded.'));
                return;
              }
              tail = ((tail << 8) | byte) >>> 0;
              if (tail === 0x0d0a0d0a) {
                headerComplete = true;
                return;
              }
            }
          });
          let completed = false;
          const finish = (error: Error | null): void => {
            if (completed) return;
            completed = true;
            if (error !== null) socket.destroy();
            else approvedSocket = socket;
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
        const req = send({
          protocol: 'https:',
          hostname: name,
          port: 443,
          method: 'GET',
          path: url.pathname + url.search,
          agent,
          signal,
          maxHeaderSize: input.maxHeaderBytes,
          headers: { Accept: input.accept, 'Accept-Encoding': 'gzip, deflate, br' },
        });
        req.once('error', error => {
          agent.destroy();
          reject(error);
        });
        req.once('information', () => {
          responseRefused = true;
          const error = new Error('Public web: informational response refused.');
          req.destroy(error);
          reject(error);
        });
        req.once('response', reply => {
          if (responseRefused || approvedSocket === undefined || reply.socket !== approvedSocket) {
            reply.destroy();
            req.destroy();
            agent.destroy();
            reject(new Error('Public web: unverified response socket.'));
            return;
          }
          resolve({
            status: reply.statusCode ?? 0,
            headers: reply.rawHeaders,
            headerBytes,
            body: reply,
            close: () => {
              reply.destroy();
              req.destroy();
              agent.destroy();
            },
          });
        });
        req.end();
      }),
    decode: decodeBody,
  };
}

/** Streaming decompression: the caller meters every output chunk and stops before accumulating a bomb. */
async function* decodeBody(encoding: string, body: AsyncIterable<Uint8Array>): AsyncIterable<Uint8Array> {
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
  const sourceFailed = (error: Error): void => {
    decoder.destroy(error);
  };
  source.on('error', sourceFailed);
  source.pipe(decoder);
  try {
    for await (const chunk of decoder) yield new Uint8Array(chunk as Buffer);
  } finally {
    source.destroy();
    decoder.destroy();
  }
}
