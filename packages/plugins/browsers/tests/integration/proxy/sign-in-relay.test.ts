import { afterEach, describe, it, onTestFinished, spyOn } from 'bun:test';
import { connect, createServer, type Server, type Socket } from 'node:net';
import should from 'should';
import { ProxySignInRelay } from '../../../daemon/proxy/adapters/sign-in-relay.ts';
import { noHolder } from '../../support/listener-prover.ts';

/** Every peer here is a loopback fake: the relay is exercised against sockets, never against a network. */
const servers: Server[] = [];
const relays: ProxySignInRelay[] = [];

async function listen(server: Server): Promise<number> {
  servers.push(server);
  return await new Promise(resolve =>
    server.listen(0, '127.0.0.1', () => resolve((server.address() as { port: number }).port)),
  );
}

async function origin(): Promise<number> {
  return await listen(createServer(socket => socket.on('data', data => socket.write(`echo:${data}`))));
}

const AUTH = `Proxy-Authorization: Basic ${Buffer.from('user:pass').toString('base64')}`;

/** An HTTP proxy that wants `user:pass`, tunnels CONNECT to `originPort` and answers plain requests itself. */
async function httpProxy(originPort: number, requests: string[]): Promise<number> {
  return await listen(
    createServer(client =>
      client.once('data', data => {
        const text = data.toString();
        requests.push(text);
        if (!text.includes(AUTH)) return void client.end('HTTP/1.1 407 Proxy Authentication Required\r\n\r\n');
        if (!text.startsWith('CONNECT')) return void client.end('HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok');
        const upstream = connect(originPort, '127.0.0.1', () => {
          client.write('HTTP/1.1 200 OK\r\n\r\n');
          client.pipe(upstream);
          upstream.pipe(client);
        });
      }),
    ),
  );
}

/** A SOCKS5 proxy that accepts username/password authentication and tunnels every connect to `originPort`. */
async function socksProxy(originPort: number): Promise<number> {
  return await listen(
    createServer(client => {
      let stage = 0;
      client.on('data', (data: Buffer) => {
        if (stage === 0) {
          client.write(Buffer.from([5, 2]));
          stage = 1;
        } else if (stage === 1) {
          const user = data.subarray(2, 2 + (data[1] as number)).toString();
          client.write(Buffer.from([1, user === 'user' ? 0 : 1]));
          stage = 2;
        } else {
          client.removeAllListeners('data');
          const upstream = connect(originPort, '127.0.0.1', () =>
            client.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0])),
          );
          client.pipe(upstream);
          upstream.pipe(client);
        }
      });
    }),
  );
}

async function exchange(relayPort: number, open: string, then: string | undefined): Promise<string> {
  return await new Promise(resolve => {
    const socket = connect(relayPort, '127.0.0.1', () => socket.write(open));
    let received = '';
    let sent = false;
    socket.on('data', data => {
      received += data;
      if (then !== undefined && !sent && received.includes('200')) {
        sent = true;
        socket.write(then);
      }
      if (received.includes('echo:')) socket.destroy();
    });
    socket.on('close', () => resolve(received));
    socket.on('error', () => undefined);
  });
}

async function relay(scheme: 'http' | 'socks5', port: number, password = 'pass'): Promise<ProxySignInRelay> {
  const started = await ProxySignInRelay.start(
    { scheme, host: '127.0.0.1', port },
    { username: 'user', password },
    undefined,
    { holder: noHolder },
  );
  relays.push(started);
  return started;
}

/** Observe real outbound sockets before they connect, so retirement can meet a specific IO continuation. */
function observeOutbound(started: ProxySignInRelay, observe: (socket: Socket, number: number) => void): void {
  const sockets = (started as unknown as { sockets: Set<Socket> }).sockets;
  const add = sockets.add.bind(sockets);
  let number = 0;
  const watching = spyOn(sockets, 'add').mockImplementation(socket => {
    if (socket.connecting) observe(socket, ++number);
    return add(socket);
  });
  onTestFinished(() => watching.mockRestore());
}

afterEach(async () => {
  await Promise.all(relays.splice(0).map(started => started.close()));
  for (const server of servers.splice(0)) server.close();
});

