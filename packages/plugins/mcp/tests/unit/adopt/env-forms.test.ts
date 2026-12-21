import { describe, expect, test } from 'bun:test';
import { plainVariables } from '../../../daemon/lib/adopt/env-forms.ts';

/** The paths this fake machine has. */
const THERE: ReadonlySet<string> = new Set(['/usr/bin/node', '/srv/data', '/srv/a b', '/srv/‮x', '/srv/tab\tx']);
const exists = async (path: string): Promise<boolean> => THERE.has(path);
const plain = async (name: string, value: string): Promise<boolean> =>
  (await plainVariables({ [name]: value }, exists)).has(name);

describe('a value stays plain only when the whole of it is a closed form', () => {
  test.each([
    'true',
    'false',
    'yes',
    'no',
    'on',
    'off',
    '0',
    '1',
    'trace',
    'debug',
    'info',
    'warn',
    'warning',
    'error',
    'silent',
    'production',
    'development',
    'test',
    'staging',
    'DEBUG',
    'Production',
    '7',
    '3000',
    '65535',
    '99999',
    '/usr/bin/node',
    '/srv/data',
    '/srv/a b',
    'http://localhost',
    'https://api.example.test',
    'https://api.example.test/',
    'http://127.0.0.1:8080',
    'HTTPS://Api.Example.Test:443/',
    'http://[::1]:9',
  ])('plain: %s', async value => {
    expect(await plain('SETTING', value)).toBe(true);
  });

  test.each([
    ' true',
    'true ',
    'TRUE',
    '2 ',
    'debugging',
    'info\n',
    'prod',
    '123456',
    '-1',
    '1.5',
    '',
    '/nope',
    'usr/bin/node',
    './data',
    '~/data',
    '/srv/‮x',
    '/srv/tab\tx',
    'https://h/x',
    'https://h//',
    'https://h?a=1',
    'https://h#a',
    'https://u@h',
    'https://u:p@h',
    'ftp://h',
    'https://',
    'https://h:123456',
    'https://h name',
    'https://h\\x',
    'some-long-ordinary-value',
  ])('a secret: %j', async value => {
    expect(await plain('SETTING', value)).toBe(false);
  });

  test.each(['API_KEY', 'token', 'MY_SECRET', 'PASSWORD', 'OAUTH_MODE', 'CREDENTIALS_DIR', 'PIN', 'CODE_HOME'])(
    'a name like %s is a secret whatever it holds',
    async name => {
      for (const value of ['true', '1234', 'debug', '/srv/data', 'https://api.example.test'])
        expect(await plain(name, value)).toBe(false);
    },
  );

  test('asks the disk only for a value that reads as an absolute path', async () => {
    const asked: string[] = [];

    await plainVariables({ A: 'true', B: 'word', C: '/srv/data', D_TOKEN: '/srv/data' }, async path => {
      asked.push(path);
      return false;
    });

    expect(asked).toEqual(['/srv/data']);
  });
});
