import { describe, expect, test } from 'bun:test';
import { OwnSecret, type OwnSecretRefusal, type SecretsPort } from '@ferretry/kernel/contract';
import { type ProxiesFile, ProxiesFileSchema } from '../../contract/index.ts';
import { ProxyResolver } from '../../daemon/lib/resolver.ts';
import { GOOD, goodFile } from './support.ts';

/** A secrets port holding `held` and refusing every other name with `refusal`; it records every name it was asked. */
function secretsPort(held: Record<string, string>, refusal: OwnSecretRefusal = 'not_configured') {
  const asked: string[] = [];
  const port: SecretsPort = {
    resolve: async (name: string) => {
      asked.push(name);
      return Object.hasOwn(held, name) ? new OwnSecret(name, held[name] ?? '') : { refused: refusal };
    },
  } as unknown as SecretsPort;
  return { port, asked };
}

const BOTH = { PROXY_POOL_US1_USER: 'carol', PROXY_POOL_US1_PASS: 'pass-1' };

describe('ProxyResolver', () => {
  test('machine() is the switch in the file', () => {
    const resolver = new ProxyResolver(goodFile, secretsPort(BOTH).port);
    expect(resolver.machine()).toEqual({ via: 'us1', onDown: 'stop', scope: ['ferrets'] });
  });

  test('an unknown name, or an Object prototype key, resolves to undefined', async () => {
    const resolver = new ProxyResolver(goodFile, secretsPort(BOTH).port);
    expect(await resolver.resolve('nope')).toBeUndefined();
    expect(await resolver.resolve('constructor')).toBeUndefined();
  });

  test('pool() lists every entry, sorted by name', async () => {
    const resolver = new ProxyResolver(goodFile, secretsPort(BOTH).port);
    const names = (await resolver.pool()).map(one => (one.ok ? one.proxy.name : one.unusable.name));
    expect(names).toEqual(['eu1', 'us1']);
  });

  test('a socks5:// url is socks5 and an http:// url is http, with no path or credentials in the url', async () => {
    const resolver = new ProxyResolver(goodFile, secretsPort(BOTH).port);
    expect(await resolver.resolve('eu1')).toEqual({
      ok: true,
      proxy: { name: 'eu1', scheme: 'socks5', url: 'socks5://eu.example:1080' },
    });
    const us1 = await resolver.resolve('us1');
    if (us1?.ok !== true) throw new Error('us1 not resolved');
    expect(us1.proxy.scheme).toBe('http');
    expect(us1.proxy.url).toBe('http://proxy.example:8080');
  });

  test('an entry without credentials is ok and asks the secrets port nothing', async () => {
    const { port, asked } = secretsPort({});
    const found = await new ProxyResolver(goodFile, port).resolve('eu1');
    expect(found?.ok).toBe(true);
    if (found?.ok === true) expect(found.proxy.credentials).toBeUndefined();
    expect(asked).toEqual([]);
  });

  test('a refused username makes the entry unusable, naming the secret and why, and the password is never asked', async () => {
    const { port, asked } = secretsPort({ PROXY_POOL_US1_PASS: 'pass-1' }, 'not_declared');
    expect(await new ProxyResolver(goodFile, port).resolve('us1')).toEqual({
      ok: false,
      unusable: {
        name: 'us1',
        scheme: 'http',
        url: 'http://proxy.example:8080',
        secret: 'PROXY_POOL_US1_USER',
        why: 'not_declared',
      },
    });
    expect(asked).toEqual(['PROXY_POOL_US1_USER']);
  });

  test('a refused password makes the entry unusable, naming the secret and why', async () => {
    const { port } = secretsPort({ PROXY_POOL_US1_USER: 'carol' });
    expect(await new ProxyResolver(goodFile, port).resolve('us1')).toEqual({
      ok: false,
      unusable: {
        name: 'us1',
        scheme: 'http',
        url: 'http://proxy.example:8080',
        secret: 'PROXY_POOL_US1_PASS',
        why: 'not_configured',
      },
    });
  });

  test('both secrets held → credentials, still masked in every serialised form', async () => {
    const found = await new ProxyResolver(goodFile, secretsPort(BOTH).port).resolve('us1');
    if (found?.ok !== true || found.proxy.credentials === undefined) throw new Error('no credentials');
    expect(found.proxy.credentials.username.reveal()).toBe('carol');
    expect(found.proxy.credentials.password.reveal()).toBe('pass-1');
    expect(JSON.stringify(found)).not.toContain('pass-1');
  });

  test('one unusable entry leaves the rest of the pool alone', async () => {
    const pool = await new ProxyResolver(goodFile, secretsPort({}).port).pool();
    expect(pool.map(one => one.ok)).toEqual([true, false]);
  });

  test('the file is read at every call, so a confirmed edit is in the next call', async () => {
    let file: ProxiesFile = goodFile();
    const resolver = new ProxyResolver(() => file, secretsPort(BOTH).port);
    expect(await resolver.resolve('ap1')).toBeUndefined();
    file = ProxiesFileSchema.parse({ ...GOOD, pool: { ...GOOD.pool, ap1: { url: 'http://ap.example:3128' } } });
    expect((await resolver.resolve('ap1'))?.ok).toBe(true);
  });
});