for (const [name, headers] of [
  ['duplicate length', 'Content-Length: 0\r\nContent-Length: 0\r\n'],
  ['transfer encoding', 'Content-Length: 0\r\nTransfer-Encoding: chunked\r\n'],
  ['non-decimal length', 'Content-Length: 1e2\r\n'],
  ['unsafe length', 'Content-Length: 9007199254740992\r\n'],
  ['unframed body', ''],
] as const)
  it(`refuses ${name} before dialing any upstream`, async () => {
    // Arrange
    let attempted = 0;
    const port = await listen(
      createServer(socket => {
        attempted++;
        socket.once('data', () => socket.end('HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n'));
      }),
    );
    const started = await ProxySignInRelay.start({ scheme: 'http', host: '127.0.0.1', port }, undefined, 250, {
      holder: noHolder,
      onDown: 'direct',
    });
    relays.push(started);
    // Act
    const response = await exchange(started.port, `POST http://example.test/ HTTP/1.1\r\n${headers}\r\n`, undefined);
    // Assert
    should(response).containEql('400 Bad Request');
    should(attempted).equal(0);
  });

it('ends an incomplete framed body at its intake deadline even after a final response starts', async () => {
  // Arrange: the upstream starts its response, so its own header deadline no longer closes it.
  const port = await listen(
    createServer(socket =>
      socket.once('data', () => {
        socket.write('HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n');
      }),
    ),
  );
  const started = await ProxySignInRelay.start({ scheme: 'http', host: '127.0.0.1', port }, undefined, 100, {
    holder: noHolder,
    onDown: 'stop',
  });
  relays.push(started);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    // Act
    const response = await Promise.race([
      exchange(started.port, 'POST http://example.test/ HTTP/1.1\r\nContent-Length: 2\r\n\r\na', undefined),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('The incomplete request was not stopped.')), 2000);
      }),
    ]);
    // Assert: completion did not depend on the client or origin voluntarily closing.
    should(response).containEql('200 OK');
  } finally {
    clearTimeout(timer);
  }
});

for (const replay of [false, true])
  it(`sends no target bytes when the client leaves while direct ${replay ? 'replay' : 'first delivery'} connects`, async () => {
    // Arrange: observe the native connect continuation, not a stand-in for the relay's decision.
    let bytes = 0;
    let gone!: () => void;
    const targetGone = new Promise<void>(resolve => {
      gone = resolve;
    });
    const destination = await listen(
      createServer(socket => {
        socket.on('data', data => {
          bytes += data.length;
        });
        socket.once('close', gone);
      }),
    );
    const upstream = createServer(socket =>
      socket.once('data', () => {
        socket.end('HTTP/1.1 407 Proxy Authentication Required\r\n\r\n');
      }),
    );
    const port = await listen(upstream);
    if (!replay) await new Promise<void>(resolve => upstream.close(() => resolve()));
    const started = await ProxySignInRelay.start({ scheme: 'http', host: '127.0.0.1', port }, undefined, undefined, {
      holder: noHolder,
      onDown: 'direct',
    });
    relays.push(started);
    let client!: Socket;
    (started as unknown as { server: Server }).server.prependOnceListener('connection', socket => {
      client = socket;
    });
    let interrupted = false;
    observeOutbound(started, (socket, number) => {
      if (number === 2)
        socket.once('connect', () => {
          interrupted = true;
          client.destroy();
        });
    });
    // Act
    should(await exchange(started.port, `GET http://127.0.0.1:${destination}/ HTTP/1.1\r\n\r\n`, undefined)).equal('');
    await targetGone;
    // Assert
    should(interrupted).be.true();
    should(bytes).equal(0);
  });

for (const direct of [false, true])
  it(`keeps a framed response alive beyond the request deadline (${direct ? 'direct fallback' : 'proxy'})`, async () => {
    // Arrange: headers arrive immediately; the body waits longer than the intake/handshake deadline.
    const destination = await listen(
      createServer(socket =>
        socket.once('data', () => {
          socket.write('HTTP/1.1 200 OK\r\nContent-Length: 4\r\nConnection: close\r\n\r\n');
          const timer = setTimeout(() => socket.end('done'), 650);
          socket.once('close', () => clearTimeout(timer));
        }),
      ),
    );
    const port = direct ? await listen(createServer(socket => socket.destroy())) : destination;
    const started = await ProxySignInRelay.start(
      { scheme: 'http', host: '127.0.0.1', port },
      { username: 'user', password: 'pass' },
      250,
      { holder: noHolder, onDown: 'direct' },
    );
    relays.push(started);
    // Act
    const response = await exchange(started.port, `GET http://127.0.0.1:${destination}/ HTTP/1.1\r\n\r\n`, undefined);
    // Assert
    should(response).endWith('done');
  });

