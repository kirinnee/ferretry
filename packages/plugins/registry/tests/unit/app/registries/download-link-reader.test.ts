import { expect, test } from 'bun:test';
import { DownloadLinkTab, pendingDownloadAfterPair } from '../../../../app/lib/download-link-tab.ts';
import { defaultDownloadStore, downloadLinkNetwork } from '../../../../app/lib/download-link-network.ts';
import { browserLinkToken, openBrowserLink } from '../../../../app/lib/link-envelope.ts';
import { linkWorld, LINK_AT } from '../../../support/worker/links.ts';
import { relayCrypto, stubbedCrypto } from '../../../support/worker/identities.ts';
import { linkFetchToken, sealLinkEnvelope } from '../../../../worker/src/lib/link-bundle.ts';
import { type RegistryLinkSeed, RegistryLinkOpenedSchema } from '../../../../contract/wire/index.ts';

async function fixture() {
  const w = await linkWorld();
  const seed: RegistryLinkSeed = {
    bundleId: w.secrets.bundleId,
    key: 'A'.repeat(43),
    publisher: w.link.publisher,
    storeOrigin: 'https://links.example.test',
  };
  const sealed = await sealLinkEnvelope(relayCrypto, seed.key, seed.bundleId, 1, w.text);
  if (!sealed.ok) throw Error('fake envelope failed');
  return { w, seed, bytes: sealed.value };
}

test('a definite store refusal preserves the seed and honors Retry-After before a body can be read', async () => {
  const { seed } = await fixture();
  let consumed = 0;
  const network = downloadLinkNetwork(
    async () => new Response('', { status: 429, headers: { 'retry-after': '17' } }),
    relayCrypto,
  );
  await expect(network.open(seed, 'https://links.example.test', () => consumed++)).rejects.toThrow(
    'The link has not been used. Try again in 17 seconds.',
  );
  expect(consumed).toBe(0);
});

test('a 503 keeps the seed but never claims that the link is unused', async () => {
  const { seed } = await fixture();
  let consumed = 0;
  const network = downloadLinkNetwork(
    async () => new Response('', { status: 503, headers: { 'retry-after': '5' } }),
    relayCrypto,
  );
  await expect(network.open(seed, 'https://links.example.test', () => consumed++)).rejects.toThrow(
    /^The link store did not answer\. Try again in 5 seconds\.$/u,
  );
  expect(consumed).toBe(0);
});

test('browser opens the existing Worker envelope with exactly its derived token and pinned signer', async () => {
  const { w, seed, bytes } = await fixture();
  const token = await linkFetchToken(relayCrypto, seed.key, seed.bundleId);
  if (token === null) throw Error('fake seed failed');
  expect(await browserLinkToken(relayCrypto, seed)).toBe(token);
  expect(await openBrowserLink(relayCrypto, seed, bytes, Date.parse(LINK_AT))).toEqual(w.bundle);
  await expect(
    openBrowserLink(relayCrypto, { ...seed, key: 'B'.repeat(43) }, bytes, Date.parse(LINK_AT)),
  ).rejects.toThrow('could not be verified');
  await expect(
    openBrowserLink(relayCrypto, { ...seed, publisher: `fy_daemon_${'B'.repeat(43)}` }, bytes, Date.parse(LINK_AT)),
  ).rejects.toThrow('could not be verified');
  const changed = bytes.slice();
  changed[changed.length - 1] = (changed.at(-1) ?? 0) ^ 1;
  await expect(openBrowserLink(relayCrypto, seed, changed, Date.parse(LINK_AT))).rejects.toThrow(
    'could not be verified',
  );
  await expect(openBrowserLink(relayCrypto, seed, new Uint8Array(3), 0)).rejects.toThrow('could not be verified');
  const newer = bytes.slice();
  newer[3] = 50;
  await expect(openBrowserLink(relayCrypto, seed, newer, 0)).rejects.toThrow('newer Ferretry');
  const bad = bytes.slice();
  bad[0] = 0;
  await expect(openBrowserLink(relayCrypto, seed, bad, 0)).rejects.toThrow('could not be verified');
  const zero = bytes.slice();
  zero.fill(0, 4, 8);
  await expect(openBrowserLink(relayCrypto, seed, zero, 0)).rejects.toThrow('could not be verified');
  await expect(browserLinkToken(relayCrypto, { ...seed, key: 'invalid' })).rejects.toThrow('could not be verified');
});

