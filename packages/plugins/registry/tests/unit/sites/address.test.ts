import { describe, expect, test } from 'bun:test';
import { SiteAddressRefused, siteAddress } from '../../../daemon/lib/sites/address.ts';

describe('what a person pastes, as the one file it names', () => {
  test.each([
    ['https://market.example.org', 'market.example.org', 'https://market.example.org/v0.1/servers'],
    ['https://market.example.org/', 'market.example.org', 'https://market.example.org/v0.1/servers'],
    [
      'https://Kirin.github.io/mcp-market/',
      'kirin.github.io/mcp-market',
      'https://kirin.github.io/mcp-market/v0.1/servers',
    ],
    [
      'https://market.example.org/team/v0.1/servers',
      'market.example.org/team',
      'https://market.example.org/team/v0.1/servers',
    ],
  ])('a site: %s', async (pasted, name, listUrl) => {
    const address = await siteAddress(pasted);
    expect(address).toMatchObject({ name, listUrl, source: listUrl, host: new URL(listUrl).hostname });
    expect(address.id).toMatch(/^site:[0-9a-f]{12}$/u);
  });
  test('the same file is the same list, however it was pasted', async () => {
    expect((await siteAddress('https://market.example.org')).id).toBe(
      (await siteAddress('https://market.example.org/v0.1/servers')).id,
    );
  });
  test('a GitHub repository is read as plain text from its raw host, at its branch or HEAD', async () => {
    expect(await siteAddress('https://github.com/kirin/mcp-market.git')).toMatchObject({
      name: 'github.com/kirin/mcp-market',
      host: 'raw.githubusercontent.com',
      listUrl: 'https://raw.githubusercontent.com/kirin/mcp-market/HEAD/v0.1/servers',
      source: 'https://github.com/kirin/mcp-market',
    });
    expect(await siteAddress('https://github.com/kirin/mcp-market/tree/main')).toMatchObject({
      listUrl: 'https://raw.githubusercontent.com/kirin/mcp-market/main/v0.1/servers',
      source: 'https://github.com/kirin/mcp-market/tree/main',
    });
  });
  test('a query or fragment is dropped and said', async () => {
    const address = await siteAddress('https://market.example.org/?token=abc#x');
    expect(address.dropped).toBe(true);
    expect(address.listUrl).not.toContain('token');
    expect((await siteAddress('https://market.example.org')).dropped).toBe(false);
  });
  test.each([
    'not an address',
    'http://market.example.org',
    'https://user:pass@market.example.org',
    'https://market.example.org:8443',
    'https://github.com/kirin',
    'https://market.example.org/a;b',
    'https://github.com/kirin/repo/tree/x/y/z',
    'https://github.com/kirin/repo/tree',
    'https://github.com/kirin/repo/blob/main/x',
    'https://github.com/kirin/repo/tree/feature/x',
  ])('is refused with a sentence: %s', async pasted => {
    const refusal = await siteAddress(pasted).catch((error: unknown) => error);
    expect(refusal).toBeInstanceOf(SiteAddressRefused);
    expect((refusal as Error).message).toMatch(/\.$/u);
  });
});