describe('ProxySignInRelay', () => {
  it('destroys a connection accepted just as its relay is retired', async () => {
    const started = await relay('http', await httpProxy(await origin(), []));
    let ending: Promise<void> | undefined;
    const server = (started as unknown as { server: Server }).server;
    server.prependOnceListener('connection', () => {
      ending = started.close();
    });
    should(await exchange(started.port, 'GET http://example.test/ HTTP/1.1\r\n\r\n', undefined)).equal('');
    should(ending).not.be.undefined();
    await ending;
  });

  for (const phase of [
    'plain-connect',
    'tunnel-reply',
    'direct-connect',
    'inherited-plain-connect',
    'inherited-plain-reply',
  ] as const)
    it(`drops a relay retired at ${phase}, before its awaiting continuation resumes`, async () => {
      let originBytes = 0;
      const destination = await listen(
        createServer(socket =>
          socket.on('data', bytes => {
            originBytes += bytes.length;
          }),
        ),
      );
      const proxy = await listen(
        createServer(socket =>
          socket.once('data', () => {
            socket.end(
              phase === 'direct-connect'
                ? 'HTTP/1.1 407 Proxy Authentication Required\r\n\r\n'
                : 'HTTP/1.1 200 Connection Established\r\n\r\n',
            );
          }),
        ),
      );
      const started = await ProxySignInRelay.start(
        { scheme: 'http', host: '127.0.0.1', port: proxy },
        { username: 'user', password: 'pass' },
        undefined,
        {
          holder: noHolder,
          ...(phase === 'direct-connect' || phase.startsWith('inherited-plain') ? { onDown: 'direct' as const } : {}),
        },
      );
      relays.push(started);
      let ending: Promise<void> | undefined;
      const retire = (): void => {
        ending = started.close();
      };
      observeOutbound(started, (socket, number) => {
        if (phase === 'tunnel-reply' || phase === 'inherited-plain-reply') socket.once('data', retire);
        else if (number === (phase === 'direct-connect' ? 2 : 1)) socket.once('connect', retire);
      });
      const request =
        phase === 'plain-connect' || phase.startsWith('inherited-plain')
          ? `GET http://127.0.0.1:${destination}/ HTTP/1.1\r\n\r\n`
          : `CONNECT 127.0.0.1:${destination} HTTP/1.1\r\n\r\n`;
      should(await exchange(started.port, request, undefined)).equal('');
      should(ending).not.be.undefined();
      await ending;
      should((started as unknown as { credentials: unknown }).credentials).be.undefined();
      should(originBytes).equal(0);
    });

  it('reports an unreachable destination when the permitted direct fallback also fails', async () => {
    const closed = createServer();
    const destination = await listen(closed);
    await new Promise<void>(resolve => closed.close(() => resolve()));
    const proxy = await listen(createServer(socket => socket.once('data', () => socket.destroy())));
    const started = await ProxySignInRelay.start(
      { scheme: 'http', host: '127.0.0.1', port: proxy },
      undefined,
      undefined,
      { holder: noHolder, onDown: 'direct' },
    );
    relays.push(started);
    should(await exchange(started.port, `CONNECT 127.0.0.1:${destination} HTTP/1.1\r\n\r\n`, undefined)).containEql(
      `${destination} could not be reached`,
    );
  });

  it('uses the host policy per connection: proxy recovery, authentication failure, destination refusal and stop', async () => {
    let mode: 'up' | 'down' | 'auth' | 'refuse' = 'down';
    let direct = 0;
    const originHeads: string[] = [];
    const destination = await listen(
      createServer(socket =>
        socket.once('data', data => {
          direct += 1;
          originHeads.push(String(data));
          socket.end('HTTP/1.1 200 OK\r\nContent-Length: 6\r\n\r\ndirect');
        }),
      ),
    );
    const proxy = await listen(
      createServer(socket =>
        socket.once('data', () => {
          if (mode === 'down') return socket.destroy();
          if (mode === 'auth') return socket.end('HTTP/1.1 407 Proxy Authentication Required\r\n\r\n');
          if (mode === 'refuse') return socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
          socket.end('HTTP/1.1 200 OK\r\nContent-Length: 5\r\n\r\nproxy');
        }),
      ),
    );
    const start = async (onDown: 'stop' | 'direct') => {
      const relay = await ProxySignInRelay.start(
        { scheme: 'http', host: '127.0.0.1', port: proxy },
        { username: 'user', password: 'pass' },
        undefined,
        { holder: noHolder, onDown },
      );
      relays.push(relay);
      return relay;
    };
    const running = await start('direct');
    const request = (relay = running) =>
      exchange(
        relay.port,
        `GET http://127.0.0.1:${destination}/a HTTP/1.1\r\nHost: local\r\nProxy-Authorization: Basic planted\r\n\r\n`,
        undefined,
      );
    should(await request()).endWith('direct');
    should(direct).equal(1);
    mode = 'up';
    should(await request()).endWith('proxy');
    should(direct).equal(1);
    mode = 'auth';
    should(await request()).endWith('direct');
    should(direct).equal(2);
    should(originHeads.join('\n').toLowerCase()).not.containEql('proxy-authorization');
    mode = 'refuse';
    should(await request()).containEql('403 Forbidden');
    should(direct).equal(2);
    mode = 'down';
    should(await request(await start('stop'))).containEql('onDown is stop');
    should(direct).equal(2);
  });

  it('refuses a SOCKS sign-in that cannot be encoded before sending its authentication', async () => {
    // Arrange: a real proxy socket selects password authentication, but the held password is empty.
    let authenticationBytes = 0;
    const proxy = await listen(
      createServer(socket =>
        socket.once('data', () => {
          socket.write(Buffer.from([5, 2]));
          socket.on('data', data => {
            authenticationBytes += data.length;
          });
        }),
      ),
    );
    const started = await relay('socks5', proxy, '');
    // Act
    const response = await exchange(started.port, 'CONNECT destination.test:443 HTTP/1.1\r\n\r\n', undefined);
    // Assert
    should(response).containEql('username or password is empty');
    should(authenticationBytes).equal(0);
  });

  it('treats a SOCKS authentication refusal as proxy failure and a ruleset refusal as a destination refusal', async () => {
    const destination = await origin();
    const authProxy = await listen(
      createServer(socket => {
        let step = 0;
        socket.on('data', () => {
          socket.write(step++ === 0 ? Buffer.from([5, 2]) : Buffer.from([1, 1]));
        });
      }),
    );
    const auth = await ProxySignInRelay.start(
      { scheme: 'socks5', host: '127.0.0.1', port: authProxy },
      { username: 'user', password: 'pass' },
      undefined,
      { holder: noHolder, onDown: 'direct' },
    );
    relays.push(auth);
    should(await exchange(auth.port, `CONNECT 127.0.0.1:${destination} HTTP/1.1\r\n\r\n`, 'hello')).endWith(
      'echo:hello',
    );
    const refusedProxy = await listen(
      createServer(socket => {
        let step = 0;
        socket.on('data', () => {
          socket.write(step++ === 0 ? Buffer.from([5, 0]) : Buffer.from([5, 2, 0, 1, 0, 0, 0, 0, 0, 0]));
        });
      }),
    );
    const refused = await ProxySignInRelay.start(
      { scheme: 'socks5', host: '127.0.0.1', port: refusedProxy },
      undefined,
      undefined,
      { holder: noHolder, onDown: 'direct' },
    );
    relays.push(refused);
    should(await exchange(refused.port, `CONNECT 127.0.0.1:${destination} HTTP/1.1\r\n\r\n`, undefined)).containEql(
      'not sent around it',
    );
  });
  it('retiring a relay closes an in-flight handshake and drops the held sign-in immediately', async () => {
    const reached = Promise.withResolvers<void>();
    const proxy = await listen(createServer(socket => socket.once('data', () => reached.resolve())));
    const started = await ProxySignInRelay.start(
      { scheme: 'http', host: '127.0.0.1', port: proxy },
      { username: 'user', password: 'pass' },
      undefined,
      { holder: noHolder },
    );
    relays.push(started);
    const request = exchange(started.port, 'CONNECT example.test:443 HTTP/1.1\r\nHost: x\r\n\r\n', undefined);
    await reached.promise;
    await started.close();
    await request;
    should((started as unknown as { credentials: unknown }).credentials).be.undefined();
    await started.close();
  });
  it('should tunnel a CONNECT through an HTTP proxy that wants a sign-in', async () => {
    const proxy = await httpProxy(await origin(), []);
    const started = await relay('http', proxy);
    const reply = await exchange(started.port, 'CONNECT 127.0.0.1:9 HTTP/1.1\r\nHost: x\r\n\r\n', 'hello');
    should(reply).startWith('HTTP/1.1 200 Connection Established');
    should(reply).endWith('echo:hello');
  });

  it('should listen on the port it is told to, and on a free one when it is not', async () => {
    const proxy = await httpProxy(await origin(), []);
    const held = createServer();
    const wanted = await listen(held);
    await new Promise<void>(resolve => held.close(() => resolve()));
    const fixed = await ProxySignInRelay.start(
      { scheme: 'http', host: '127.0.0.1', port: proxy },
      { username: 'user', password: 'pass' },
      undefined,
      { port: wanted, holder: noHolder },
    );
    relays.push(fixed);
    const free = await relay('http', proxy);
    should(fixed.port).equal(wanted);
    should(free.port).not.equal(wanted);
  });

  it('should forward a plain request with its own sign-in and without the one Chrome sent', async () => {
    const requests: string[] = [];
    const proxy = await httpProxy(await origin(), requests);
    const started = await relay('http', proxy);
    const reply = await exchange(
      started.port,
      'GET http://example.test/a HTTP/1.1\r\nHost: example.test\r\nProxy-Authorization: Basic Zm9vOmJhcg==\r\n\r\n',
      undefined,
    );
    should(reply).endWith('ok');
    should(requests[0]).startWith('GET http://example.test/a HTTP/1.1');
    should(requests[0]).containEql(AUTH);
    should(requests[0]).not.containEql('Zm9vOmJhcg==');
  });

  it('should answer a bad gateway naming the refused sign-in when the proxy says 407', async () => {
    const proxy = await httpProxy(await origin(), []);
    const started = await relay('http', proxy, 'wrong');
    const reply = await exchange(started.port, 'CONNECT 127.0.0.1:9 HTTP/1.1\r\nHost: x\r\n\r\n', undefined);
    should(reply).startWith('HTTP/1.1 502');
    should(reply).containEql('refused the username and password');
  });

  it('should tunnel a CONNECT through a SOCKS5 proxy with username and password', async () => {
    const proxy = await socksProxy(await origin());
    const started = await relay('socks5', proxy);
    const reply = await exchange(started.port, 'CONNECT example.test:443 HTTP/1.1\r\nHost: x\r\n\r\n', 'hello');
    should(reply).endWith('echo:hello');
  });

  it('should say the proxy could not be reached, without a credential in the sentence', async () => {
    const started = await relay('http', 1);
    const reply = await exchange(started.port, 'CONNECT example.test:443 HTTP/1.1\r\nHost: x\r\n\r\n', undefined);
    should(reply).startWith('HTTP/1.1 502');
    should(reply).containEql('could not be reached');
    should(reply).not.containEql('pass');
  });

  it('should refuse a request it cannot read', async () => {
    const started = await relay('http', 1);
    const reply = await exchange(started.port, 'NOT A REQUEST\r\n\r\n', undefined);
    should(reply).startWith('HTTP/1.1 400');
  });

  it('should say the proxy could not be reached when a plain request cannot dial it', async () => {
    const started = await relay('http', 1);
    const reply = await exchange(
      started.port,
      'GET http://example.test/a HTTP/1.1\r\nHost: example.test\r\n\r\n',
      undefined,
    );
    should(reply).startWith('HTTP/1.1 502');
    should(reply).containEql('could not be reached');
  });

  it('preserves an origin 407 through SOCKS instead of retrying directly', async () => {
    // Arrange: SOCKS has already authenticated; the HTTP response belongs to the target.
    let requests = 0;
    const destination = await listen(
      createServer(socket =>
        socket.once('data', () => {
          requests++;
          socket.end('HTTP/1.1 407 Origin Response\r\nContent-Length: 0\r\n\r\n');
        }),
      ),
    );
    const started = await ProxySignInRelay.start(
      { scheme: 'socks5', host: '127.0.0.1', port: await socksProxy(destination) },
      { username: 'user', password: 'pass' },
      undefined,
      { holder: noHolder, onDown: 'direct' },
    );
    relays.push(started);
    // Act
    const response = await exchange(started.port, `GET http://127.0.0.1:${destination}/ HTTP/1.1\r\n\r\n`, undefined);
    // Assert
    should(response).containEql('407 Origin Response');
    should(requests).equal(1);
  });

  it('should forward a plain request through a SOCKS5 proxy', async () => {
    const destination = await listen(
      createServer(socket =>
        socket.once('data', data => {
          const body = `echo:${data}`;
          socket.end(
            `HTTP/1.1 200 OK\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`,
          );
        }),
      ),
    );
    const proxy = await socksProxy(destination);
    const started = await relay('socks5', proxy);
    const reply = await exchange(
      started.port,
      'GET http://example.test/a HTTP/1.1\r\nHost: example.test\r\n\r\n',
      undefined,
    );
    should(reply).containEql('echo:GET /a HTTP/1.1');
  });

  it('should name the status a proxy answered when it is neither a sign-in nor a tunnel', async () => {
    const proxy = await listen(
      createServer(client => client.once('data', () => client.end('HTTP/1.1 403 Forbidden\r\n\r\n'))),
    );
    const started = await relay('http', proxy);
    const reply = await exchange(started.port, 'CONNECT example.test:443 HTTP/1.1\r\nHost: x\r\n\r\n', undefined);
    should(reply).startWith('HTTP/1.1 502');
    should(reply).containEql('answered 403');
  });

  it('should say the proxy could not be reached when it resets the connection mid-handshake', async () => {
    const proxy = await listen(createServer(client => client.once('data', () => client.resetAndDestroy())));
    const started = await relay('http', proxy);
    const reply = await exchange(started.port, 'CONNECT example.test:443 HTTP/1.1\r\nHost: x\r\n\r\n', undefined);
    should(reply).startWith('HTTP/1.1 502');
    should(reply).containEql('could not be reached');
  });

  it('should give up on an HTTPS proxy that never completes its handshake', async () => {
    const held: Socket[] = [];
    const silent = await listen(createServer(socket => held.push(socket)));
    onTestFinished(() => {
      for (const socket of held) socket.destroy();
    });
    const started = await ProxySignInRelay.start(
      { scheme: 'https', host: '127.0.0.1', port: silent },
      { username: 'user', password: 'pass' },
      50,
      { holder: noHolder },
    );
    relays.push(started);
    const reply = await exchange(started.port, 'CONNECT example.test:443 HTTP/1.1\r\nHost: x\r\n\r\n', undefined);
    should(reply).startWith('HTTP/1.1 502');
    should(reply).containEql('could not be reached');
  });

  describe('on a port it is given', () => {
    const UPSTREAM = { scheme: 'http', host: '127.0.0.1', port: 1 } as const;
    const CREDENTIALS = { username: 'user', password: 'pass' };

    it('should refuse a port somebody already holds, naming the port and its holder', async () => {
      // Arrange: a program of this test's own takes the port first.
      const taken = await listen(createServer());

      // Act
      const started = ProxySignInRelay.start(UPSTREAM, CREDENTIALS, 50, { port: taken, holder: async () => 1_002 });

      // Assert
      await should(started).be.rejectedWith(
        `port ${String(taken)} is held by another program (uid 1002), not this browser — someone may be squatting it; pick another port base or free it`,
      );
    });

    it('should name the holder the injected holder reports', async () => {
      // Arrange
      const taken = await listen(createServer());
      const holder = process.platform === 'linux' ? ` \\(uid ${String(process.getuid?.())}\\)` : '';

      // Act
      const started = ProxySignInRelay.start(UPSTREAM, CREDENTIALS, 50, {
        port: taken,
        holder: async () => process.getuid?.(),
      });

      // Assert
      await should(started).be.rejectedWith(
        new RegExp(`^port ${String(taken)} is held by another program${holder}, not this browser`, 'u'),
      );
    });

    it('should pass on a bind failure that is not a taken port', async () => {
      // Arrange / Act
      const failure = await ProxySignInRelay.start(UPSTREAM, CREDENTIALS, 50, { port: 70_000, holder: noHolder }).then(
        () => undefined,
        (error: unknown) => error,
      );

      // Assert
      should(failure).be.instanceOf(RangeError);
    });
  });
});

