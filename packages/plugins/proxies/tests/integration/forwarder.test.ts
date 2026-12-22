/**
 * The machine forwarder on REAL loopback sockets: a fake origin, a fake HTTP proxy and a fake SOCKS5 proxy, and a client
 * that speaks to the forwarder as a ferret's tool would. Proves the splice is unbuffered (SSE chunks arrive as written),
 * the proxy's sign-in is added in the daemon, `stop` and `direct` when the proxy is down, and that nobody without the
 * forwarder's token gets anything.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { connect, createServer, type Server, type Socket } from 'node:net';
import { OwnSecret } from '@ferretry/kernel/contract';
import { FORWARDER_USER, type MachineSwitch, type ProxyResolution } from '../../contract/index.ts';
import { MachineForwarder } from '../../daemon/lib/forwarder.ts';

const TOKEN = 'a'.repeat(64);
const auth = (token = TOKEN): string =>
  `Proxy-Authorization: Basic ${Buffer.from(`${FORWARDER_USER}:${token}`).toString('base64')}\r\n`;

const closers: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

function listen(onConnection: (socket: Socket) => void): Promise<Server & { at: number }> {
  return new Promise(resolve => {
    const server = createServer(socket => {
      socket.on('error', () => undefined);
      onConnection(socket);
    });
    server.listen(0, '127.0.0.1', () => {
      closers.push(() => new Promise<void>(done => server.close(() => done())));
      resolve(Object.assign(server, { at: (server.address() as { port: number }).port }));
    });
  });
}

/** An origin that streams `chunks` server-sent events 100 ms apart, noting when each was written. */
async function sseOrigin(written: number[], seen: { connections: number }) {
  return await listen(socket => {
    seen.connections += 1;
    socket.once('data', () => {
      socket.setNoDelay(true);
      socket.write('HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n');
      let count = 0;
      const timer = setInterval(() => {
        written.push(performance.now());
        socket.write(`data: ${count}\n\n`);
        count += 1;
        if (count === 10) {
          clearInterval(timer);
          socket.end();
        }
      }, 100);
      socket.once('close', () => clearInterval(timer));
    });
  });
}

/** A fake HTTP proxy: records the CONNECT head it got, then tunnels to the target it names. */
async function httpProxy(heads: string[], accept = 'Proxy-Authorization: Basic') {
  return await listen(socket => {
    socket.once('data', chunk => {
      const head = chunk.toString('latin1');
      heads.push(head);
      const match = /^CONNECT (\S+):(\d+) /u.exec(head);
      if (!head.includes(accept) || match === null)
        return void socket.end('HTTP/1.1 407 Proxy Authentication Required\r\n\r\n');
      const onward = connect({ host: match[1] as string, port: Number(match[2]) }, () => {
        socket.write('HTTP/1.1 200 OK\r\n\r\n');
        socket.pipe(onward);
        onward.pipe(socket);
      });
      onward.on('error', () => socket.destroy());
    });
  });
}

/** A fake HTTP proxy that is up, accepts the sign-in and refuses every target with `code`. */
async function refusingHttpProxy(code: number) {
  return await listen(socket => {
    socket.once('data', () => socket.end(`HTTP/1.1 ${code} Forbidden\r\nContent-Length: 0\r\n\r\n`));
  });
}

/** A fake SOCKS5 proxy that wants user name and password, then tunnels (domain-name connects only). */
async function socksProxy(signedIn: string[], refuseTargets = false) {
  return await listen(socket => {
    let step = 0;
    let buffer = Buffer.alloc(0);
    socket.on('data', chunk => {
      if (step === 3) return;
      buffer = Buffer.concat([buffer, Buffer.from(chunk)]);
      if (step === 0 && buffer.length >= 4) {
        socket.write(Buffer.from([5, 2]));
        buffer = buffer.subarray(4);
        step = 1;
      }
      if (
        step === 1 &&
        buffer.length >= 1 &&
        buffer.length >= 3 + (buffer[1] ?? 0) + (buffer[2 + (buffer[1] ?? 0)] ?? 0)
      ) {
        const userLength = buffer[1] as number;
        const passLength = buffer[2 + userLength] as number;
        signedIn.push(
          `${buffer.subarray(2, 2 + userLength)}:${buffer.subarray(3 + userLength, 3 + userLength + passLength)}`,
        );
        socket.write(Buffer.from([1, 0]));
        buffer = buffer.subarray(3 + userLength + passLength);
        step = 2;
      }
      if (step === 2 && buffer.length >= 5 && buffer.length >= 7 + (buffer[4] as number)) {
        const nameLength = buffer[4] as number;
        const host = buffer.subarray(5, 5 + nameLength).toString();
        const port = buffer.readUInt16BE(5 + nameLength);
        step = 3;
        // Reply code 2: "connection not allowed by ruleset" — the proxy is up and says no to this target.
        if (refuseTargets) return void socket.end(Buffer.from([5, 2, 0, 1, 0, 0, 0, 0, 0, 0]));
        const onward = connect({ host, port }, () => {
          socket.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]));
          socket.pipe(onward);
          onward.pipe(socket);
        });
        onward.on('error', () => socket.destroy());
      }
    });
  });
}

