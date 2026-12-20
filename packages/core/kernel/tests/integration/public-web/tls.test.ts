import { afterAll, beforeAll, expect, test } from 'bun:test';
import { createServer, connect, type ConnectionOptions, type TLSSocket } from 'node:tls';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync, deflateSync, brotliCompressSync } from 'node:zlib';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { ClientRequest, IncomingMessage } from 'node:http';
import { httpsWebIO } from '../../../host/public-web/adapters/https.ts';
import { publicWeb } from '../../../host/public-web/lib/get.ts';
import { systemClock } from '../../../host/adapters/clock.ts';

const limits = { maxBytes: 1024, maxHeaderBytes: 1024, timeoutMs: 2000 };
const clock = systemClock();
let directory = '',
  cert: Buffer,
  key: Buffer;
beforeAll(() => {
  directory = mkdtempSync(join(tmpdir(), 'fy-public-web-tls-'));
  // Disposable local identity made at runtime, never a credential or checked-in private key.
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
  key = readFileSync(join(directory, 'key.pem'));
  cert = readFileSync(join(directory, 'cert.pem'));
});
afterAll(() => {
  if (directory !== '') rmSync(directory, { recursive: true, force: true });
});

async function localTls(response: Buffer | ((socket: TLSSocket) => void)) {
  const requests: string[] = [],
    sockets = new Set<TLSSocket>();
  const server = createServer({ key, cert }, socket => {
    sockets.add(socket);
    socket.on('error', () => undefined);
    socket.once('close', () => sockets.delete(socket));
    socket.once('data', data => {
      requests.push(data.toString());
      if (typeof response === 'function') response(socket);
      else socket.end(response);
    });
  });
  server.on('tlsClientError', () => undefined);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('local TLS fixture failed to bind');
  const options: ConnectionOptions[] = [];
  // Only the adapter-level fixture can map its socket to :0 and trust this disposable CA. The public
  // port below still refuses every loopback answer before this factory can be called.
  const dial = (input: ConnectionOptions): TLSSocket => {
    options.push(input);
    return connect({ ...input, host: '127.0.0.1', port: address.port, ca: cert });
  };
  return {
    requests,
    options,
    dial,
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>(resolve => server.close(() => resolve()));
    },
  };
}
const response = (body = Buffer.from('ok'), headers = ''): Buffer =>
  Buffer.concat([
    Buffer.from(
      `HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: ${String(body.length)}\r\n${headers}\r\n`,
    ),
    body,
  ]);
const collect = async (body: AsyncIterable<Uint8Array>): Promise<Buffer> => {
  const chunks: Uint8Array[] = [];
  for await (const chunk of body) chunks.push(chunk);
  return Buffer.concat(chunks);
};

test('a real local TLS server is unreachable through literal loopback, localhost or mixed DNS', async () => {
  const server = await localTls(response());
  try {
    const real = httpsWebIO(clock, server.dial);
    for (const addresses of [['127.0.0.1'], ['1.1.1.1', '127.0.0.1']]) {
      const port = publicWeb({ ...real, resolve: async () => addresses });
      await expect(port.get('https://public-web.test/', limits)).rejects.toThrow(/refused/);
    }
    await expect(publicWeb(real).get('https://127.0.0.1/', limits)).rejects.toThrow(/refused/);
    await expect(publicWeb(real).get('https://localhost/', limits)).rejects.toThrow(/refused/);
    expect(server.options).toHaveLength(0);
    expect(server.requests).toHaveLength(0);
  } finally {
    await server.close();
  }
});

test('adapter pins the numerical IP, authenticates the original DNS name, sends GET and only fixed/Accept headers', async () => {
  const server = await localTls(response());
  try {
    const io = httpsWebIO(clock, server.dial);
    const reply = await io.exchange({
      url: new URL('https://public-web.test/item?q=1'),
      address: '127.0.0.1',
      accept: 'text/plain',
      maxHeaderBytes: 1024,
      chargePlaintext: () => undefined,
      signal: new AbortController().signal,
    });
    try {
      expect(await collect(reply.body)).toEqual(Buffer.from('ok'));
      expect(reply.headerBytes).toBe(response().length - 2);
      expect(server.options[0]?.host).toBe('127.0.0.1');
      expect(server.options[0]?.port).toBe(443);
      expect(server.options[0]?.servername).toBe('public-web.test');
      expect(server.options[0]?.rejectUnauthorized).toBe(true);
      const request = server.requests.join('');
      expect(request).toContain('GET /item?q=1 HTTP/1.1');
      expect(request.toLowerCase()).toContain('host: public-web.test');
      expect(request.toLowerCase()).toContain('accept: text/plain');
      expect(request.toLowerCase()).toContain('user-agent: publicweb/1');
      expect(request.toLowerCase()).not.toMatch(/cookie:|authorization:|proxy-authorization:/u);
    } finally {
      reply.close();
    }
  } finally {
    await server.close();
  }
});