test('the browser names and pins the HTTPS store, omits credentials/referrers, refuses redirects and bounds reads', async () => {
  const { seed, bytes } = await fixture();
  const calls: { url: string; init: RequestInit }[] = [];
  let spent = 0;
  const network = downloadLinkNetwork(
    async (url, init) => {
      calls.push({ url, init });
      return url.endsWith('/peek')
        ? Response.json({ version: 1, kind: 'one-time' })
        : new Response(new Uint8Array(bytes).buffer);
    },
    relayCrypto,
    () => Date.parse(LINK_AT),
  );
  expect(await network.peek(seed, 'https://links.example.test')).toEqual({ version: 1, kind: 'one-time' });
  await network.open(seed, 'https://links.example.test', () => spent++);
  expect(spent).toBe(1);
  for (const { url, init } of calls) {
    expect(url).not.toContain(seed.key);
    expect(init).toMatchObject({
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      cache: 'no-store',
      redirect: 'error',
      method: 'POST',
    });
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(JSON.parse(String(init.body))).toEqual({ token: await browserLinkToken(relayCrypto, seed) });
  }
  await expect(network.peek(seed, 'https://another.example.test')).rejects.toThrow('store changed');
  await expect(
    network.peek({ ...seed, storeOrigin: 'http://links.example.test' }, 'http://links.example.test'),
  ).rejects.toThrow('store changed');
  expect(calls).toHaveLength(2);
});

test('gone is one sentence; offline, unsupported metadata and oversize/incomplete responses are distinct', async () => {
  const { seed } = await fixture();
  for (const status of [410, 503, 429]) {
    const network = downloadLinkNetwork(async () => new Response('', { status }), relayCrypto);
    await expect(network.peek(seed, 'https://links.example.test')).rejects.toThrow(
      status === 410
        ? 'This link no longer works. It ended or was already used. Ask for a new one.'
        : 'Try again in 60 seconds',
    );
  }
  const offline = downloadLinkNetwork(async () => {
    throw Error('internal address must never be shown');
  }, relayCrypto);
  await expect(offline.peek(seed, 'https://links.example.test')).rejects.toThrow('could not be reached');
  for (const body of ['not JSON', JSON.stringify({ version: 9, kind: 'public' })])
    await expect(
      downloadLinkNetwork(async () => new Response(body), relayCrypto).peek(seed, 'https://links.example.test'),
    ).rejects.toThrow('newer Ferretry');
  for (const response of [
    new Response('x', { headers: { 'content-length': '9000' } }),
    new Response('a'.repeat(5000)),
    new Response(null),
  ])
    await expect(
      downloadLinkNetwork(async () => response, relayCrypto).peek(seed, 'https://links.example.test'),
    ).rejects.toThrow(/too large|incomplete/);
});

test('tab storage changes from expiring seed to opaque machine/id only, and a reload never recovers content or credentials', async () => {
  const { w, seed } = await fixture();
  const data = new Map<string, string>();
  let now = Date.parse(LINK_AT);
  const storage = {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
    removeItem: (key: string) => {
      data.delete(key);
    },
  };
  const tab = new DownloadLinkTab(storage, () => now);
  expect(tab.read()).toBeUndefined();
  tab.seed(seed);
  tab.pairing(0);
  expect(new DownloadLinkTab(storage, () => now).read()).toMatchObject({ state: 'seed', seed, pairingFrom: 0 });
  tab.pairing();
  expect(tab.read()).not.toHaveProperty('pairingFrom');
  const opened = RegistryLinkOpenedSchema.parse({
    openedId: `cip_${'A'.repeat(22)}`,
    expiresAt: new Date(now + 600_000).toISOString(),
    provenance: {
      source: 'link',
      publisher: w.link.publisher,
      publisherName: w.link.publisherName,
      linkId: w.link.linkId,
      itemId: w.item.itemId,
      kind: 'skill',
      name: w.item.name,
      version: 3,
      digest: w.link.item.digest,
    },
    summary: w.item.summary,
    kind: 'one-time',
  });
  tab.opened('alpha', opened);
  expect(new DownloadLinkTab(storage, () => now).read()).toMatchObject({
    state: 'opened',
    openedId: opened.openedId,
    daemon: 'alpha',
  });
  const persisted = [...data.values()].join('');
  for (const forbidden of [seed.key, seed.bundleId, w.item.name, w.link.linkId])
    expect(persisted).not.toContain(forbidden);
  now += 600_001;
  expect(tab.read()).toBeUndefined();
  expect(data.size).toBe(0);
  storage.setItem('fy.registry.download-link', '{bad');
  expect(new DownloadLinkTab(storage, () => now).read()).toBeUndefined();
  tab.pairing();
});

