import { describe, expect, test } from 'bun:test';
import { proxiesLoosens } from '../../contract/index.ts';
import { goodFile } from './support.ts';

const base = goodFile();
const withPool = (pool: Record<string, unknown>, machine: Record<string, unknown> = {}) =>
  ({
    ...base,
    pool: { ...base.pool, ...pool },
    machine: { ...base.machine, ...machine },
  }) as typeof base;
const held = (after: typeof base, before: typeof base | undefined = base) => proxiesLoosens(before, after);

describe('proxies.yaml loosens', () => {
  test('a device approval is held even while the machine switch is off; removing one tightens immediately', () => {
    const worker = `fy_device_id_${'w'.repeat(22)}`;
    const approved = withPool(
      {},
      { via: 'off', workerApprovals: [{ worker, workerName: 'Mac mini', proxy: 'us1', signIn: base.pool.us1! }] },
    );
    const off = withPool({}, { via: 'off' });
    expect(held(approved, off)).toEqual([
      `Let Mac mini (${worker}) use the sign-in of us1 at http://proxy.example:8080`,
    ]);
    expect(held(off, approved)).toEqual([]);
    expect(held(approved, approved)).toEqual([]);
  });
  test('nothing changed, or only tightened: applies at once', () => {
    expect(held(base)).toEqual([]);
    expect(held({ ...base, machine: { ...base.machine, via: 'off' } })).toEqual([]);
    const { eu1: _removed, ...rest } = base.pool;
    expect(held({ ...base, pool: rest })).toEqual([]);
    expect(held(base, withPool({}, { onDown: 'direct' }))).toEqual([]);
  });

  test('a new proxy, and a re-aimed one, are held', () => {
    expect(held(withPool({ au1: { url: 'http://au.example:3128' } }))).toEqual([
      'the pool gains the proxy "au1" at http://au.example:3128',
    ]);
    expect(held(withPool({ eu1: { url: 'socks5://elsewhere.example:1080' } }))).toEqual([
      'the proxy "eu1" now points at socks5://elsewhere.example:1080',
    ]);
  });

  test('other credentials on an existing proxy are held; a new proxy with credentials is held once', () => {
    const other = { ...base.pool.us1!, password: '${secret:PROXY_US2_PASS}' };
    expect(held(withPool({ us1: other }))).toEqual(['the proxy "us1" now signs in with other secrets']);
    expect(
      held(withPool({ eu1: { ...base.pool.eu1!, username: '${secret:PROXY_A}', password: '${secret:PROXY_B}' } })),
    ).toEqual(['the proxy "eu1" now signs in with other secrets']);
  });

  test('the machine newly routed, or re-aimed, is held; turning it off is not', () => {
    expect(held(withPool({}, { via: 'eu1' }))).toEqual([
      'everything the ferrets start now goes through the proxy "eu1"',
    ]);
    expect(held(base, withPool({}, { via: 'off' }))).toEqual([
      'everything the ferrets start now goes through the proxy "us1"',
    ]);
  });

  test('onDown: direct is held, stop is not', () => {
    expect(held(withPool({}, { onDown: 'direct' }))).toEqual([
      'when the proxy is down, traffic now goes out directly instead of stopping',
    ]);
    expect(held(withPool({}, { onDown: 'direct' }), withPool({}, { onDown: 'direct' }))).toEqual([]);
  });

  test('a first file counts every proxy as new', () => {
    expect(proxiesLoosens(undefined, base)).toHaveLength(3);
  });
});