const resolved = (url: string, scheme: 'http' | 'socks5', credentials = true): ProxyResolution => ({
  ok: true,
  proxy: {
    name: 'us1',
    scheme,
    url,
    ...(credentials
      ? {
          credentials: {
            username: new OwnSecret('PROXY_POOL_US1_USER', 'user1'),
            password: new OwnSecret('PROXY_POOL_US1_PASS', 'pass1'),
          },
        }
      : {}),
  },
});

async function forwarder(machine: Partial<MachineSwitch>, pool: ProxyResolution | undefined) {
  const state: MachineSwitch = {
    via: pool === undefined ? 'off' : 'us1',
    onDown: 'stop',
    scope: ['ferrets'],
    ...machine,
  };
  const started = await MachineForwarder.start({ machine: () => state, resolve: async () => pool }, TOKEN);
  closers.push(() => started.close());
  return started;
}

/** Sends `head` to the forwarder and returns everything it answers until `done` says enough or the stream ends. */
async function ask(port: number, head: string, onData?: (chunk: Buffer, at: number) => void): Promise<string> {
  return await new Promise(resolve => {
    const socket = connect({ host: '127.0.0.1', port }, () => socket.write(head));
    let text = '';
    socket.setNoDelay(true);
    socket.on('data', chunk => {
      text += chunk.toString('latin1');
      onData?.(Buffer.from(chunk), performance.now());
    });
    socket.on('error', () => resolve(text));
    socket.on('close', () => resolve(text));
  });
}

const connectHead = (port: number, token?: string): string =>
  `CONNECT 127.0.0.1:${port} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n${auth(token)}\r\n`;

describe('MachineForwarder: the splice', () => {
  test('SSE through the forwarder and an HTTP proxy arrives as written: each chunk within 20 ms (unbuffered)', async () => {
    const written: number[] = [];
    const origin = await sseOrigin(written, { connections: 0 });
    const heads: string[] = [];
    const proxy = await httpProxy(heads);
    const front = await forwarder({}, resolved(`http://127.0.0.1:${proxy.at}`, 'http'));
    const arrived: number[] = [];
    const text = await ask(front.port, `${connectHead(origin.at)}GET / HTTP/1.1\r\nHost: x\r\n\r\n`, (chunk, at) => {
      if (chunk.toString().includes('data: ')) arrived.push(at);
    });
    expect(text).toContain('HTTP/1.1 200 Connection Established');
    expect(arrived.length).toBe(10);
    const delays = arrived.map((at, index) => at - (written[index] as number));
    expect(Math.max(...delays)).toBeLessThan(20);
    // the proxy was signed in to by the daemon, and the caller's own token never went past the forwarder
    expect(heads[0]).toContain(`Basic ${Buffer.from('user1:pass1').toString('base64')}`);
    expect(heads[0]).not.toContain(Buffer.from(`${FORWARDER_USER}:${TOKEN}`).toString('base64'));
  });

  test('a SOCKS5 proxy that wants user name and password is signed in to, and bytes pass both ways', async () => {
    const origin = await listen(socket => socket.on('data', chunk => socket.write(`echo:${chunk}`)));
    const signedIn: string[] = [];
    const proxy = await socksProxy(signedIn);
    const front = await forwarder({}, resolved(`socks5://127.0.0.1:${proxy.at}`, 'socks5'));
    const text = await new Promise<string>(resolve => {
      const socket = connect({ host: '127.0.0.1', port: front.port }, () => socket.write(connectHead(origin.at)));
      let seen = '';
      socket.on('data', chunk => {
        seen += chunk.toString();
        if (seen.includes('Established')) socket.write('ping');
        if (seen.includes('echo:ping')) {
          socket.destroy();
          resolve(seen);
        }
      });
    });
    expect(text).toContain('echo:ping');
    expect(signedIn).toEqual(['user1:pass1']);
  });

  test('a plain http:// request reaches the origin in origin form, without the forwarder sign-in', async () => {
    const received: string[] = [];
    const origin = await listen(socket =>
      socket.once('data', chunk => {
        received.push(chunk.toString());
        socket.end('HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok');
      }),
    );
    const front = await forwarder({}, undefined);
    const text = await ask(
      front.port,
      `GET http://127.0.0.1:${origin.at}/a?b=1 HTTP/1.1\r\nHost: 127.0.0.1\r\n${auth()}\r\n`,
    );
    expect(text).toContain('200 OK');
    expect(received[0]).toStartWith('GET /a?b=1 HTTP/1.1');
    expect(received[0]).not.toContain('Proxy-Authorization');
  });
});

