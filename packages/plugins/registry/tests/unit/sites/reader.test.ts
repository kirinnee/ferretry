import { describe, expect, test } from 'bun:test';
import { siteAddress } from '../../../daemon/lib/sites/address.ts';
import { readSiteEntry, readSitePage, SiteReadFailed } from '../../../daemon/lib/sites/reader.ts';
import { fakeWeb, LIST_URL, page, serverLine } from './support.ts';

const OFFICIAL = 'io.modelcontextprotocol.registry/official';
const site = await siteAddress('https://market.example.org');

const failure = async (work: Promise<unknown>) => ((await work.catch((error: unknown) => error)) as Error).message;

describe('reading one page of a site', () => {
  test('asks only the guarded reader, for the one file, from the site host only', async () => {
    const { web, asked } = fakeWeb({ [LIST_URL]: page([serverLine('io.example/weather')]) });
    const read = await readSitePage(web, site, undefined);
    expect(read.entries).toEqual([
      {
        key: 'io.example/weather',
        kind: 'mcp',
        name: 'io.example/weather',
        summary: 'about io.example/weather',
        version: '1.0.0',
      },
    ]);
    expect(asked).toHaveLength(1);
    expect(asked[0]?.url).toBe(LIST_URL);
    expect(asked[0]?.limits).toMatchObject({
      allowedHosts: ['market.example.org'],
      maxBytes: 2 * 1024 * 1024,
      accept: 'application/json',
    });
  });
  test('a cursor is a value asked at the same file, never an address', async () => {
    const hostile = 'https://evil.example/x?y=1';
    const url = `${LIST_URL}?cursor=${encodeURIComponent(hostile)}`;
    const { web, asked } = fakeWeb({ [LIST_URL]: page([], hostile), [url]: page([serverLine('io.example/b')]) });
    const first = await readSitePage(web, site, undefined);
    expect(first.next).toBe(hostile);
    await readSitePage(web, site, first.next);
    expect(asked[1]?.url).toBe(url);
    expect(new URL(asked[1]?.url ?? '').hostname).toBe('market.example.org');
  });
  test('only what parses is judged, never the content type; the rest is counted and left out', async () => {
    const long = `io.example/${'x'.repeat(250)}`;
    const body = page([
      serverLine('io.example/one'),
      serverLine('io.example/one', '2.0.0'),
      serverLine('io.example/old', '1.0.0', {}, { [OFFICIAL]: { status: 'deprecated' } }),
      serverLine('io.example/live', '1.0.0', { description: '  ', version: ' ' }, { [OFFICIAL]: {} }),
      serverLine(long),
      { server: { description: 'no name' } },
      'nonsense',
    ]);
    const { web } = fakeWeb({ [LIST_URL]: body });
    const read = await readSitePage(web, site, undefined);
    expect(read.entries.map(entry => entry.key)).toEqual(['io.example/one', 'io.example/live']);
    expect(read.entries[1]).toEqual({ key: 'io.example/live', kind: 'mcp', name: 'io.example/live' });
    expect(read.skipped).toBe(4);
  });
  test.each([
    [404, 'There is no v0.1/servers file at this address.'],
    [410, 'There is no v0.1/servers file at this address.'],
    [429, 'This site asked to be read less often. It will be tried again later.'],
    [500, 'This site did not answer with its list.'],
  ])('status %i says %s', async (status, sentence) => {
    const { web } = fakeWeb({ [LIST_URL]: status });
    expect(await failure(readSitePage(web, site, undefined))).toBe(sentence);
  });
  test('an answer that cannot be reached safely, is not JSON, or is not the list is refused in words', async () => {
    expect(await failure(readSitePage(fakeWeb({}).web, site, undefined))).toMatch(/could not be reached safely/u);
    for (const body of ['{', '[1]', '{"servers":"x"}', JSON.stringify({ servers: new Array(5_001).fill(1) })]) {
      const { web } = fakeWeb({ [LIST_URL]: body });
      expect(await failure(readSitePage(web, site, undefined))).toBe(
        'This address does not answer with the MCP registry list.',
      );
    }
    const bad = fakeWeb({
      [LIST_URL]: () => ({ url: LIST_URL, status: 200, headers: {}, body: new Uint8Array([255]) }),
    });
    expect(await failure(readSitePage(bad.web, site, undefined))).toMatch(/does not answer/u);
  });
  test('a redirect to another host, or to nothing readable, is not read', async () => {
    for (const url of ['https://other.example/v0.1/servers', 'not a url']) {
      const { web } = fakeWeb({
        [LIST_URL]: () => ({ url, status: 200, headers: {}, body: new TextEncoder().encode(page([])) }),
      });
      expect(await failure(readSitePage(web, site, undefined))).toBe(
        'This site sent the list from another host, so it was not read.',
      );
    }
  });
});