/** Forward-only fixture: accepts ordinary HTTP and explicitly refuses CONNECT to that destination. */
async function forwardOnlyProxy(requests: string[]): Promise<number> {
  return await listen(
    createServer(socket =>
      socket.once('data', data => {
        const text = String(data);
        requests.push(text);
        if (text.startsWith('CONNECT ')) return socket.end('HTTP/1.1 405 Method Not Allowed\r\n\r\n');
        if (!text.startsWith('GET http://') || !text.includes(AUTH))
          return socket.end('HTTP/1.1 407 Proxy Authentication Required\r\n\r\n');
        socket.end('HTTP/1.1 200 OK\r\nContent-Length: 9\r\n\r\nforwarded');
      }),
    ),
  );
}

for (const onDown of ['stop', 'direct'] as const)
  it(`inherited HTTP retains absolute form through a proxy that forbids CONNECT (${onDown})`, async () => {
    const requests: string[] = [];
    const port = await forwardOnlyProxy(requests);
    const running = await ProxySignInRelay.start(
      { scheme: 'http', host: '127.0.0.1', port },
      { username: 'user', password: 'pass' },
      undefined,
      { holder: noHolder, onDown },
    );
    relays.push(running);
    should(
      await exchange(
        running.port,
        'GET http://example.test/a?q=1 HTTP/1.1\r\nHost: example.test\r\nProxy-Authorization: Basic planted\r\n\r\n',
        undefined,
      ),
    ).endWith('forwarded');
    should(requests).have.length(1);
    should(requests[0]).startWith('GET http://example.test/a?q=1 HTTP/1.1');
    should(requests[0]).containEql(AUTH);
    should(requests[0]).not.containEql('planted');
  });