describe('MachineForwarder: the proxy is down', () => {
  const deadAddress = async (): Promise<string> => {
    const free = await listen(() => undefined);
    const { at } = free;
    await new Promise<void>(done => free.close(() => done()));
    return `http://127.0.0.1:${at}`;
  };

  test('onDown stop: the request is refused with a sentence and the origin is never reached', async () => {
    const seen = { connections: 0 };
    const origin = await sseOrigin([], seen);
    const front = await forwarder({ onDown: 'stop' }, resolved(await deadAddress(), 'http'));
    const text = await ask(front.port, connectHead(origin.at));
    expect(text).toContain('502 Bad Gateway');
    expect(text).toContain('onDown is stop');
    expect(seen.connections).toBe(0);
  });

  test('onDown direct: the same request reaches the origin itself', async () => {
    const seen = { connections: 0 };
    const origin = await sseOrigin([], seen);
    const front = await forwarder({ onDown: 'direct' }, resolved(await deadAddress(), 'http'));
    const text = await ask(front.port, `${connectHead(origin.at)}GET / HTTP/1.1\r\n\r\n`);
    expect(text).toContain('200 Connection Established');
    expect(text).toContain('data: 9');
    expect(seen.connections).toBe(1);
  });

  test('a proxy that is UP and refuses this target (403) is not down: onDown direct still never goes around it', async () => {
    const seen = { connections: 0 };
    const origin = await sseOrigin([], seen);
    const proxy = await refusingHttpProxy(403);
    const front = await forwarder({ onDown: 'direct' }, resolved(`http://127.0.0.1:${proxy.at}`, 'http'));
    const text = await ask(front.port, connectHead(origin.at));
    expect(text).toContain('502 Bad Gateway');
    expect(text).toContain('answered 403');
    expect(text).toContain('not sent around it');
    expect(seen.connections).toBe(0);
  });

  test('a SOCKS5 proxy that is up and refuses this target is not down either: no direct fallback', async () => {
    const seen = { connections: 0 };
    const origin = await sseOrigin([], seen);
    const proxy = await socksProxy([], true);
    const front = await forwarder({ onDown: 'direct' }, resolved(`socks5://127.0.0.1:${proxy.at}`, 'socks5'));
    const text = await ask(front.port, connectHead(origin.at));
    expect(text).toContain('502 Bad Gateway');
    expect(text).toContain('could not open the connection');
    expect(seen.connections).toBe(0);
  });

  test('onDown direct still goes direct when the proxy refuses the sign-in (the proxy is unusable, not blocking)', async () => {
    const seen = { connections: 0 };
    const origin = await sseOrigin([], seen);
    const proxy = await httpProxy([], 'never-matches');
    const front = await forwarder({ onDown: 'direct' }, resolved(`http://127.0.0.1:${proxy.at}`, 'http'));
    const text = await ask(front.port, `${connectHead(origin.at)}GET / HTTP/1.1\r\n\r\n`);
    expect(text).toContain('200 Connection Established');
    expect(seen.connections).toBe(1);
  });

  test('a proxy whose secret is missing is down: stop refuses naming the secret, never its value', async () => {
    const origin = await listen(() => undefined);
    const unusable: ProxyResolution = {
      ok: false,
      unusable: {
        name: 'us1',
        scheme: 'http',
        url: 'http://127.0.0.1:1',
        secret: 'PROXY_POOL_US1_PASS',
        why: 'not_configured',
      },
    };
    const front = await forwarder({}, unusable);
    const text = await ask(front.port, connectHead(origin.at));
    expect(text).toContain('PROXY_POOL_US1_PASS');
    expect(text).toContain('nothing leaves this machine');
  });

  test('a proxy that refuses the sign-in is down, not a reason to send the request direct', async () => {
    const seen = { connections: 0 };
    const origin = await sseOrigin([], seen);
    const proxy = await httpProxy([], 'never-matches');
    const front = await forwarder({ onDown: 'stop' }, resolved(`http://127.0.0.1:${proxy.at}`, 'http'));
    const text = await ask(front.port, connectHead(origin.at));
    expect(text).toContain('refused the sign-in');
    expect(seen.connections).toBe(0);
  });
});