describe('reading one exact version again', () => {
  const server = (over: Record<string, unknown> = {}) => serverLine('io.example/weather', '1.2.3', over);
  test('is found on a later page and read by the same interpreter the official list uses', async () => {
    const second = `${LIST_URL}?cursor=p2`;
    const { web, asked } = fakeWeb({
      [LIST_URL]: page([serverLine('io.example/other')], 'p2'),
      [second]: page([server()]),
    });
    const read = await readSiteEntry(web, site, 'io.example/weather', '1.2.3');
    expect(read).toMatchObject({
      kind: 'setup',
      name: 'io.example/weather',
      version: '1.2.3',
      setup: { transport: 'command', command: 'npx', args: ['-y', '@example/weather@1.2.3'], env: {} },
      source: { url: LIST_URL, namespace: 'io.example/weather', revision: '1.2.3' },
    });
    expect((read as { itemName: string }).itemName).toMatch(/^mcp-weather-[0-9a-f]{16}$/u);
    expect(asked).toHaveLength(2);
  });
  test('says when the site says an entry was published, and nothing when it does not or says it badly', async () => {
    const lineWith = (meta: unknown) => page([serverLine('io.example/weather', '1.2.3', {}, meta)]);
    const at = async (meta: unknown) =>
      readSiteEntry(fakeWeb({ [LIST_URL]: lineWith(meta) }).web, site, 'io.example/weather', '1.2.3');
    expect(await at({ [OFFICIAL]: { status: 'active', publishedAt: '2026-12-19T09:34:45.961138Z' } })).toMatchObject({
      kind: 'setup',
      publishedAt: '2026-12-19T09:34:45.961138Z',
    });
    expect(await at({ [OFFICIAL]: { status: 'active' } })).not.toHaveProperty('publishedAt');
    expect(await at({ [OFFICIAL]: { status: 'active', publishedAt: 'last tuesday' } })).not.toHaveProperty(
      'publishedAt',
    );
  });
  test('a name and version the site no longer lists is said, not guessed', async () => {
    const { web } = fakeWeb({ [LIST_URL]: page([server()]) });
    expect(await readSiteEntry(web, site, 'io.example/weather', '9.9.9')).toMatchObject({ kind: 'changed' });
  });
  test('a site that never ends is read for a bounded number of pages', async () => {
    const answers: Record<string, string> = { [LIST_URL]: page([], 'c0') };
    for (let at = 0; at < 25; at += 1) answers[`${LIST_URL}?cursor=c${String(at)}`] = page([], `c${String(at + 1)}`);
    const { web, asked } = fakeWeb(answers);
    expect(await readSiteEntry(web, site, 'io.example/weather', '1.2.3')).toMatchObject({ kind: 'changed' });
    expect(asked).toHaveLength(20);
  });
  test('a version that is no longer active is gone', async () => {
    const { web } = fakeWeb({
      [LIST_URL]: page([serverLine('io.example/weather', '1.2.3', {}, { [OFFICIAL]: { status: 'deleted' } })]),
    });
    expect(await readSiteEntry(web, site, 'io.example/weather', '1.2.3')).toMatchObject({ kind: 'gone' });
  });
  test('what cannot be expressed exactly is refused in the interpreter’s own words', async () => {
    const two = fakeWeb({ [LIST_URL]: page([server({ remotes: [{ type: 'sse', url: 'https://example.org/mcp' }] })]) });
    expect(await readSiteEntry(two.web, site, 'io.example/weather', '1.2.3')).toMatchObject({
      kind: 'cannot-express',
      sentence: expect.stringMatching(/several setups or none/u),
    });
    const shape = fakeWeb({ [LIST_URL]: page([server({ packages: 'not a list' })]) });
    expect(await readSiteEntry(shape.web, site, 'io.example/weather', '1.2.3')).toMatchObject({
      kind: 'cannot-express',
    });
  });
  test('a failed read is the reader’s sentence', async () => {
    expect(await failure(readSiteEntry(fakeWeb({}).web, site, 'io.example/weather', '1.2.3'))).toMatch(
      /reached safely/u,
    );
    expect(SiteReadFailed.name).toBe('SiteReadFailed');
  });
});