it('an inherited anonymous HTTP proxy receives absolute form without a sign-in', async () => {
  const requests: string[] = [];
  const port = await listen(
    createServer(socket =>
      socket.once('data', data => {
        requests.push(String(data));
        socket.end('HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok');
      }),
    ),
  );
  const running = await ProxySignInRelay.start({ scheme: 'http', host: '127.0.0.1', port }, undefined, undefined, {
    holder: noHolder,
    onDown: 'stop',
  });
  relays.push(running);
  should(
    await exchange(running.port, 'GET http://example.test/ HTTP/1.1\r\nHost: example.test\r\n\r\n', undefined),
  ).endWith('ok');
  should(requests[0]).startWith('GET http://example.test/');
  should(requests[0]?.toLowerCase()).not.containEql('proxy-authorization');
});

for (const size of [5, 32 * 1024])
  it(`an authentication failure ${size <= 16384 ? 'replays a complete small' : 'refuses an incomplete large'} streaming HTTP request`, async () => {
    const reached = Promise.withResolvers<void>();
    let body = '';
    let originRequests = 0;
    const destination = await listen(
      createServer(socket =>
        socket.on('data', data => {
          originRequests += 1;
          body += String(data);
          if (body.endsWith('hello')) socket.end('HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok');
        }),
      ),
    );
    const port = await listen(
      createServer(socket => {
        let first = true;
        socket.on('data', () => {
          if (first) {
            first = false;
            reached.resolve();
          } else socket.end('HTTP/1.1 407 Proxy Authentication Required\r\n\r\n');
        });
      }),
    );
    const running = await ProxySignInRelay.start(
      { scheme: 'http', host: '127.0.0.1', port },
      { username: 'user', password: 'pass' },
      undefined,
      { holder: noHolder, onDown: 'direct' },
    );
    relays.push(running);
    const client = connect(running.port, '127.0.0.1', () =>
      client.write(`POST http://127.0.0.1:${destination}/ HTTP/1.1\r\nHost: local\r\nContent-Length: ${size}\r\n\r\n`),
    );
    let reply = '';
    const done = new Promise<void>(resolve => {
      client.on('data', data => {
        reply += String(data);
      });
      client.on('close', () => resolve());
      client.on('error', () => undefined);
    });
    await reached.promise;
    client.write(size === 5 ? 'hello' : 'x'.repeat(size));
    await done;
    if (size === 5) {
      should(reply).endWith('ok');
      should(body).endWith('hello');
      should(body.toLowerCase()).not.containEql('proxy-authorization');
    } else {
      should(reply).containEql('no partial request was sent directly');
      should(originRequests).equal(0);
    }
  });

