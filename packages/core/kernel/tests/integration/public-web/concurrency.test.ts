import { expect, test } from 'bun:test';
import { createServer, type Socket } from 'node:net';
import { connect } from 'node:tls';
import { publicWeb } from '../../../host/public-web/lib/get.ts';
import { httpsWebIO } from '../../../host/public-web/adapters/https.ts';
import { systemClock } from '../../../host/adapters/clock.ts';

test('100 stalled TLS reads admit only four sockets; timeout cleanup actually closes them and every permit recovers', async () => {
  const accepted = new Set<Socket>(),
    clients: Promise<void>[] = [];
  const server = createServer(socket => {
    accepted.add(socket);
    socket.on('error', () => undefined);
    socket.once('close', () => accepted.delete(socket));
    // Deliberately never answer the TLS handshake.
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('fixture failed to bind');
  let active = 0,
    peak = 0,
    recovery = false;
  const io = httpsWebIO(systemClock(), options => {
    const socket = connect({ ...options, host: '127.0.0.1', port: address.port });
    active++;
    peak = Math.max(peak, active);
    clients.push(
      new Promise(resolve =>
        socket.once('close', () => {
          active--;
          resolve();
        }),
      ),
    );
    return socket;
  });
  const port = publicWeb({
    ...io,
    resolve: async () => ['1.1.1.1'],
    exchange: async input => {
      if (!recovery) return await io.exchange(input);
      return {
        status: 200,
        headers: [],
        headerBytes: 20,
        body: (async function* () {
          yield new Uint8Array([1]);
        })(),
        close: () => undefined,
      };
    },
  });
  const limits = { maxBytes: 100, maxHeaderBytes: 100, timeoutMs: 100 };
  try {
    const results = await Promise.all(
      Array.from({ length: 100 }, () => port.get('https://public-web.test/', limits).catch(error => error)),
    );
    expect(results.every(result => result instanceof Error)).toBe(true);
    expect(peak).toBeLessThanOrEqual(4);
    await Promise.all(clients);
    for (let i = 0; i < 20; i++) await Promise.resolve();
    expect(active).toBe(0);
    recovery = true;
    // Recovery is about the permits, not about speed: its reads get a deadline a busy server cannot miss.
    const patient = { ...limits, timeoutMs: 30_000 };
    expect(
      await Promise.all(Array.from({ length: 4 }, () => port.get('https://public-web.test/', patient))),
    ).toHaveLength(4);
  } finally {
    for (const socket of accepted) socket.destroy();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
}, 10_000);
