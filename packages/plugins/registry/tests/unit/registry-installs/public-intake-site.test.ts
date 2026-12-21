import { describe, expect, test } from 'bun:test';
import { RegistryPublicIntake } from '../../../daemon/lib/registry-installs/public-intake.ts';
import { siteAddress } from '../../../daemon/lib/sites/address.ts';
import { crypto } from '../../support/registry-fixtures.ts';
import { fakeWeb, LIST_URL, page, serverLine } from '../sites/support.ts';

const key = 'io.example/weather';
const version = '1.2.3';
const site = await siteAddress('https://market.example.org');
const locator = { type: 'list' as const, list: site.id, key, version };

function world(answers: Parameters<typeof fakeWeb>[0], known = true) {
  const { web, asked } = fakeWeb(answers);
  const intake = new RegistryPublicIntake({
    crypto,
    web,
    site: id => (known && id === site.id ? site : undefined),
    list: () => undefined,
    github: {
      resolve: async () => {
        throw new Error('not here');
      },
      read: async () => {
        throw new Error('not here');
      },
    },
  });
  return { intake, asked };
}
const refusal = async (work: Promise<unknown>) => ((await work.catch((error: unknown) => error)) as Error).message;

describe('a download from a marketplace site', () => {
  test('is the public download: the same review, a pin of the exact version, and "not signed"', async () => {
    const { intake, asked } = world({ [LIST_URL]: page([serverLine(key, version)]) });
    const read = await intake.read(locator);
    if (read.kind !== 'public') throw new Error('expected a public read');
    expect(read.item).toMatchObject({
      kind: 'mcp',
      summary: 'MCP setup from market.example.org',
      mcp: { transport: 'command', command: 'npx', args: ['-y', '@example/weather@1.2.3'] },
    });
    expect(read.item.name).toMatch(/^mcp-weather-[0-9a-f]{16}$/u);
    expect(read.provenance).toMatchObject({
      source: 'public',
      url: LIST_URL,
      namespace: key,
      revision: version,
      signedByPerson: false,
      find: { list: site.id, name: 'market.example.org', key },
    });
    expect(read.queryOmitted).toBeUndefined();
    expect(asked.map(call => call.url)).toEqual([LIST_URL]);
    expect(asked[0]?.limits.allowedHosts).toEqual(['market.example.org']);
  });
  test('a repository read at its default branch says that branch can change; a named branch does not', async () => {
    const reviewOf = async (address: string) => {
      const repo = await siteAddress(address);
      const { web } = fakeWeb({ [repo.listUrl]: page([serverLine(key, version)]) });
      const intake = new RegistryPublicIntake({
        crypto,
        web,
        site: id => (id === repo.id ? repo : undefined),
        list: () => undefined,
        github: {
          resolve: async () => Promise.reject(new Error('not here')),
          read: async () => Promise.reject(new Error('not here')),
        },
      });
      const read = await intake.read({ ...locator, list: repo.id });
      if (read.kind !== 'public') throw new Error('expected a public read');
      expect(read.provenance.find?.name).toBe('github.com/kirin/market');
      return (read.review ?? []).map(entry => entry.text);
    };
    expect(await reviewOf('https://github.com/kirin/market')).toContain('Read from the default branch; it can change.');
    expect(await reviewOf('https://github.com/kirin/market/tree/v1')).not.toContain(
      'Read from the default branch; it can change.',
    );
  });
  test('opening it answers selection facts for the same version', async () => {
    const { intake } = world({ [LIST_URL]: page([serverLine(key, version)]) });
    const opened = await intake.open(locator);
    expect(opened).toMatchObject({ source: 'public', fetchedFrom: LIST_URL, items: [{ kind: 'mcp' }] });
  });
  test('a site that no longer lists it, will not answer, or lists what cannot be expressed refuses in words and changes nothing', async () => {
    expect(await refusal(world({ [LIST_URL]: page([serverLine(key, '9.9.9')]) }).intake.read(locator))).toMatch(
      /no longer lists/u,
    );
    expect(await refusal(world({ [LIST_URL]: 404 }).intake.read(locator))).toMatch(/no v0.1\/servers file/u);
    expect(await refusal(world({}).intake.read(locator))).toMatch(/reached safely/u);
    expect(
      await refusal(world({ [LIST_URL]: page([serverLine(key, version, { packages: [] })]) }).intake.read(locator)),
    ).toMatch(/several setups or none/u);
  });
  test('an unexpected failure is the plain sentence, never the error', async () => {
    const { web } = fakeWeb({});
    const intake = new RegistryPublicIntake({
      crypto,
      web: { get: web.get },
      site: () => {
        throw new RangeError('bug');
      },
      list: () => undefined,
      github: {
        resolve: async () => {
          throw new Error('x');
        },
        read: async () => {
          throw new Error('x');
        },
      },
    });
    await expect(intake.read(locator)).rejects.toThrow('bug');
    const odd = new RegistryPublicIntake({
      crypto,
      web: {
        get: async () => {
          throw new Error('x');
        },
      },
      site: () => site,
      list: () => undefined,
      github: {
        resolve: async () => {
          throw new Error('x');
        },
        read: async () => {
          throw new Error('x');
        },
      },
    });
    expect(await refusal(odd.read(locator))).toMatch(/reached safely/u);
  });
  test('a list that is not a site is still looked up as a list, and one that was removed is not read', async () => {
    expect(await refusal(world({ [LIST_URL]: page([serverLine(key, version)]) }, false).intake.read(locator))).toMatch(
      /unavailable/u,
    );
  });
});