test('a different remote address is rejected after TLS but before any HTTP request bytes', async () => {
  const server = await localTls(response());
  try {
    const io = httpsWebIO(clock, server.dial);
    await expect(
      io.exchange({
        url: new URL('https://public-web.test/'),
        address: '1.1.1.1',
        accept: '*/*',
        maxHeaderBytes: 1024,
        chargePlaintext: () => undefined,
        signal: new AbortController().signal,
      }),
    ).rejects.toThrow(/peer/);
    expect(server.requests).toHaveLength(0);
  } finally {
    await server.close();
  }
});

test('certificate identity is checked for the URL hostname, rather than the checked IP or a redirected name', async () => {
  const server = await localTls(response());
  try {
    const io = httpsWebIO(clock, server.dial);
    await expect(
      io.exchange({
        url: new URL('https://wrong-name.test/'),
        address: '127.0.0.1',
        accept: '*/*',
        maxHeaderBytes: 1024,
        chargePlaintext: () => undefined,
        signal: new AbortController().signal,
      }),
    ).rejects.toThrow();
    expect(server.requests).toHaveLength(0);
  } finally {
    await server.close();
  }
});

test('the plaintext header budget applies while TLS chunks are read, and the body is streamed', async () => {
  const server = await localTls(response(Buffer.from('ok'), `X-Large: ${'x'.repeat(2048)}\r\n`));
  try {
    await expect(
      httpsWebIO(clock, server.dial).exchange({
        url: new URL('https://public-web.test/'),
        address: '127.0.0.1',
        accept: '*/*',
        maxHeaderBytes: 1024,
        chargePlaintext: () => undefined,
        signal: new AbortController().signal,
      }),
    ).rejects.toThrow();
  } finally {
    await server.close();
  }
});

test('a client implementation that ignores the checked agent cannot return an unverified response', async () => {
  const req = new EventEmitter() as unknown as ClientRequest;
  const reply = new PassThrough() as unknown as IncomingMessage;
  Object.defineProperty(reply, 'socket', { value: new PassThrough() });
  let destroyed = false;
  req.destroy = () => {
    destroyed = true;
    return req;
  };
  req.end = (() => {
    queueMicrotask(() => req.emit('response', reply));
    return req;
  }) as ClientRequest['end'];
  const io = httpsWebIO(
    clock,
    () => {
      throw new Error('the client ignored the agent');
    },
    () => req,
  );
  await expect(
    io.exchange({
      url: new URL('https://public-web.test/'),
      address: '1.1.1.1',
      accept: '*/*',
      maxHeaderBytes: 1024,
      chargePlaintext: () => undefined,
      signal: new AbortController().signal,
    }),
  ).rejects.toThrow(/unverified response socket/);
  expect(destroyed).toBe(true);
  expect(reply.destroyed).toBe(true);
});

test('informational responses are refused within the one header budget', async () => {
  const server = await localTls(Buffer.concat([Buffer.from('HTTP/1.1 100 Continue\r\n\r\n'), response()]));
  try {
    await expect(
      httpsWebIO(clock, server.dial).exchange({
        url: new URL('https://public-web.test/'),
        address: '127.0.0.1',
        accept: '*/*',
        maxHeaderBytes: 1024,
        chargePlaintext: () => undefined,
        signal: new AbortController().signal,
      }),
    ).rejects.toThrow(/framing|informational/);
  } finally {
    await server.close();
  }
});