test('the browser envelope reader refuses malformed framing, padding, UTF-8, schema and noncanonical content', async () => {
  const { seed, bytes, w } = await fixture();
  const plain = (text: string, buckets = 1): Uint8Array => {
    const body = new TextEncoder().encode(text);
    const value = new Uint8Array(16_384 * buckets);
    new DataView(value.buffer).setUint32(0, body.length, false);
    value.set(body, 4);
    return value;
  };
  const canonical = plain(w.text);
  const padded = canonical.slice();
  padded[padded.length - 1] = 1;
  const tooLong = canonical.slice();
  new DataView(tooLong.buffer).setUint32(0, tooLong.length + 10, false);
  const invalidUtf8 = plain('x');
  invalidUtf8[4] = 255;
  for (const value of [
    new Uint8Array(),
    new Uint8Array(1),
    new Uint8Array(16_384),
    plain('x', 2),
    padded,
    tooLong,
    invalidUtf8,
    plain('invalid JSON'),
    plain('{}'),
    plain(` ${w.text}`),
  ]) {
    await expect(
      openBrowserLink(stubbedCrypto({ open: async () => value }), seed, bytes, Date.parse(LINK_AT)),
    ).rejects.toThrow('could not be verified');
  }
  await expect(openBrowserLink(relayCrypto, seed, new Uint8Array(3 * 1024 * 1024 + 1), 0)).rejects.toThrow(
    'could not be verified',
  );
});

test('the production network wrapper uses only the configured directory when no custom host is named', async () => {
  const { seed } = await fixture();
  const { storeOrigin: _storeOrigin, ...hosted } = seed;
  const originalFetch = globalThis.fetch;
  try {
    Reflect.deleteProperty(globalThis, '__FY_RELAY_DIRECTORY__');
    expect(defaultDownloadStore()).toBeUndefined();
    for (const unavailable of ['off', '', 'not an address', 'http://hosted.example.test']) {
      Reflect.set(globalThis, '__FY_RELAY_DIRECTORY__', unavailable);
      expect(defaultDownloadStore()).toBeUndefined();
    }
    Reflect.deleteProperty(globalThis, '__FY_RELAY_DIRECTORY__');
    await expect(
      downloadLinkNetwork(async () => {
        throw Error('must not dial');
      }, relayCrypto).peek(hosted, 'https://links.example.test'),
    ).rejects.toThrow('store changed');
    Reflect.set(globalThis, '__FY_RELAY_DIRECTORY__', 'https://hosted.example.test');
    let reached = '';
    globalThis.fetch = (async (url: string | URL | Request) => {
      reached = String(url);
      return Response.json({ version: 1, kind: 'public' });
    }) as typeof globalThis.fetch;
    expect(defaultDownloadStore()).toBe('https://hosted.example.test');
    expect(await downloadLinkNetwork().peek(hosted, 'https://hosted.example.test')).toEqual({
      version: 1,
      kind: 'public',
    });
    expect(reached.startsWith('https://hosted.example.test/v1/links/')).toBe(true);
  } finally {
    globalThis.fetch = originalFetch;
    Reflect.deleteProperty(globalThis, '__FY_RELAY_DIRECTORY__');
  }
});

test('storage failures remain memory-only, and expiry actually drops the tab seed and notifies its screen', async () => {
  const { seed } = await fixture();
  const denied = new DownloadLinkTab({
    getItem: () => {
      throw Error('denied');
    },
    setItem: () => {
      throw Error('denied');
    },
    removeItem: () => {
      throw Error('denied');
    },
  });
  denied.seed(seed);
  expect(denied.read()?.state).toBe('seed');
  denied.clear();
  expect(denied.read()).toBeUndefined();
  let expire: (() => void) | undefined;
  let notices = 0;
  const tab = new DownloadLinkTab(
    undefined,
    () => 1000,
    (delay, run) => {
      expect(delay).toBe(600_000);
      expire = run;
      return () => {};
    },
  );
  const unsubscribe = tab.subscribe(() => notices++);
  tab.seed(seed);
  expect(expire).toBeDefined();
  expire?.();
  expect(tab.read()).toBeUndefined();
  expect(notices).toBe(2);
  unsubscribe();
});

test('pairing returns the held seed only after the first-passkey screen has finished and reached machine home', async () => {
  const { seed } = await fixture();
  const tab = new DownloadLinkTab(undefined);
  tab.seed(seed);
  tab.pairing(0);
  const held = tab.read();
  expect(pendingDownloadAfterPair(held, 1, false)).toBe(false);
  expect(pendingDownloadAfterPair(held, 0, true)).toBe(false);
  expect(pendingDownloadAfterPair(held, 1, true)).toBe(true);
  tab.pairing();
  expect(pendingDownloadAfterPair(tab.read(), 1, true)).toBe(false);
  expect(pendingDownloadAfterPair(undefined, 1, true)).toBe(false);
});
