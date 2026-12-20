import { expect, test } from 'bun:test';
import { createServer, connect, type TLSSocket } from 'node:tls';
import { createGzip, constants } from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { httpsWebIO } from '../../../host/public-web/adapters/https.ts';
import { publicWeb } from '../../../host/public-web/lib/get.ts';
import { fixedClock } from '../../../testing/clock.ts';

test('decoded overflow closes a never-ending compressed HTTP producer before awaiting decoder termination', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'fy-gzip-stop-'));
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
      join(directory, 'key.pem'),
      '-out',
      join(directory, 'cert.pem'),
    ],
    { stdio: 'ignore' },
  );
  const cert = readFileSync(join(directory, 'cert.pem')),
    key = readFileSync(join(directory, 'key.pem'));
  const sockets = new Set<TLSSocket>();
  const server = createServer({ cert, key }, socket => {
    sockets.add(socket);
    socket.on('error', () => undefined);
    const gzip = createGzip();
    gzip.on('error', () => undefined);
    socket.once('close', () => {
      sockets.delete(socket);
      gzip.destroy();
    });
    socket.once('data', () => {
      socket.write('HTTP/1.1 200 OK\r\nContent-Encoding: gzip\r\nTransfer-Encoding: chunked\r\n\r\n');
      gzip.on('data', (chunk: Buffer) => {
        socket.write(`${chunk.length.toString(16)}\r\n`);
        socket.write(chunk);
        socket.write('\r\n');
      });
      gzip.write(Buffer.alloc(100_000));
      gzip.flush(constants.Z_SYNC_FLUSH);
      // No gzip end, no zero chunk, no socket end: only decoded-byte enforcement can finish this read.
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('fixture did not bind');
  const clock = fixedClock(); // Never advanced: the port's deadline cannot rescue a cleanup deadlock.
  const io = httpsWebIO(clock, options => connect({ ...options, host: '127.0.0.1', port: address.port, ca: cert }));
  const port = publicWeb({
    ...io,
    resolve: async () => ['1.1.1.1'],
    exchange: async input => await io.exchange({ ...input, address: '127.0.0.1' }),
  });
  try {
    await expect(
      port.get('https://public-web.test/', { maxBytes: 1024, maxHeaderBytes: 1024, timeoutMs: 1000 }),
    ).rejects.toThrow(/refused/);
    expect(clock.pending()).toBe(0);
  } finally {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>(resolve => server.close(() => resolve()));
    rmSync(directory, { recursive: true, force: true });
  }
}, 10_000);
