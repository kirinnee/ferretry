import { describe, expect, test } from 'bun:test';
import { gzipSync } from 'node:zlib';
import { publicWeb } from '../../../host/public-web/lib/get.ts';
import { httpsWebIO } from '../../../host/public-web/adapters/https.ts';
import { publicAddress, sameAddress } from '../../../host/public-web/lib/address.ts';
import { webUrl } from '../../../host/public-web/lib/policy.ts';
import type { PublicWebIO, WebReply } from '../../../host/public-web/lib/ports.ts';
import { fixedClock } from '../../../testing/clock.ts';

const limits = { maxBytes: 1024, maxHeaderBytes: 1024, timeoutMs: 100 };
const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);
async function* chunks(...parts: Uint8Array[]): AsyncIterable<Uint8Array> {
  yield* parts;
}
const reply = (fields: Partial<WebReply> = {}): WebReply => ({
  status: 200,
  headers: ['Content-Type', 'application/json'],
  headerBytes: 64,
  body: chunks(bytes('{"ok":true}')),
  close: () => undefined,
  ...fields,
});
function rig(overrides: Partial<PublicWebIO> = {}) {
  const clock = fixedClock();
  const calls: Parameters<PublicWebIO['exchange']>[0][] = [];
  const io: PublicWebIO = {
    clock,
    resolve: async () => ['93.184.216.34'],
    exchange: async input => {
      calls.push(input);
      return reply();
    },
    decode: httpsWebIO(clock).decode,
    ...overrides,
  };
  return { port: publicWeb(io), io, calls, clock };
}

describe('public web destinations', () => {
  test.each([
    '0.1.2.3',
    '10.0.0.1',
    '127.0.0.2',
    '100.64.1.1',
    '100.127.255.255',
    '169.254.1.1',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.0.1',
    '192.0.0.9',
    '192.0.2.1',
    '192.88.99.1',
    '198.18.0.1',
    '198.19.1.1',
    '198.51.100.1',
    '203.0.113.1',
    '224.0.0.1',
    '255.255.255.255',
    '::',
    '::1',
    'fc00::1',
    'fd00::1',
    'fe80::1',
    'fec0::1',
    'ff02::1',
    '100::1',
    '::ffff:127.0.0.1',
    '::ffff:7f00:1',
    '::ffff:0:a00:1',
    '::7f00:1',
    '64:ff9b::7f00:1',
    '64:ff9b:1::a00:1',
    '2002:7f00:1::',
    '2001::1',
    '2001:2::1',
    '2001:db8::1',
    '3fff::1',
    '4000::1',
    '127.000.0.1',
    '999.0.0.1',
    'bad',
    '1234:::',
    'fe80::1%lo',
  ])('refuses %s', address => expect(publicAddress(address)).toBe(false));
  test.each([
    '1.1.1.1',
    '93.184.216.34',
    '100.128.0.1',
    '172.32.0.1',
    '198.20.0.1',
    '2606:4700::1111',
    '2001:4860:4860::8888',
  ])('permits public unicast %s', address => expect(publicAddress(address)).toBe(true));
  test('compares the actual peer, including ordinary OS mapped IPv4 spellings', () => {
    expect(sameAddress('::ffff:1.1.1.1', '1.1.1.1')).toBe(true);
    expect(sameAddress('2606:4700:0:0:0:0:0:1111', '2606:4700::1111')).toBe(true);
    expect(sameAddress('127.0.0.1', '1.1.1.1')).toBe(false);
    expect(sameAddress(undefined, '1.1.1.1')).toBe(false);
    expect(sameAddress('bad:::', '1.1.1.1')).toBe(false);
  });
  test('normalizes trailing dots and numeric host aliases before judging', async () => {
    expect(webUrl('https://example.com.../').hostname).toBe('example.com');
    for (const host of ['127.1', '0x7f000001', '2130706433', '[::1]', '127.1...', 'localhost', 'x.localhost']) {
      const { port, calls } = rig();
      await expect(port.get(`https://${host}/`, limits)).rejects.toThrow(/refused/);
      expect(calls).toHaveLength(0);
    }
  });
  test('resolves once, refuses mixed public/private answers and never lets connect re-resolve', async () => {
    let resolutions = 0;
    const { port, calls } = rig({ resolve: async () => (++resolutions === 1 ? ['1.1.1.1'] : ['127.0.0.1']) });
    await port.get('https://changing.example/a', limits);
    expect(resolutions).toBe(1);
    expect(calls[0]?.address).toBe('1.1.1.1');
    for (const addresses of [[], ['1.1.1.1', '10.0.0.1'], Array<string>(65).fill('1.1.1.1')]) {
      const mixed = rig({ resolve: async () => addresses });
      await expect(mixed.port.get('https://mixed.example/', limits)).rejects.toThrow(/refused/);
      expect(mixed.calls).toHaveLength(0);
    }
  });
});

