import { describe, expect, test } from 'bun:test';
import { MCP_REGISTRY_OFFERS_SHOWN, McpRegistryOffersSchema, type McpRegistryOffers } from '../../contract/index.ts';
import { McpRegistryList } from '../../daemon/lib/list.ts';
import { mcpRegistryPageUrl } from '../../daemon/lib/api.ts';
import { answer, harness, server } from './support.ts';

const signal = new AbortController().signal;

describe('what the MCP Registry offers, read once before it is added', () => {
  test('reads ONE small page of the official list and names its servers and their version', async () => {
    const h = harness();
    h.added = false;
    h.replies = [answer([server('io.github.acme/weather', '1.2.0'), server('com.example/pdf', '2.1.0')], 'cursor-2')];
    const list = new McpRegistryList(h.deps);

    const offers = await list.offers(signal);

    expect(offers).toEqual({
      state: 'read',
      offers: [
        { name: 'io.github.acme/weather', version: '1.2.0' },
        { name: 'com.example/pdf', version: '2.1.0' },
      ],
      more: true,
    });
    expect(McpRegistryOffersSchema.safeParse(offers).success).toBe(true);
    // one request, the small page, the newest version only, from the official host and no other address
    expect(h.urls).toHaveLength(1);
    const url = new URL(h.urls[0] ?? '');
    expect(url.host).toBe('registry.modelcontextprotocol.io');
    expect(url.searchParams.get('limit')).toBe(String(MCP_REGISTRY_OFFERS_SHOWN));
    expect(url.searchParams.get('version')).toBe('latest');
    expect(url.searchParams.get('cursor')).toBeNull();
    // and nothing is kept, saved or counted: the list is still off
    expect(h.saved).toEqual([]);
    expect(await list.status()).toEqual({ added: false, state: 'off', rows: 0 });
  });

  test('leaves out a server that is gone, one with a hidden character in its name, and says there is no more on the last page', async () => {
    const h = harness();
    h.replies = [
      answer([
        server('a/old', '1.0.0', 'deprecated'),
        server('a/sneaky\u202Ename', '1.0.0'),
        server('a/fine', '3.0.0'),
        server('a/no-version', ''),
      ]),
    ];
    const offers = await new McpRegistryList(h.deps).offers(signal);
    expect(offers).toEqual({
      state: 'read',
      offers: [{ name: 'a/fine', version: '3.0.0' }, { name: 'a/no-version' }],
      more: false,
    });
  });

  test('never names more than it shows', async () => {
    const h = harness();
    h.replies = [
      answer(
        Array.from({ length: 30 }, (_, n) => server(`a/s${String(n)}`)),
        'next',
      ),
    ];
    const offers = (await new McpRegistryList(h.deps).offers(signal)) as Extract<McpRegistryOffers, { state: 'read' }>;
    expect(offers.offers).toHaveLength(MCP_REGISTRY_OFFERS_SHOWN);
    expect(offers.more).toBe(true);
  });

  test.each([
    ['cannot be reached', new Error('offline')],
    ['answers an error', new Response('no', { status: 500 })],
    ['answers something else', Response.json({ nope: true })],
  ])(
    'says plainly that it is unavailable when the registry %s, and the real read is not slowed',
    async (_name, reply) => {
      const h = harness();
      h.replies = [reply, answer([server('a/one')])];
      const list = new McpRegistryList(h.deps);

      const offers = await list.offers(signal);

      expect(offers.state).toBe('unavailable');
      expect(McpRegistryOffersSchema.safeParse(offers).success).toBe(true);
      // a failed look is not a failed read: the list shows no failure and the next real read goes ahead at once
      h.added = true;
      expect(await list.status()).toMatchObject({ state: 'reading' });
      const page = await list.page(undefined, signal);
      expect(page.entries.map(entry => entry.name)).toEqual(['a/one']);
    },
  );

  test('asks nothing while the registry has asked to be left alone', async () => {
    const h = harness();
    h.replies = [new Response('slow down', { status: 429, headers: { 'retry-after': '600' } })];
    const list = new McpRegistryList(h.deps);
    await list.page(undefined, signal).catch(() => undefined);
    const before = h.urls.length;
    const offers = await list.offers(signal);
    expect(offers.state).toBe('unavailable');
    expect(h.urls).toHaveLength(before);
  });
});

test('the offers address is the official list asking for a small first page', () => {
  expect(mcpRegistryPageUrl({ limit: 7 })).toContain('limit=7');
  expect(mcpRegistryPageUrl({})).toContain('limit=100');
});