describe('MachineForwarder: who may use it', () => {
  test('no sign-in, or the wrong token, is a 407 and nothing is dialled', async () => {
    const seen = { connections: 0 };
    const origin = await sseOrigin([], seen);
    const front = await forwarder({}, undefined);
    expect(await ask(front.port, `CONNECT 127.0.0.1:${origin.at} HTTP/1.1\r\n\r\n`)).toContain('407');
    expect(await ask(front.port, connectHead(origin.at, 'b'.repeat(64)))).toContain('407');
    expect(seen.connections).toBe(0);
  });

  test('it listens on 127.0.0.1 only', async () => {
    const front = await forwarder({}, undefined);
    const probe = await new Promise<string>(resolve => {
      const socket = connect({ host: '127.0.0.1', port: front.port }, () => {
        resolve(socket.remoteAddress ?? '');
        socket.destroy();
      });
    });
    expect(probe).toBe('127.0.0.1');
    // a non-loopback address of this machine is not listening on that port
    const others = Object.values((await import('node:os')).networkInterfaces())
      .flat()
      .filter(one => one !== undefined && !one.internal && one.family === 'IPv4');
    for (const one of others.slice(0, 1)) {
      if (one === undefined) continue;
      const reached = await new Promise<boolean>(resolve => {
        const socket = connect({ host: one.address, port: front.port }, () => {
          socket.destroy();
          resolve(true);
        });
        socket.on('error', () => resolve(false));
      });
      expect(reached).toBe(false);
    }
  });

  test("the daemon's own carrier link is not routed: it connects direct while the forwarder refuses everything", async () => {
    const relay = await listen(socket => socket.on('data', chunk => socket.write(`relay:${chunk}`)));
    const front = await forwarder({ onDown: 'stop' }, undefined);
    const before = { ...process.env };
    // The forwarder routes only what is sent to it: a link dialled by the daemon never touches it, and it sets nothing on the daemon.
    const answer = await new Promise<string>(resolve => {
      const socket = connect({ host: '127.0.0.1', port: relay.at }, () => socket.write('hello'));
      socket.on('data', chunk => {
        socket.destroy();
        resolve(chunk.toString());
      });
    });
    expect(answer).toBe('relay:hello');
    expect(process.env).toEqual(before);
    expect(front.port).not.toBe(relay.at);
  });
});

describe('MachineForwarder: binding a real port', () => {
  const sources = {
    machine: (): MachineSwitch => ({ via: 'off', onDown: 'stop', scope: ['ferrets'] }),
    resolve: async () => undefined,
  };

  test('keeps a free wanted port, falls back to another when it is busy, and close stops listening', async () => {
    const taken = await listen(() => undefined);
    const fallback = await MachineForwarder.start(sources, TOKEN, taken.at);
    closers.push(() => fallback.close());
    expect(fallback.port).not.toBe(taken.at);
    expect(fallback.port).toBeGreaterThan(0);

    const wanted = fallback.port;
    await fallback.close();
    const again = await MachineForwarder.start(sources, TOKEN, wanted);
    closers.push(() => again.close());
    expect(again.port).toBe(wanted);
    const { port } = again;
    await again.close();
    const reached = await new Promise<boolean>(resolve => {
      const socket = connect({ host: '127.0.0.1', port }, () => {
        socket.destroy();
        resolve(true);
      });
      socket.on('error', () => resolve(false));
    });
    expect(reached).toBe(false);
    await expect(MachineForwarder.start(sources, TOKEN, 70_000)).rejects.toBeDefined();
  });
});
