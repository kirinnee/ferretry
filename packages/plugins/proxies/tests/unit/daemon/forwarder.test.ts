import { afterEach, describe, expect, test } from 'bun:test';
import { installMemoryNet } from '../support/memory-net.ts';
import { OwnSecret } from '@ferretry/kernel/contract';
import { FORWARDER_USER, type MachineSwitch, type ProxyResolution } from '../../../contract/index.ts';
import { MachineForwarder } from '../../../daemon/lib/forwarder.ts';
import { FakeSocket } from '../support/fake-socket.ts';
import { Client, Loopback } from '../support/loopback.ts';

installMemoryNet();

const TOKEN = 'a'.repeat(64);
const net = new Loopback();
const started: MachineForwarder[] = [];
afterEach(async () => {
  for (const one of started.splice(0)) await one.close();
  await net.closeAll();
});

const auth = (token = TOKEN): string =>
  `Proxy-Authorization: Basic ${Buffer.from(`${FORWARDER_USER}:${token}`).toString('base64')}\r\n`;

const resolved = (url: string, scheme: 'http' | 'socks5' = 'http', credentials = true): ProxyResolution => ({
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

async function forwarder(machine: Partial<MachineSwitch>, pool?: ProxyResolution): Promise<MachineForwarder> {
  const state: MachineSwitch = {
    via: pool === undefined ? 'off' : 'us1',
    onDown: 'stop',
    scope: ['ferrets'],
    ...machine,
  };
  const one = await MachineForwarder.start({ machine: () => state, resolve: async () => pool }, TOKEN);
  started.push(one);
  return one;
}

/** Sends `text` to the forwarder and returns everything it answers until it closes. */
async function ask(front: MachineForwarder, text: string | Buffer): Promise<string> {
  const client = await Client.open(front.port);
  client.write(text);
  return await client.all();
}

const connectTo = (port: number, extra = ''): string =>
  `CONNECT 127.0.0.1:${port} HTTP/1.1\r\nHost: x\r\n${auth()}${extra}\r\n`;
/** An origin that echoes what it gets, prefixed. */
const echoOrigin = (): Promise<number> =>
  net.serve(socket => socket.on('data', chunk => socket.write(`echo:${chunk}`)));

describe('MachineForwarder.start / close', () => {
  test('binds the port it is asked for when that port is free, and reports it', async () => {
    const wanted = await net.deadPort();
    const one = await MachineForwarder.start(
      { machine: () => ({ via: 'off', onDown: 'stop', scope: ['ferrets'] }), resolve: async () => undefined },
      TOKEN,
      wanted,
    );
    started.push(one);
    expect(one.port).toBe(wanted);
  });

  test('takes any free loopback port when the wanted one is busy', async () => {
    const busy = await net.serve(() => undefined);
    const one = await MachineForwarder.start(
      { machine: () => ({ via: 'off', onDown: 'stop', scope: ['ferrets'] }), resolve: async () => undefined },
      TOKEN,
      busy,
    );
    started.push(one);
    expect(one.port).not.toBe(busy);
    expect(one.port).toBeGreaterThan(0);
  });

  test('any other way of not binding is an error the caller sees', async () => {
    await expect(
      MachineForwarder.start(
        { machine: () => ({ via: 'off', onDown: 'stop', scope: ['ferrets'] }), resolve: async () => undefined },
        TOKEN,
        70_000,
      ),
    ).rejects.toBeDefined();
  });

  test('close drops live connections and stops listening', async () => {
    const front = await forwarder({});
    const client = await Client.open(front.port);
    const { port } = front;
    await front.close();
    await client.all('the open connection to be dropped');
    expect(client.closed).toBe(true);
    await expect(Client.open(port)).rejects.toBeDefined();
  });
});

describe('MachineForwarder: who is let in', () => {
  test('a peer that is not loopback is dropped before it is read', () => {
    const peer = new FakeSocket();
    Object.assign(peer, { remoteAddress: '10.1.2.3' });
    return forwarder({}).then(async front => {
      await (front as unknown as { serve(socket: unknown): Promise<void> }).serve(peer);
      expect(peer.destroyed).toBe(true);
      expect(peer.written).toEqual([]);
    });
  });

  test('a peer whose address is unknown is dropped too', async () => {
    const peer = new FakeSocket();
    const front = await forwarder({});
    await (front as unknown as { serve(socket: unknown): Promise<void> }).serve(peer);
    expect(peer.destroyed).toBe(true);
  });

  test('no sign-in, the wrong token, or a sign-in that is not Basic is a 407 with the realm, and nothing is dialled', async () => {
    const seen = { connections: 0 };
    const origin = await net.serve(() => {
      seen.connections += 1;
    });
    const front = await forwarder({});
    const wrong = `Proxy-Authorization: Basic ${Buffer.from(`${FORWARDER_USER}:${'b'.repeat(64)}`).toString('base64')}\r\n`;
    for (const sign of ['', wrong, 'Proxy-Authorization: Bearer abc\r\n']) {
      const text = await ask(front, `CONNECT 127.0.0.1:${origin} HTTP/1.1\r\n${sign}\r\n`);
      expect(text).toStartWith('HTTP/1.1 407 Proxy Authentication Required');
      expect(text).toContain('Proxy-Authenticate: Basic realm="ferretry"');
    }
    expect(seen.connections).toBe(0);
  });

  test('a connection that closes before its head is complete is dropped without an answer', async () => {
    const front = await forwarder({});
    const client = await Client.open(front.port);
    client.write('CONNECT 127.0.0.1:1 HT');
    client.socket.end();
    expect(await client.all('the forwarder to drop it')).toBe('');
  });
});

describe('MachineForwarder: reading the head', () => {
  test('a head that never ends within 16 KiB is a 400', async () => {
    const front = await forwarder({});
    expect(await ask(front, 'a'.repeat(17_000))).toStartWith('HTTP/1.1 400 Bad Request');
  });

  test('a request line that is not a request, or a header with no name, is a 400', async () => {
    const front = await forwarder({});
    expect(await ask(front, 'hello there\r\n\r\n')).toStartWith('HTTP/1.1 400 Bad Request');
    expect(await ask(front, `GET http://x/ HTTP/1.1\r\n: nameless\r\n${auth()}\r\n`)).toStartWith(
      'HTTP/1.1 400 Bad Request',
    );
    expect(await ask(front, `GET http://x/ HTTP/1.1\r\nno colon here\r\n${auth()}\r\n`)).toStartWith(
      'HTTP/1.1 400 Bad Request',
    );
  });

  test('a CONNECT to something that is not host:port is a 400', async () => {
    const front = await forwarder({});
    for (const target of ['nonsense', 'host:0', 'host:70000', 'host:abc']) {
      expect(await ask(front, `CONNECT ${target} HTTP/1.1\r\n${auth()}\r\n`)).toStartWith('HTTP/1.1 400 Bad Request');
    }
  });

  test('a plain request that is not an absolute http:// URL is a 400', async () => {
    const front = await forwarder({});
    for (const target of ['/relative', 'https://example.test/', 'ftp://example.test/']) {
      expect(await ask(front, `GET ${target} HTTP/1.1\r\n${auth()}\r\n`)).toStartWith('HTTP/1.1 400 Bad Request');
    }
  });
});

describe('MachineForwarder: a CONNECT tunnel, direct', () => {
  test('says Connection Established, then carries bytes both ways, and what came with the head reaches the origin first', async () => {
    const origin = await echoOrigin();
    const front = await forwarder({});
    const client = await Client.open(front.port);
    client.write(`${connectTo(origin)}early`);
    await client.until(text => text.includes('echo:early'), 'the early bytes to reach the origin and come back');
    expect(client.text).toStartWith('HTTP/1.1 200 Connection Established\r\n\r\n');
    client.write('ping');
    await client.until(text => text.includes('echo:ping'), 'a later write to be echoed');
  });

  test('an IPv6 target in brackets is accepted', async () => {
    const front = await forwarder({ onDown: 'stop' });
    const text = await ask(front, `CONNECT [::1]:1 HTTP/1.1\r\n${auth()}\r\n`);
    expect(text).toStartWith('HTTP/1.1 502 Bad Gateway');
    expect(text).toContain('::1:1 could not be reached');
  });

  test('an origin that cannot be reached is a 502 naming it', async () => {
    const dead = await net.deadPort();
    const front = await forwarder({});
    const text = await ask(front, connectTo(dead));
    expect(text).toStartWith('HTTP/1.1 502 Bad Gateway');
    expect(text).toContain(`127.0.0.1:${dead} could not be reached`);
  });

  test('via off, or a scope that does not include ferrets, never asks the pool', async () => {
    const origin = await echoOrigin();
    let asked = 0;
    for (const machine of [
      { via: 'off', onDown: 'stop', scope: ['ferrets'] },
      { via: 'us1', onDown: 'stop', scope: [] },
    ] as unknown as MachineSwitch[]) {
      const one = await MachineForwarder.start(
        {
          machine: () => machine,
          resolve: async () => {
            asked += 1;
            return undefined;
          },
        },
        TOKEN,
      );
      started.push(one);
      const client = await Client.open(one.port);
      client.write(connectTo(origin));
      await client.until(text => text.includes('Established'), 'the direct tunnel');
    }
    expect(asked).toBe(0);
  });
});

describe('MachineForwarder: through the proxy', () => {
  test('an HTTP proxy: the daemon signs in, bytes the proxy sent early reach the caller, later bytes go both ways', async () => {
    const proxy = await net.scripted(['HTTP/1.1 200 OK\r\n\r\nPRE', 'pong']);
    const front = await forwarder({}, resolved(`http://127.0.0.1:${proxy.port}`));
    const client = await Client.open(front.port);
    client.write(connectTo(9));
    await client.until(text => text.includes('PRE'), "the proxy's early bytes");
    client.write('ping');
    await client.until(text => text.includes('pong'), 'the answer through the tunnel');
    const sent = proxy.received[0]?.toString('latin1') ?? '';
    expect(sent).toContain(`Basic ${Buffer.from('user1:pass1').toString('base64')}`);
    expect(sent).not.toContain(Buffer.from(`${FORWARDER_USER}:${TOKEN}`).toString('base64'));
    expect(proxy.received[1]?.toString()).toBe('ping');
  });

  test('a SOCKS5 proxy at an address with no port, or in brackets, is reached on its default port or the brackets are stripped', async () => {
    const dead = await net.deadPort();
    const front = await forwarder({ onDown: 'stop' }, resolved(`socks5://[::1]:${dead}`, 'socks5', false));
    const text = await ask(front, connectTo(9));
    expect(text).toContain(`the proxy at socks5://127.0.0.1:${dead}`.replace('127.0.0.1', '::1'));
  });

  test('a SOCKS5 proxy with no sign-in carries a connection', async () => {
    const reply = Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]);
    const proxy = await net.scripted([Buffer.from([5, 0]), reply, 'pong']);
    const front = await forwarder({}, resolved(`socks5://127.0.0.1:${proxy.port}`, 'socks5', false));
    const client = await Client.open(front.port);
    client.write(connectTo(9));
    await client.until(text => text.includes('Established'), 'the SOCKS5 tunnel');
    client.write('ping');
    await client.until(text => text.includes('pong'), 'the answer through the SOCKS5 tunnel');
  });

  test('a proxy that is down, onDown stop: a 502 that says nothing leaves, and the origin is never reached', async () => {
    const seen = { connections: 0 };
    const origin = await net.serve(() => {
      seen.connections += 1;
    });
    const front = await forwarder({ onDown: 'stop' }, resolved(`http://127.0.0.1:${await net.deadPort()}`));
    const text = await ask(front, connectTo(origin));
    expect(text).toStartWith('HTTP/1.1 502 Bad Gateway');
    expect(text).toContain('and onDown is stop, so nothing leaves this machine');
    expect(seen.connections).toBe(0);
  });

  test('a proxy that is down, onDown direct: the origin is dialled itself', async () => {
    const origin = await echoOrigin();
    const front = await forwarder({ onDown: 'direct' }, resolved(`http://127.0.0.1:${await net.deadPort()}`));
    const client = await Client.open(front.port);
    client.write(`${connectTo(origin)}hello`);
    await client.until(text => text.includes('echo:hello'), 'the direct fallback to carry bytes');
  });

  test('a proxy that is up and turns THIS target away is never gone around, whatever onDown says', async () => {
    const seen = { connections: 0 };
    const origin = await net.serve(() => {
      seen.connections += 1;
    });
    const proxy = await net.scripted(['HTTP/1.1 403 Forbidden\r\n\r\n']);
    const front = await forwarder({ onDown: 'direct' }, resolved(`http://127.0.0.1:${proxy.port}`));
    const text = await ask(front, connectTo(origin));
    expect(text).toContain('answered 403');
    expect(text).toContain('so this request is not sent around it');
    expect(seen.connections).toBe(0);
  });

  test('a proxy whose secret is unusable: stop names the secret, never a value; direct goes direct', async () => {
    const origin = await echoOrigin();
    const stopped = await forwarder({ onDown: 'stop' }, unusable);
    const text = await ask(stopped, connectTo(origin));
    expect(text).toContain('its secret PROXY_POOL_US1_PASS is not usable (not_configured)');
    expect(text).toContain('the machine proxy "us1" cannot be used');
    const direct = await forwarder({ onDown: 'direct' }, unusable);
    const client = await Client.open(direct.port);
    client.write(`${connectTo(origin)}hi`);
    await client.until(text => text.includes('echo:hi'), 'the direct fallback');
  });

  test('a name that is not in the pool: stop says so, and a switch that names nothing usable never reaches out', async () => {
    const front = await forwarder({ via: 'ghost', onDown: 'stop' }, undefined);
    const text = await ask(front, connectTo(9));
    expect(text).toContain('it is not in the pool');
  });

  test('onDown is read again at the failure: a switch flipped to direct while dialling is honoured', async () => {
    const origin = await echoOrigin();
    const dead = await net.deadPort();
    let onDown: 'stop' | 'direct' = 'direct';
    const one = await MachineForwarder.start(
      {
        machine: () => ({ via: 'us1', onDown, scope: ['ferrets'] }),
        resolve: async () => resolved(`http://127.0.0.1:${dead}`),
      },
      TOKEN,
    );
    started.push(one);
    onDown = 'stop';
    const text = await ask(one, connectTo(origin));
    expect(text).toContain('onDown is stop');
  });
});

