import { createServer, connect, type TLSSocket } from 'node:tls';
import { request } from 'node:https';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { httpsWebIO } from '../../../../host/public-web/adapters/https.ts';
import { systemClock } from '../../../../host/adapters/clock.ts';

/** Runs unchanged under bun test and under the real compiled fyd's --check selftest harness. */
export async function proveTwoListeners(directory: string): Promise<string> {
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'ec',
      '-pkeyopt',
      'ec_paramgen_curve:P-256',
      '-nodes',
      '-subj',
      '/CN=public-web.test',
      '-addext',
      'subjectAltName=DNS:public-web.test',
      '-days',
      '1',
      '-keyout',
      join(directory, 'pin-key.pem'),
      '-out',
      join(directory, 'pin-cert.pem'),
    ],
    { stdio: 'ignore' },
  );
  const cert = readFileSync(join(directory, 'pin-cert.pem'));
  const key = readFileSync(join(directory, 'pin-key.pem'));
  const sockets = new Set<TLSSocket>();
  let reachedA = 0,
    connectionsB = 0,
    dnsLookups = 0;
  const a = createServer({ cert, key }, socket => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
    socket.on('error', () => undefined);
    socket.once('data', () => {
      reachedA++;
      socket.end('HTTP/1.1 200 OK\r\nContent-Length: 1\r\n\r\nA');
    });
  });
  const b = createServer({ cert, key }, socket => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
    socket.on('error', () => undefined);
    socket.once('data', () => socket.end('HTTP/1.1 200 OK\r\nContent-Length: 1\r\n\r\nB'));
  });
  b.on('connection', () => {
    connectionsB++;
  });
  for (const server of [a, b]) server.on('tlsClientError', () => undefined);
  try {
    await new Promise<void>((resolve, reject) => {
      a.once('error', reject);
      a.listen(0, '127.0.0.2', resolve);
    });
    const bound = a.address();
    if (bound === null || typeof bound === 'string') throw new Error('checked listener did not bind');
    await new Promise<void>((resolve, reject) => {
      b.once('error', reject);
      b.listen(bound.port, '127.0.0.1', resolve);
    });
    const io = httpsWebIO(
      systemClock(),
      options => connect({ ...options, port: bound.port, ca: cert }),
      options =>
        request({
          ...options,
          port: bound.port,
          family: 4,
          lookup: (_name, _options, done) => {
            dnsLookups++;
            done(null, '127.0.0.1', 4);
          },
        }),
    );
    // The check chose A; resolving the URL name during connect would reach B. Both are real TLS
    // listeners on distinct loopback addresses. Only the test fixture remaps 443 to their shared :0 port.
    const reply = await io.exchange({
      url: new URL('https://public-web.test/'),
      address: '127.0.0.2',
      accept: '*/*',
      maxHeaderBytes: 1024,
      chargePlaintext: () => undefined,
      signal: AbortSignal.timeout(3000),
    });
    try {
      const parts: Uint8Array[] = [];
      for await (const part of reply.body) parts.push(part);
      if (Buffer.concat(parts).toString() !== 'A' || reachedA !== 1 || connectionsB !== 0 || dnsLookups !== 0)
        throw new Error('TLS pinning failed: only checked listener A may be contacted');
      return 'verified checked listener A; DNS listener B received no connection';
    } finally {
      reply.close();
    }
  } finally {
    for (const socket of sockets) socket.destroy();
    await Promise.all([a, b].map(server => new Promise<void>(resolve => server.close(() => resolve()))));
  }
}