for (const onDown of ['stop', 'direct'] as const)
  it(`an invalid plain HTTP proxy response follows the ${onDown} connection policy`, async () => {
    const received: string[] = [];
    const destination = await listen(
      createServer(socket =>
        socket.once('data', data => {
          received.push(String(data));
          socket.end('HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok');
        }),
      ),
    );
    const proxy = await listen(createServer(socket => socket.once('data', () => socket.end('x'.repeat(20 * 1024)))));
    const running = await ProxySignInRelay.start(
      { scheme: 'http', host: '127.0.0.1', port: proxy },
      { username: 'user', password: 'pass' },
      undefined,
      { holder: noHolder, onDown },
    );
    relays.push(running);
    const reply = await exchange(
      running.port,
      `GET http://127.0.0.1:${destination}/ HTTP/1.1\r\nHost: local\r\n\r\n`,
      undefined,
    );
    if (onDown === 'stop') {
      should(reply).containEql('the browser proxy did not answer with HTTP');
      should(received).deepEqual([]);
    } else {
      should(reply).endWith('ok');
      should(received).have.length(1);
      should(received[0]).startWith('GET / HTTP/1.1\r\n');
      should(received[0]?.toLowerCase()).not.containEql('proxy-authorization');
    }
  });

it('a proxy connection failure preserves the first delivery of a large plain HTTP POST', async () => {
  const payload = 'x'.repeat(128 * 1024);
  let requests = 0;
  let received = '';
  const destination = await listen(
    createServer(socket => {
      requests += 1;
      socket.on('data', data => {
        received += String(data);
        const end = received.indexOf('\r\n\r\n');
        if (end >= 0 && received.length - end - 4 === payload.length)
          socket.end('HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok');
      });
    }),
  );
  const unavailable = createServer();
  const proxy = await listen(unavailable);
  await new Promise<void>(resolve => unavailable.close(() => resolve()));
  const running = await ProxySignInRelay.start(
    { scheme: 'http', host: '127.0.0.1', port: proxy },
    { username: 'user', password: 'pass' },
    undefined,
    { holder: noHolder, onDown: 'direct' },
  );
  relays.push(running);
  should(
    await exchange(
      running.port,
      `POST http://127.0.0.1:${destination}/upload HTTP/1.1\r\nHost: local\r\nContent-Length: ${payload.length}\r\n\r\n${payload}`,
      undefined,
    ),
  ).endWith('ok');
  should(requests).equal(1);
  should(received).startWith('POST /upload HTTP/1.1\r\n');
  should(received.slice(received.indexOf('\r\n\r\n') + 4)).equal(payload);
  should(received.toLowerCase()).not.containEql('proxy-authorization');
});

