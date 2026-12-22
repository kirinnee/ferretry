import { describe, expect, test } from 'bun:test';
import { ProxiesFileSchema } from '../../contract/index.ts';
import { GOOD } from './support.ts';

const parse = (value: unknown) => ProxiesFileSchema.safeParse(value);
const problems = (value: unknown): string =>
  parse(value)
    .error?.issues.map(issue => `${issue.path.join('.')}: ${issue.message}`)
    .join('; ') ?? '';

describe('proxies.yaml schema', () => {
  test('pool credentials cannot name the browser proxy namespace or another machine secret', () => {
    for (const name of ['PROXY_USER', 'PROXY_PASSWORD', 'PROXY_US1_USER', 'GITHUB_TOKEN'])
      expect(
        parse({
          pool: {
            a: {
              url: 'http://p.example:1',
              username: `\u0024{secret:${name}}`,
              password: '${secret:PROXY_POOL_A_PASS}',
            },
          },
        }).success,
      ).toBe(false);
  });
  test('an absent file parses to an empty pool, off, stop, ferrets only', () => {
    expect(parse({}).data).toEqual({ pool: {}, machine: { via: 'off', onDown: 'stop', scope: ['ferrets'] } });
  });

  test('a good pool parses', () => {
    expect(parse(GOOD).success).toBe(true);
  });

  test('a user name or password in the address is refused, and the sentence does not echo it', () => {
    const text = problems({ pool: { a: { url: 'http://bob:hunter2@proxy.example:8080' } } });
    expect(text).toContain('never carries a user name or password');
    expect(text).not.toContain('hunter2');
  });

  test('only http and socks5, a host, no path', () => {
    expect(problems({ pool: { a: { url: 'https://proxy.example' } } })).toContain('http:// or socks5://');
    expect(problems({ pool: { a: { url: 'not an address' } } })).toContain('looks like');
    expect(problems({ pool: { a: { url: 'http://proxy.example:8080/x' } } })).toContain(
      'only a scheme, a host and a port',
    );
  });

  test('credentials are ${secret:PROXY_POOL_…} references, as a pair, never a value or another secret', () => {
    const entry = (extra: object) => ({ pool: { a: { url: 'http://p.example:1', ...extra } } });
    expect(problems(entry({ username: 'bob', password: 'x' }))).toContain('reference');
    expect(problems(entry({ username: '${secret:GITHUB_TOKEN}', password: '${secret:PROXY_POOL_X}' }))).toContain(
      'PROXY_',
    );
    expect(problems(entry({ username: '${secret:PROXY_}', password: '${secret:PROXY_POOL_X}' }))).toContain('PROXY_');
    expect(problems(entry({ password: '${secret:PROXY_POOL_X}' }))).toContain('both username and password');
  });

  test('the machine must go via a proxy of the pool, or off; onDown is stop or direct', () => {
    expect(problems({ ...GOOD, machine: { via: 'nope' } })).toContain('not in the pool');
    expect(problems({ machine: { onDown: 'ignore' } })).toContain('machine.onDown');
    expect(parse({ machine: { via: 'off', onDown: 'direct' } }).success).toBe(true);
  });

  test('v1 accepts only the ferrets scope, at least one; an unknown key is refused', () => {
    expect(parse({ machine: { scope: ['ferrets', 'daemon'] } }).success).toBe(false);
    expect(parse({ machine: { scope: ['daemon'] } }).success).toBe(false);
    expect(parse({ machine: { scope: [] } }).success).toBe(false);
    expect(parse({ machine: { scope: ['ferrets'] } }).success).toBe(true);
    expect(parse({ extra: 1 }).success).toBe(false);
  });

  test('a pool name is a short lower-case word', () => {
    expect(parse({ pool: { 'Bad Name': { url: 'http://p.example:1' } } }).success).toBe(false);
  });
});
