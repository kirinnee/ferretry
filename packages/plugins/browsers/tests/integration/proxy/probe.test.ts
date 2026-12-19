import { afterEach, describe, it } from 'bun:test';
import { connect, createServer, type Server, type Socket } from 'node:net';
import should from 'should';
import { wallClock } from '../../support/wall-clock.ts';
import { TunnelProxyProbe } from '../../../daemon/proxy/adapters/probe.ts';
import { proxyEndpoint } from '../../../daemon/proxy/index.ts';

/** Every peer is a loopback fake. The probe's TLS step is swapped for a pass-through: a fake has no certificate. */
const servers: Server[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.close();
});

async function listen(server: Server): Promise<number> {
  servers.push(server);
  return await new Promise(resolve =>
    server.listen(0, '127.0.0.1', () => resolve((server.address() as { port: number }).port)),
  );
}

const plain = new TunnelProxyProbe({ clock: wallClock(), secure: socket => socket, timeoutMs: 1_500 });

async function origin(reply: string): Promise<number> {
  return await listen(createServer(socket => socket.once('data', () => socket.end(reply))));
}

const OK = (ip: string): string => `HTTP/1.0 200 OK\r\nContent-Length: ${ip.length}\r\n\r\n${ip}`;
const BASIC = `Proxy-Authorization: Basic ${Buffer.from('amy:hunter2').toString('base64')}`;

async function httpProxy(originPort: number, seen: string[] = []): Promise<number> {
  return await listen(
    createServer(client =>
      client.once('data', data => {
        const text = data.toString();
        seen.push(text);
        if (!text.includes(BASIC)) return void client.end('HTTP/1.1 407 Proxy Authentication Required\r\n\r\n');
        const upstream = connect(originPort, '127.0.0.1', () => {
          client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
          client.pipe(upstream);
          upstream.pipe(client);
        });
      }),
    ),
  );
}

const through = (port: number, scheme = 'http') => proxyEndpoint(`${scheme}://127.0.0.1:${port}`);
const CREDENTIALS = { username: 'amy', password: 'hunter2' };

const JSON_OK = (body: unknown): string => {
  const text = JSON.stringify(body);
  return `HTTP/1.0 200 OK\r\nContent-Type: application/json\r\nContent-Length: ${text.length}\r\n\r\n${text}`;
};

describe('where the proxy exits, read through it', () => {
  it('reads the country and zone the exit is in, asking the location endpoint through the proxy', async () => {
    const seen: string[] = [];
    const port = await httpProxy(
      await origin(JSON_OK({ ip: '203.0.113.7', country: 'DE', timezone: 'Europe/Berlin' })),
      seen,
    );

    should(await plain.locate({ endpoint: through(port), credentials: CREDENTIALS })).eql({
      country: 'DE',
      timezone: 'Europe/Berlin',
    });
    should(seen[0]).startWith('CONNECT ipinfo.io:443 HTTP/1.1');
  });

  it('says nothing for an answer that is not a country and a zone this host knows, so nothing is guessed', async () => {
    for (const body of [
      { country: 'Germany', timezone: 'Europe/Berlin' },
      { country: 'DE', timezone: 'Not/AZone' },
      { country: 'DE', timezone: 'x; rm -rf /' },
      { country: 'DE' },
      ['DE', 'Europe/Berlin'],
    ]) {
      const port = await httpProxy(await origin(JSON_OK(body)));
      should(await plain.locate({ endpoint: through(port), credentials: CREDENTIALS })).be.undefined();
    }
    const refused = await httpProxy(await origin('HTTP/1.0 429 Too Many Requests\r\n\r\n'));
    should(await plain.locate({ endpoint: through(refused), credentials: CREDENTIALS })).be.undefined();
    should(
      await plain.locate({ endpoint: through(refused), credentials: { username: 'amy', password: 'wrong' } }),
    ).be.undefined();
  });
});