test('GET result retains final source but discards cookies and transfer encoding metadata', async () => {
  const { port, calls, clock } = rig({
    exchange: async input => {
      calls.push(input);
      return reply({
        headers: ['Content-Type', 'application/json', 'Set-Cookie', 'test-only=value', 'Content-Encoding', 'identity'],
      });
    },
  });
  const result = await port.get('https://public.example/item.json', { ...limits, accept: 'text/plain' });
  expect(result.url).toBe('https://public.example/item.json');
  expect(result.status).toBe(200);
  expect(new TextDecoder().decode(result.body)).toBe('{"ok":true}');
  expect(result.headers).toEqual({ 'content-type': 'application/json' });
  expect(calls[0]?.accept).toBe('text/plain');
  expect(calls[0]?.signal.aborted).toBe(true);
  expect(clock.pending()).toBe(0);
});

test.each([
  'http://example.com/',
  'https://example.com:444/',
  'https://user:password@example.com/',
  'https://example.com/#fragment',
  'no-url',
  'https://../',
  'x'.repeat(8193),
])('refuses unsafe URL without echoing credentials, path or query', async url => {
  await expect(rig().port.get(url, limits)).rejects.toThrow(/Public web/);
});

test('rejects extra headers/options and malformed limits before any IO', async () => {
  const { port, calls } = rig();
  for (const requested of [
    { ...limits, headers: { Cookie: 'test-only' } },
    { ...limits, accept: 'x\r\nCookie: x' },
    { ...limits, maxBytes: Infinity },
  ])
    await expect(port.get('https://example.com/', requested)).rejects.toThrow(/invalid read limits/);
  expect(calls).toHaveLength(0);
});

test('redirects recheck every address and never downgrade to HTTP or accept credentials', async () => {
  for (const location of [
    'https://127.0.0.1/x',
    'http://example.com/x',
    'https://u:p@example.com/x',
    'https://private.example/x',
  ]) {
    let exchanges = 0;
    const { port } = rig({
      resolve: async name => (name === 'private.example' ? ['10.0.0.1'] : ['1.1.1.1']),
      exchange: async () => {
        exchanges++;
        return reply({ status: 302, headers: ['Location', location] });
      },
    });
    await expect(port.get('https://start.example/', limits)).rejects.toThrow(/Public web/);
    expect(exchanges).toBe(1);
  }
});

test('allows three redirects, resolves once on each hop, closes each reply, then refuses a fourth', async () => {
  for (const count of [3, 4]) {
    let requests = 0,
      resolutions = 0,
      closed = 0;
    const { port } = rig({
      resolve: async () => {
        resolutions++;
        return ['1.1.1.1'];
      },
      exchange: async () =>
        reply({
          status: requests++ < count ? 307 : 200,
          headers: ['Location', '/next'],
          close: () => {
            closed++;
          },
        }),
    });
    if (count === 3) expect((await port.get('https://example.com/', limits)).status).toBe(200);
    else await expect(port.get('https://example.com/', limits)).rejects.toThrow(/refused/);
    expect(requests).toBe(4);
    expect(resolutions).toBe(4);
    expect(closed).toBe(4);
  }
});

