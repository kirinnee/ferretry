/** `permissions.secretPrefixes`: a declared prefix lets `kernel.secrets.resolve` name a family of secrets, and nothing else. */
import { describe, expect, test } from 'bun:test';
import { z } from 'zod';
import { defineConfig } from '../../../contract/define.ts';
import { OwnSecret, type SecretsPort } from '../../../contract/secrets.ts';
import { definePlugin, implementDaemon } from '../../../manifest/index.ts';
import { testHost } from '../../../testing/index.ts';

const Pool = defineConfig({
  file: 'pooly/pool.yaml',
  schema: z.strictObject({ a: z.string().optional(), b: z.string().optional(), token: z.string().optional() }),
  axis: 'configure',
  loosens: () => [],
});

const pooly = (secretPrefixes: readonly string[] | undefined, secrets: readonly string[] = []) =>
  definePlugin({
    id: 'pooly',
    title: 'Pooly',
    version: '5.0.0',
    api: 5,
    core: false,
    kinds: [],
    permissions: { secrets, ...(secretPrefixes === undefined ? {} : { secretPrefixes }) },
    data: { config: [Pool] },
  });

async function world(secretPrefixes: readonly string[] | undefined, secrets: readonly string[] = []) {
  let port: SecretsPort | undefined;
  const half = implementDaemon(pooly(secretPrefixes, secrets), {
    build: ({ kernel }) => {
      port = kernel.secrets;
      return {};
    },
  });
  const host = await testHost({
    plugins: [half],
    config: {
      'pooly/pool.yaml': { a: '${secret:PROXY_A_PASS}', token: '${secret:GITHUB_TOKEN}', b: '${secret:PROXY_}' },
    },
    vault: { PROXY_A_PASS: 'a-pass-value', PROXY_B_PASS: 'b-pass-value', GITHUB_TOKEN: 'gh-value', PROXY_: 'x' },
  });
  if (port === undefined) throw new Error('not built');
  return { host, secrets: port };
}

describe('permissions.secretPrefixes', () => {
  test('a name under the declared prefix resolves when this plugin’s own file names it; the reveal is the Vault’s value', async () => {
    const { host, secrets } = await world(['PROXY_']);
    const found = await secrets.resolve('PROXY_A_PASS');
    if (!(found instanceof OwnSecret)) throw new Error('refused');
    expect(found.reveal()).toBe('a-pass-value');
    await host.stop();
  });

  test('a name outside the prefix is refused even when the file names it and the Vault knows it', async () => {
    const { host, secrets } = await world(['PROXY_']);
    expect(await secrets.resolve('GITHUB_TOKEN')).toEqual({ refused: 'not_declared' });
    expect(await secrets.resolve('XPROXY_A_PASS')).toEqual({ refused: 'not_declared' });
    await host.stop();
  });

  test('the prefix alone is no name, a lower-case name is none, and a name under it the file does not name is not_configured', async () => {
    const { host, secrets } = await world(['PROXY_']);
    expect(await secrets.resolve('PROXY_')).toEqual({ refused: 'not_declared' });
    expect(await secrets.resolve('proxy_a_pass')).toEqual({ refused: 'not_declared' });
    expect(await secrets.resolve('PROXY_B_PASS')).toEqual({ refused: 'not_configured' });
    await host.stop();
  });

  test('a plugin that declares no prefix gets nothing new, and a malformed prefix widens nothing', async () => {
    for (const prefixes of [undefined, [], ['PROXY'], ['proxy_'], ['_'], ['P_'], ['']]) {
      const { host, secrets } = await world(prefixes);
      expect(await secrets.resolve('PROXY_A_PASS')).toEqual({ refused: 'not_declared' });
      await host.stop();
    }
  });

  test('an exact name in `secrets` still works beside a prefix', async () => {
    const { host, secrets } = await world(['PROXY_'], ['GITHUB_TOKEN']);
    expect((await secrets.resolve('GITHUB_TOKEN')) instanceof OwnSecret).toBe(true);
    await host.stop();
  });
});