describe('the proxy probe, against loopback fakes', () => {
  it('learns the egress address through an HTTP proxy that wants a sign-in', async () => {
    const seen: string[] = [];
    const port = await httpProxy(await origin(OK('203.0.113.7')), seen);
    should(await plain.run({ endpoint: through(port), credentials: CREDENTIALS })).eql({
      ok: true,
      egressIp: '203.0.113.7',
    });
    should(seen[0]).startWith('CONNECT api64.ipify.org:443 HTTP/1.1');
  });

  it('reads a chunked reply and an IPv6 address', async () => {
    const reply = 'HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\nb\r\n2001:db8::1\r\n0\r\n\r\n';
    const port = await httpProxy(await origin(reply));
    should(await plain.run({ endpoint: through(port), credentials: CREDENTIALS })).eql({
      ok: true,
      egressIp: '2001:db8::1',
    });
  });

  it('reports auth when the proxy answers 407', async () => {
    const port = await httpProxy(await origin(OK('203.0.113.7')));
    should(await plain.run({ endpoint: through(port), credentials: { username: 'amy', password: 'wrong' } })).eql({
      ok: false,
      errorClass: 'auth',
    });
    should(await plain.run({ endpoint: through(port) })).eql({ ok: false, errorClass: 'auth' });
  });

  it('reports connect when nothing listens at the proxy address', async () => {
    const port = await listen(createServer());
    servers.pop()?.close();
    await new Promise(resolve => setTimeout(resolve, 20));
    should(await plain.run({ endpoint: through(port) })).eql({ ok: false, errorClass: 'connect' });
  });

  it('J-0170 reports timeout when the proxy accepts and says nothing (the probe deadline on the kernel clock)', async () => {
    const port = await listen(createServer());
    should(await plain.run({ endpoint: through(port) })).eql({ ok: false, errorClass: 'timeout' });
  });

  it('says nothing about the exit when the proxy accepts and then goes silent, within the same deadline', async () => {
    const quick = new TunnelProxyProbe({ clock: wallClock(), secure: socket => socket, timeoutMs: 200 });
    const silent = await listen(createServer());

    should(await quick.locate({ endpoint: through(silent), credentials: CREDENTIALS })).be.undefined();
  });

  it('reports dns when the proxy host does not resolve', async () => {
    const result = await plain.run({ endpoint: proxyEndpoint('http://nowhere.invalid:8080') });
    should(result.ok).equal(false);
    should(['dns', 'timeout']).containEql((result as { errorClass: string }).errorClass);
  });

  it('reports proxy when the proxy refuses the CONNECT with another status', async () => {
    const port = await listen(
      createServer(client => client.once('data', () => client.end('HTTP/1.1 403 Forbidden\r\n\r\n'))),
    );
    should(await plain.run({ endpoint: through(port) })).eql({ ok: false, errorClass: 'proxy' });
  });

  it('reports other when the endpoint answers with something that is not an address', async () => {
    const port = await httpProxy(await origin('HTTP/1.0 200 OK\r\n\r\nhello'));
    should(await plain.run({ endpoint: through(port), credentials: CREDENTIALS })).eql({
      ok: false,
      errorClass: 'other',
    });
  });

  it('reports tls when the secure step fails', async () => {
    const port = await httpProxy(await origin(OK('203.0.113.7')));
    const failing = new TunnelProxyProbe({
      clock: wallClock(),
      timeoutMs: 1_500,
      secure: (socket: Socket) => {
        queueMicrotask(() =>
          socket.destroy(Object.assign(new Error('bad cert'), { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' })),
        );
        return socket;
      },
    });
    should(await failing.run({ endpoint: through(port), credentials: CREDENTIALS })).eql({
      ok: false,
      errorClass: 'tls',
    });
  });

  it('learns the egress address through a SOCKS5 proxy that signs in with a user name and password', async () => {
    const originPort = await origin(OK('198.51.100.9'));
    const port = await listen(
      createServer(client => {
        client.once('data', () => {
          client.write(Buffer.from([5, 2]));
          client.once('data', auth => {
            const accepted = Buffer.from(auth).subarray(2, 5).toString() === 'amy';
            client.write(Buffer.from([1, accepted ? 0 : 1]));
            if (!accepted) return void client.end();
            client.once('data', () => {
              const upstream = connect(originPort, '127.0.0.1', () => {
                client.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]));
                client.pipe(upstream);
                upstream.pipe(client);
              });
            });
          });
        });
      }),
    );
    should(await plain.run({ endpoint: through(port, 'socks5'), credentials: CREDENTIALS })).eql({
      ok: true,
      egressIp: '198.51.100.9',
    });
    should(await plain.run({ endpoint: through(port, 'socks5'), credentials: { username: 'bob', password: 'x' } })).eql(
      {
        ok: false,
        errorClass: 'auth',
      },
    );
  });

  it('says a SOCKS5 sign-in it cannot send is an auth failure, without dialling out', async () => {
    const port = await listen(createServer(client => client.once('data', () => client.write(Buffer.from([5, 2])))));
    should(await plain.run({ endpoint: through(port, 'socks5'), credentials: { username: '', password: 'x' } })).eql({
      ok: false,
      errorClass: 'auth',
    });
  });

  it('names a SOCKS5 proxy that will not open the connection a proxy failure', async () => {
    const port = await listen(
      createServer(client => {
        client.once('data', () => {
          client.write(Buffer.from([5, 0]));
          client.once('data', () => client.write(Buffer.from([5, 5, 0, 1, 0, 0, 0, 0, 0, 0])));
        });
      }),
    );
    should(await plain.run({ endpoint: through(port, 'socks5') })).eql({ ok: false, errorClass: 'proxy' });
  });
});
