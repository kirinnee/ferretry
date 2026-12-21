import { expect, test } from 'bun:test';
import { publicWeb } from '../../../host/public-web/lib/get.ts';
import type { PublicWebIO, WebReply } from '../../../host/public-web/lib/ports.ts';
import { webLimits } from '../../../host/public-web/lib/policy.ts';
import { fixedClock } from '../../../testing/clock.ts';

const limits = { maxBytes: 1024, maxHeaderBytes: 1024, timeoutMs: 100 };
async function* empty(): AsyncIterable<Uint8Array> {}

function rig(redirect?: string) {
  const resolved: string[] = [];
  const reached: string[] = [];
  let closed = 0;
  const io: PublicWebIO = {
    clock: fixedClock(),
    resolve: async name => {
      resolved.push(name);
      return ['93.184.216.34'];
    },
    exchange: async ({ url }): Promise<WebReply> => {
      reached.push(url.hostname);
      const location = reached.length === 1 ? redirect : undefined;
      return {
        status: location === undefined ? 200 : 302,
        headers: location === undefined ? [] : ['Location', location],
        headerBytes: 64,
        body: empty(),
        close: () => {
          closed++;
        },
      };
    },
    decode: (_encoding, body) => body,
  };
  return { port: publicWeb(io), resolved, reached, closed: () => closed };
}

test('host declarations use the URL parser for case and international names', async () => {
  expect(webLimits({ ...limits, allowedHosts: ['EXAMPLE.com', '例え.テスト'] }).allowedHosts).toEqual([
    'example.com',
    'xn--r8jz45g.xn--zckzah',
  ]);
  const r = rig();
  expect((await r.port.get('https://EXAMPLE.com./', { ...limits, allowedHosts: ['example.com'] })).status).toBe(200);
  expect(r.resolved).toEqual(['example.com']);
});

test.each([
  '1.1.1.1',
  '0x01010101',
  '16843009',
  '[2606:4700::1111]',
  'example.com:443',
  'example.com:444',
  'example.com.',
  'example.com%2e',
  '*.example.com',
  'example.com/path',
  'example.com?query=1',
  'example.com/.',
  'example.com?',
  'example.com#',
  'example.com\\.',
  'user@example.com',
  'example.com#fragment',
  'ex\tample.com',
  '',
  'https://example.com',
  'bad host',
])('an invalid allowed host refuses the call before DNS: %s', async host => {
  const r = rig();
  await expect(r.port.get('https://example.com/', { ...limits, allowedHosts: [host] })).rejects.toThrow(
    'invalid read limits',
  );
  expect(r.resolved).toEqual([]);
  expect(r.reached).toEqual([]);
});

test('at most sixteen declarations, with an explicit empty list refusing everything', async () => {
  expect(
    webLimits({ ...limits, allowedHosts: Array.from({ length: 16 }, (_, n) => `h${n}.example.com`) }).allowedHosts,
  ).toHaveLength(16);
  const r = rig();
  await expect(
    r.port.get('https://example.com/', { ...limits, allowedHosts: Array(17).fill('example.com') }),
  ).rejects.toThrow('invalid read limits');
  await expect(r.port.get('https://example.com/', { ...limits, allowedHosts: [] })).rejects.toThrow('example.com');
  expect(r.resolved).toEqual([]);
});

test('the first host must match exactly, with no suffix or wildcard matching', async () => {
  const r = rig();
  for (const host of ['sub.example.com', 'notexample.com', 'example.com.attacker.test']) {
    await expect(
      r.port.get(`https://${host}/private/path?value=hidden`, { ...limits, allowedHosts: ['example.com'] }),
    ).rejects.toThrow(`Public web ${host}: read refused or failed.`);
  }
  expect(r.resolved).toEqual([]);
  expect(r.reached).toEqual([]);
});

test('an undeclared redirect host is refused before its DNS lookup and names only that host', async () => {
  const r = rig('https://other.example.com/private/path?value=hidden');
  await expect(r.port.get('https://example.com/', { ...limits, allowedHosts: ['example.com'] })).rejects.toThrow(
    'Public web other.example.com: read refused or failed.',
  );
  expect(r.resolved).toEqual(['example.com']);
  expect(r.reached).toEqual(['example.com']);
  expect(r.closed()).toBe(1);
});

test('every explicitly declared redirect host may be read', async () => {
  const r = rig('https://other.example.com/');
  const result = await r.port.get('https://example.com/', {
    ...limits,
    allowedHosts: ['example.com', 'OTHER.example.com'],
  });
  expect(result.status).toBe(200);
  expect(r.resolved).toEqual(['example.com', 'other.example.com']);
  expect(r.closed()).toBe(2);
});

test('absent host declarations retain the existing public-host redirect policy', async () => {
  const r = rig('https://other.example.com/');
  expect((await r.port.get('https://example.com/', limits)).status).toBe(200);
  expect(r.resolved).toEqual(['example.com', 'other.example.com']);
});