it('an ambiguous plain HTTP POST failure never repeats an application request directly', async () => {
  let direct = 0;
  const destination = await listen(
    createServer(socket => {
      direct += 1;
      socket.end('HTTP/1.1 200 OK\r\n\r\n');
    }),
  );
  const port = await listen(createServer(socket => socket.once('data', () => socket.destroy())));
  const running = await ProxySignInRelay.start(
    { scheme: 'http', host: '127.0.0.1', port },
    { username: 'user', password: 'pass' },
    undefined,
    { holder: noHolder, onDown: 'direct' },
  );
  relays.push(running);
  should(
    await exchange(
      running.port,
      `POST http://127.0.0.1:${destination}/ HTTP/1.1\r\nHost: local\r\nContent-Length: 0\r\n\r\n`,
      undefined,
    ),
  ).containEql('it was not repeated directly');
  should(direct).equal(0);
});

for (const onDown of ['stop', 'direct'] as const)
  it(`classifies a final 407 after 100 Continue using ${onDown}`, async () => {
    // Arrange
    const received: string[] = [];
    const destination = await listen(
      createServer(socket =>
        socket.once('data', data => {
          received.push(String(data));
          socket.end('HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok');
        }),
      ),
    );
    const port = await listen(
      createServer(socket =>
        socket.once('data', () => {
          socket.end(
            'HTTP/1.1 100 Continue\r\n\r\nHTTP/1.1 407 Proxy Authentication Required\r\nContent-Length: 0\r\n\r\n',
          );
        }),
      ),
    );
    const running = await ProxySignInRelay.start(
      { scheme: 'http', host: '127.0.0.1', port },
      { username: 'user', password: 'pass' },
      undefined,
      { holder: noHolder, onDown },
    );
    relays.push(running);
    // Act
    const actual = await exchange(
      running.port,
      `GET http://127.0.0.1:${destination}/ HTTP/1.1\r\nHost: local\r\nProxy-Authorization: ${AUTH}\r\n\r\n`,
      undefined,
    );
    // Assert
    should(actual).containEql('100 Continue');
    if (onDown === 'stop') {
      should(actual).containEql('502 Bad Gateway');
      should(received).eql([]);
    } else {
      should(actual).endWith('ok');
      should(received).have.length(1);
      should(received[0]?.toLowerCase()).not.containEql('proxy-authorization');
      should(received[0]).containEql('Connection: close');
    }
  });

