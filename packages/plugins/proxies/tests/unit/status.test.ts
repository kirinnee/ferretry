import { describe, expect, test } from 'bun:test';
import type { PluginClient, VerbInvocation } from '@ferretry/kernel/manifest';
import cli from '../../cli/index.ts';
import { fakeProxies, fakeProxy } from '../../contract/testing/index.ts';
import { ProxiesStatusSchema } from '../../contract/index.ts';
import { proxiesRoutes } from '../../daemon/routes.ts';
import manifest from '../../manifest.ts';

const status = async (api: ReturnType<typeof fakeProxies>) =>
  ProxiesStatusSchema.parse(
    JSON.parse(
      (await proxiesRoutes(api, { file: async () => ({ kind: 'filed' }) }, async () => undefined)['GET /v1/proxies']())
        .body as string,
    ),
  );

describe('GET /v1/proxies', () => {
  test('says address, whether it signs in and the switch; the planted secret value is nowhere in the answer', async () => {
    const api = fakeProxies(
      [
        fakeProxy('us1', 'http://proxy.example:8080', 'planted-pass-value'),
        fakeProxy('eu1', 'socks5://eu.example:1080'),
      ],
      { via: 'us1' },
    );
    const said = await status(api);
    expect(said.machine.via).toBe('us1');
    expect(said.pool).toEqual([
      { name: 'eu1', url: 'socks5://eu.example:1080', scheme: 'socks5', signsIn: false, usable: true },
      { name: 'us1', url: 'http://proxy.example:8080', scheme: 'http', signsIn: true, usable: true },
    ]);
    expect(JSON.stringify(said)).not.toContain('planted-pass-value');
  });

  test('an unusable proxy names the secret and keeps its address', async () => {
    const api = {
      ...fakeProxies([]),
      pool: async () => [
        {
          ok: false as const,
          unusable: {
            name: 'us1',
            scheme: 'http' as const,
            url: 'http://p.example:1',
            secret: 'PROXY_US1_PASS',
            why: 'unknown' as const,
          },
        },
      ],
    };
    const [entry] = (await status(api)).pool;
    expect(entry).toMatchObject({ usable: false, url: 'http://p.example:1' });
    expect(entry?.problem).toContain('PROXY_US1_PASS');
  });
});

describe('fy proxies', () => {
  const run = async (options: VerbInvocation['options'], reply: unknown) => {
    const out: string[] = [];
    const err: string[] = [];
    const client: PluginClient = { call: async () => reply as never, subscribe: () => () => {} };
    const verbs = cli.build?.({ manifest, client, io: { out: t => out.push(t), err: t => err.push(t), isTty: false } })
      .verbs as Record<string, (i: VerbInvocation) => Promise<number>>;
    const code = await (verbs['proxies'] as (i: VerbInvocation) => Promise<number>)({ args: [], options });
    return { code, out: out.join(''), err: err.join('') };
  };
  const SAID = {
    machine: { via: 'us1', onDown: 'stop', scope: ['ferrets'] },
    pool: [{ name: 'us1', url: 'http://p.example:1', scheme: 'http', signsIn: true, usable: true }],
  };

  test('every verb the manifest declares has a handler', () => {
    const verbs = cli.build?.({
      manifest,
      client: {} as never,
      io: { out: () => {}, err: () => {}, isTty: false },
    }).verbs;
    expect(Object.keys(verbs ?? {})).toEqual(manifest.actions.cli.map(verb => verb.verb));
  });

  test('prints the switch and the pool, or the same as JSON', async () => {
    const text = await run({}, SAID);
    expect(text.code).toBe(0);
    expect(text.out).toContain('Machine: via us1, if it is down: stop');
    expect(text.out).toContain('us1  http://p.example:1  signs in');
    expect(JSON.parse((await run({ json: true }, SAID)).out)).toEqual(SAID);
  });

  test('a refusal prints its sentence and exits 1', async () => {
    const out: string[] = [];
    const client: PluginClient = {
      call: async () => {
        throw new Error('not allowed');
      },
      subscribe: () => () => {},
    };
    const verbs = cli.build?.({ manifest, client, io: { out: t => out.push(t), err: t => out.push(t), isTty: false } })
      .verbs as Record<string, (i: VerbInvocation) => Promise<number>>;
    expect(await (verbs['proxies'] as (i: VerbInvocation) => Promise<number>)({ args: [], options: {} })).toBe(1);
    expect(out.join('')).toContain('not allowed');
  });
});