test('missing or ambiguous redirect/encoding headers and cumulative header overflow fail closed', async () => {
  for (const fields of [
    { status: 301, headers: [] },
    { status: 302, headers: ['Location', '/a', 'location', '/b'] },
    { headers: ['Content-Encoding', 'gzip', 'content-encoding', 'identity'] },
    { headerBytes: 1025 },
  ])
    await expect(rig({ exchange: async () => reply(fields) }).port.get('https://example.com/', limits)).rejects.toThrow(
      /refused/,
    );
  let requests = 0;
  await expect(
    rig({
      exchange: async () =>
        reply({ status: requests++ === 0 ? 302 : 200, headerBytes: 600, headers: ['Location', '/next'] }),
    }).port.get('https://example.com/', limits),
  ).rejects.toThrow(/refused/);
});

test('meters chunked wire bytes without trusting Content-Length and also bounds decompressed output', async () => {
  for (const fields of [
    { headers: ['Content-Length', '1'], body: chunks(new Uint8Array(600), new Uint8Array(600)) },
    { headers: ['Content-Encoding', 'gzip'], body: chunks(gzipSync(new Uint8Array(100_000))) },
    { headers: ['Content-Encoding', 'unsupported'] },
  ])
    await expect(rig({ exchange: async () => reply(fields) }).port.get('https://example.com/', limits)).rejects.toThrow(
      /refused/,
    );
});

test('the socket plaintext callback shares one total budget across redirect hops', async () => {
  let requests = 0;
  const { port } = rig({
    exchange: async input => {
      requests++;
      input.chargePlaintext(1200);
      return reply({ status: 302, headers: ['Location', '/next'] });
    },
  });
  await expect(port.get('https://example.com/', limits)).rejects.toThrow(/refused/);
  expect(requests).toBe(2); // 2400 HTTP bytes exceed the one 1024+1024 budget.
});

test('one deadline includes stalled DNS, reads and decompression and releases timers', async () => {
  for (const phase of ['dns', 'body', 'decode']) {
    const stalled = new Promise<never>(() => undefined);
    const stalledBody = async function* (): AsyncIterable<Uint8Array> {
      await stalled;
      yield bytes('unused');
    };
    const r = rig({
      ...(phase === 'dns' ? { resolve: async () => await stalled } : {}),
      ...(phase === 'body' ? { exchange: async () => reply({ body: stalledBody() }) } : {}),
      ...(phase === 'decode' ? { decode: () => stalledBody() } : {}),
    });
    const request = r.port.get('https://host.example/private-path?private-query', limits);
    await r.clock.advance(101);
    await expect(request).rejects.toThrow('Public web host.example: read refused or failed.');
    expect(r.clock.pending()).toBe(0);
  }
});

test('DNS/transport/parser failures quote only the hostname and never retain their cause', async () => {
  const { port } = rig({
    resolve: async () => {
      throw new Error('https://u:password@example.com/path?token=private');
    },
  });
  try {
    await port.get('https://example.com/path?token=private', limits);
    throw new Error('expected refusal');
  } catch (error) {
    expect(String(error)).toBe('Error: Public web example.com: read refused or failed.');
    expect((error as Error).cause).toBeUndefined();
  }
});

test.each([false, true])(
  'elapsed time is checked at stream completion, including an empty response (%s)',
  async empty => {
    let now = 0;
    const r = rig({
      exchange: async () =>
        reply({
          body: (async function* () {
            if (!empty) yield bytes('first');
            now = 101;
            if (!empty) yield bytes('second');
          })(),
        }),
    });
    r.io.clock.nowMs = () => now;
    await expect(r.port.get('https://example.com/', limits)).rejects.toThrow(/refused/);
    expect(r.clock.pending()).toBe(0);
  },
);
