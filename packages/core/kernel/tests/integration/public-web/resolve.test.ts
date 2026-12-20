import { expect, test } from 'bun:test';
import { createSocket } from 'node:dgram';
import {
  dnsAddresses,
  publicWebResolver,
  PUBLIC_WEB_DNS_TIMEOUT_MS,
  PUBLIC_WEB_DNS_GRACE_MS,
} from '../../../host/public-web/adapters/resolve.ts';
import { fixedClock } from '../../../testing/clock.ts';
import { systemClock } from '../../../host/adapters/clock.ts';
import { httpsWebIO } from '../../../host/public-web/adapters/https.ts';

test('keeps every returned address and tolerates AAAA failure when A answered', async () => {
  const clock = fixedClock();
  const resolver = {
    resolve4: async () => ['1.1.1.1'],
    resolve6: async () => ['2606:4700::1111'],
    cancel: () => undefined,
  };
  expect(await dnsAddresses('fixture.example', new AbortController().signal, clock, () => resolver)).toEqual([
    '1.1.1.1',
    '2606:4700::1111',
  ]);
  expect(
    await dnsAddresses('fixture.example', new AbortController().signal, clock, () => ({
      ...resolver,
      resolve6: async () => {
        throw { code: 'ENODATA' };
      },
    })),
  ).toEqual(['1.1.1.1']);
  expect(
    await dnsAddresses('fixture.example', new AbortController().signal, clock, () => ({
      ...resolver,
      resolve6: async () => {
        throw { code: 'ESERVFAIL' };
      },
    })),
  ).toEqual(['1.1.1.1']);
  await expect(
    dnsAddresses('fixture.example', new AbortController().signal, clock, () => ({
      ...resolver,
      resolve4: async () => {
        throw { code: 'ETIMEOUT' };
      },
      resolve6: async () => {
        throw { code: 'ESERVFAIL' };
      },
    })),
  ).rejects.toThrow(/query failed/);
  const aborted = new AbortController();
  aborted.abort();
  await expect(dnsAddresses('fixture.example', aborted.signal, clock, () => resolver)).rejects.toThrow();
  await expect(httpsWebIO(clock).resolve('never.lookup.invalid', aborted.signal)).rejects.toThrow();
  expect(clock.pending()).toBe(0);
});

test('resolver own timeout cancels both pending queries and waits for their rejection before finishing', async () => {
  const clock = fixedClock(),
    pending: ((error: unknown) => void)[] = [];
  let cancelled = 0;
  const query = () => new Promise<string[]>((_, reject) => pending.push(reject));
  const result = dnsAddresses('fixture.example', new AbortController().signal, clock, () => ({
    resolve4: query,
    resolve6: query,
    cancel: () => {
      cancelled++;
      for (const reject of pending) reject({ code: 'ECANCELLED' });
    },
  }));
  const caught = result.catch(error => error);
  await clock.advance(PUBLIC_WEB_DNS_TIMEOUT_MS);
  expect(await caught).toBeInstanceOf(Error);
  expect(cancelled).toBe(1);
  expect(pending).toHaveLength(2);
  expect(clock.pending()).toBe(0);
});

test('the pinned native resolver really cancels outstanding local UDP queries on caller abort', async () => {
  const server = createSocket('udp4');
  await new Promise<void>(resolve => server.bind(0, '127.0.0.1', resolve));
  const resolver = publicWebResolver(),
    controller = new AbortController();
  const seen = new Promise<void>(resolve => server.once('message', () => resolve()));
  try {
    resolver.setServers([`127.0.0.1:${server.address().port}`]);
    const result = dnsAddresses('silent.fixture.example', controller.signal, systemClock(), () => resolver).catch(
      error => error,
    );
    await seen;
    controller.abort();
    expect(await result).toBeInstanceOf(Error);
  } finally {
    resolver.cancel();
    await new Promise<void>(resolve => server.close(resolve));
  }
}, 10_000);

test('silent AAAA is really cancelled 300 ms after A answers, without discarding A', async () => {
  const clock = fixedClock();
  let reject6: (error: unknown) => void = () => undefined,
    cancelled = 0;
  const result = dnsAddresses('fixture.example', new AbortController().signal, clock, () => ({
    resolve4: async () => ['1.1.1.1'],
    resolve6: async () =>
      await new Promise<string[]>((_, reject) => {
        reject6 = reject;
      }),
    cancel: () => {
      cancelled++;
      reject6({ code: 'ECANCELLED' });
    },
  }));
  await Promise.resolve();
  await Promise.resolve();
  await clock.advance(PUBLIC_WEB_DNS_GRACE_MS);
  expect(await result).toEqual(['1.1.1.1']);
  expect(cancelled).toBe(1);
  expect(clock.pending()).toBe(0);
});

test('the native resolver retries a lost A packet and keeps the returned address despite AAAA SERVFAIL', async () => {
  const server = createSocket('udp4');
  await new Promise<void>(resolve => server.bind(0, '127.0.0.1', resolve));
  const resolver = publicWebResolver();
  let attempts = 0;
  server.on('message', (query, peer) => {
    let at = 12;
    while ((query[at] ?? 0) !== 0 && at < query.length) at += 1 + (query[at] ?? 0);
    at++;
    const type = query.readUInt16BE(at),
      question = query.subarray(12, at + 4);
    if (type === 1 && ++attempts === 1) return;
    const header = Buffer.from(query.subarray(0, 12));
    header.writeUInt16BE(type === 1 ? 0x8180 : 0x8182, 2);
    header.writeUInt16BE(type === 1 ? 1 : 0, 6);
    header.writeUInt16BE(0, 8);
    header.writeUInt16BE(0, 10);
    const answer = type === 1 ? Buffer.from([0xc0, 0x0c, 0, 1, 0, 1, 0, 0, 0, 60, 0, 4, 1, 1, 1, 1]) : Buffer.alloc(0);
    server.send(Buffer.concat([header, question, answer]), peer.port, peer.address);
  });
  try {
    resolver.setServers([`127.0.0.1:${server.address().port}`]);
    expect(
      await dnsAddresses('retry.fixture.example', new AbortController().signal, systemClock(), () => resolver),
    ).toEqual(['1.1.1.1']);
    expect(attempts).toBeGreaterThanOrEqual(2);
  } finally {
    resolver.cancel();
    await new Promise<void>(resolve => server.close(resolve));
  }
}, 10_000);