test.each([
  ['gzip', gzipSync],
  ['deflate', deflateSync],
  ['br', brotliCompressSync],
] as const)('streams %s decoding, and a compressed bomb is bounded after decompression', async (encoding, compress) => {
  const io = httpsWebIO(clock);
  const body = Buffer.from('public content');
  async function* input(data: Buffer): AsyncIterable<Uint8Array> {
    yield data.subarray(0, 3);
    yield data.subarray(3);
  }
  expect(await collect(io.decode(encoding, input(compress(body))))).toEqual(body);
  const port = publicWeb({
    ...io,
    resolve: async () => ['1.1.1.1'],
    exchange: async () => ({
      status: 200,
      headers: ['Content-Encoding', encoding],
      headerBytes: 64,
      body: input(compress(Buffer.alloc(100_000))),
      close: () => undefined,
    }),
  });

  /** Only this adapter fixture maps an already-checked public target to the disposable local TLS listener. */
  function boundedRead(dial: (options: ConnectionOptions) => TLSSocket) {
    const io = httpsWebIO(clock, dial);
    return publicWeb({
      ...io,
      resolve: async () => ['1.1.1.1'],
      exchange: async input => await io.exchange({ ...input, address: '127.0.0.1' }),
    });
  }

  test('a million one-byte chunks cannot hide transfer framing outside the shared plaintext budget', async () => {
    let sent = 0;
    const server = await localTls(socket => {
      socket.write('HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n');
      const pump = (): void => {
        if (socket.destroyed) return;
        sent += 1000;
        socket.write('1\r\nx\r\n'.repeat(1000), error => {
          if (error) return;
          if (sent >= 1_000_000) socket.end('0\r\n\r\n');
          else setImmediate(pump);
        });
      };
      pump();
    });
    try {
      await expect(boundedRead(server.dial).get('https://public-web.test/', limits)).rejects.toThrow(/refused/);
      expect(sent).toBeLessThan(1_000_000);
    } finally {
      await server.close();
    }
  });

  test.each([`1;${'x'.repeat(512)}\r\nx\r\n0\r\n\r\n`, `0\r\nX-Trailer: ${'x'.repeat(30_000)}\r\n\r\n`])(
    'real TLS rejects oversized chunk extensions and trailers before returning an answer',
    async body => {
      const server = await localTls(Buffer.from(`HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n${body}`));
      try {
        await expect(
          boundedRead(server.dial).get('https://public-web.test/', { ...limits, maxBytes: 64 * 1024 }),
        ).rejects.toThrow(/refused/);
      } finally {
        await server.close();
      }
    },
  );

  test('an endless redirect body is closed immediately and every received byte still enters the one meter', async () => {
    let bytes = 0,
      redirectClosed = false;
    const server = await localTls(socket => {
      if (server.requests.length > 1) {
        socket.end(response());
        return;
      }
      socket.once('close', () => {
        redirectClosed = true;
      });
      socket.write('HTTP/1.1 302 Found\r\nLocation: /next\r\n\r\n');
      const pump = (): void => {
        if (socket.destroyed) return;
        bytes += 100;
        socket.write('x'.repeat(100), error => {
          if (!error) setImmediate(pump);
        });
      };
      setImmediate(pump);
    });
    try {
      const io = httpsWebIO(clock, server.dial);
      let received = 0;
      const port = publicWeb({
        ...io,
        resolve: async () => ['1.1.1.1'],
        exchange: async input =>
          await io.exchange({
            ...input,
            address: '127.0.0.1',
            chargePlaintext: n => {
              received += n;
              input.chargePlaintext(n);
            },
          }),
      });
      expect((await port.get('https://public-web.test/', limits)).status).toBe(200);
      expect(received).toBeGreaterThan(0);
      expect(bytes).toBeLessThan(10_000);
    } finally {
      await server.close();
    }
    expect(redirectClosed).toBe(true);
  });

  test('redirect body bytes already received in the header TLS record cannot escape the total byte limit', async () => {
    const server = await localTls(Buffer.from(`HTTP/1.1 302 Found\r\nLocation: /next\r\n\r\n${'x'.repeat(4096)}`));
    try {
      await expect(boundedRead(server.dial).get('https://public-web.test/', limits)).rejects.toThrow(/refused/);
      expect(server.requests).toHaveLength(1);
    } finally {
      await server.close();
    }
  });
  await expect(port.get('https://example.com/', limits)).rejects.toThrow(/refused/);
});