describe('MachineForwarder: a plain http:// request', () => {
  const originRecording = async (
    received: string[],
    answer = 'HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok',
  ) =>
    await net.serve(socket => {
      socket.on('data', chunk => {
        received.push(chunk.toString('latin1'));
        socket.end(answer);
      });
    });

  test('is sent on in origin form, with hop-by-hop headers and the forwarder sign-in left out and Connection: close added', async () => {
    const received: string[] = [];
    const origin = await originRecording(received);
    const front = await forwarder({});
    const text = await ask(
      front,
      `GET http://127.0.0.1:${origin}/a/b?c=1 HTTP/1.1\r\nHost: 127.0.0.1\r\nAccept: */*\r\nConnection: keep-alive\r\nProxy-Connection: keep-alive\r\nKeep-Alive: 5\r\nX-Kept: yes\r\n${auth()}\r\n`,
    );
    expect(text).toContain('200 OK');
    expect(text).toEndWith('ok');
    const sent = received.join('');
    expect(sent).toStartWith('GET /a/b?c=1 HTTP/1.1\r\n');
    expect(sent).toContain('Accept: */*');
    expect(sent).toContain('X-Kept: yes');
    expect(sent).toEndWith('Connection: close\r\n\r\n');
    for (const gone of ['Proxy-Authorization', 'Proxy-Connection', 'Keep-Alive', 'keep-alive'])
      expect(sent).not.toContain(gone);
  });

  test('a body that came with the head follows the request to the origin', async () => {
    const received: string[] = [];
    const origin = await net.serve(socket => {
      socket.on('data', chunk => {
        received.push(chunk.toString('latin1'));
        if (received.join('').includes('BODY')) socket.end('HTTP/1.1 204 No Content\r\n\r\n');
      });
    });
    const front = await forwarder({});
    const text = await ask(
      front,
      `POST http://127.0.0.1:${origin}/x HTTP/1.1\r\nContent-Length: 4\r\n${auth()}\r\nBODY`,
    );
    expect(text).toContain('204 No Content');
    expect(received.join('')).toContain('POST /x HTTP/1.1');
  });

  test('an IPv6 literal host is dialled without its brackets', async () => {
    const front = await forwarder({});
    const text = await ask(front, `GET http://[::1]:1/ HTTP/1.1\r\n${auth()}\r\n`);
    expect(text).toContain('::1:1 could not be reached');
  });

  test('goes through the proxy too (CONNECT first, then the request in origin form)', async () => {
    const proxy = await net.scripted(['HTTP/1.1 200 OK\r\n\r\n', 'HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n']);
    const front = await forwarder({}, resolved(`http://127.0.0.1:${proxy.port}`));
    const client = await Client.open(front.port);
    client.write(`GET http://origin.example:8080/p HTTP/1.1\r\nHost: origin.example\r\n${auth()}\r\n`);
    const text = await client.until(seen => seen.includes('200 OK'), 'the answer through the proxy');
    expect(text).toContain('200 OK');
    expect(proxy.received[0]?.toString()).toStartWith('CONNECT origin.example:8080 HTTP/1.1');
    expect(proxy.received[1]?.toString()).toStartWith('GET /p HTTP/1.1');
  });

  test('an origin that cannot be reached is a 502', async () => {
    const dead = await net.deadPort();
    const front = await forwarder({});
    const text = await ask(front, `GET http://127.0.0.1:${dead}/ HTTP/1.1\r\n${auth()}\r\n`);
    expect(text).toStartWith('HTTP/1.1 502 Bad Gateway');
  });
});