it('never sends extra unframed bytes on a direct fallback', async () => {
  // Arrange
  const received: string[] = [];
  const destination = await listen(createServer(socket => socket.on('data', data => received.push(String(data)))));
  const port = await listen(
    createServer(socket => socket.once('data', () => socket.end('HTTP/1.1 407 Refused\r\n\r\n'))),
  );
  const running = await ProxySignInRelay.start({ scheme: 'http', host: '127.0.0.1', port }, undefined, undefined, {
    holder: noHolder,
    onDown: 'direct',
  });
  relays.push(running);
  // Act
  await exchange(
    running.port,
    `GET http://127.0.0.1:${destination}/ HTTP/1.1\r\nHost: local\r\n\r\nextra bytes`,
    undefined,
  );
  // Assert
  should(received).eql([]);
});

for (const malformed of [
  'Bad Name: value',
  'Proxy-Authorization : copied',
  'Name: a\u0000b',
  'Name: a\u0001b',
  'Name:\tvalue',
  'Name: a\u007fb',
])
  it(`rejects ${JSON.stringify(malformed)} through the production relay before any upstream request`, async () => {
    // Arrange
    const requests: string[] = [];
    const upstream = await httpProxy(await origin(), requests);
    const subject = await relay('http', upstream);
    // Act
    const response = await exchange(
      subject.port,
      `GET http://example.test/ HTTP/1.1\r\nHost: example.test\r\n${malformed}\r\n\r\n`,
      undefined,
    );
    // Assert
    response.should.startWith('HTTP/1.1 400');
    requests.should.have.length(0);
  });
