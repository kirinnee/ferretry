import { describe, expect, test } from 'bun:test';
import {
  browserProxyAddress,
  editedProxiesText,
  readProxies,
  reasonOf,
  fileSignIn,
  otherProxiesUsing,
  proxyEntry,
  secretNamesFor,
  writeProxies,
} from '../../../app/lib/proxies-config.ts';
import { recordingClient } from './support.tsx';

const YAML = '# the pool\npool:\n  eu1:\n    url: socks5://eu.example:1080\nmachine:\n  via: off\n  onDown: stop\n';
const STATUS = { machine: { via: 'off', onDown: 'stop', scope: ['ferrets'] }, pool: [] };
const SENTENCE = 'the pool gains the proxy us1';

const daemon = (file: { state?: string }, held: unknown) =>
  recordingClient(route => {
    if (route === 'GET /v1/proxies') return STATUS;
    if (route === 'GET /v1/config/file') return { text: YAML, etag: 'e1', ...file };
    if (route === 'GET /v1/config/status') return held;
    return {};
  });

describe('readProxies', () => {
  test('an applied file waits for nothing and is not asked why', async () => {
    const { client, calls } = daemon({ state: 'ok' }, {});
    const read = await readProxies(client);
    expect(read).toMatchObject({ text: YAML, etag: 'e1', waiting: [] });
    expect(calls.map(call => call.route)).not.toContain('GET /v1/config/status');
  });

  test("a held file says why in the daemon's own sentences", async () => {
    const { client } = daemon(
      { state: 'pending' },
      {
        pending: [
          { path: 'other.yaml', changes: ['no'] },
          { path: 'proxies.yaml', changes: [SENTENCE] },
        ],
      },
    );
    expect((await readProxies(client)).waiting).toEqual([SENTENCE]);
  });

  test('a held file the status does not list, or a status that cannot be read, still says it waits', async () => {
    const fallback = ['a change that loosens what this machine allows'];
    expect((await readProxies(daemon({ state: 'pending' }, { pending: [] }).client)).waiting).toEqual(fallback);
    expect((await readProxies(daemon({ state: 'pending' }, 'garbage').client)).waiting).toEqual(fallback);
  });
});

describe('editedProxiesText', () => {
  test('adds a proxy with no sign-in as just its address, keeping the comment and the others', () => {
    const text = editedProxiesText(YAML, { add: { name: 'us1', url: 'http://us.example:8080' } });
    expect(text).toContain('# the pool');
    expect(text).toContain('eu1:');
    expect(text).toMatch(/us1:\s+url: http:\/\/us\.example:8080/u);
    expect(text).not.toContain('username');
  });

  test('adds a proxy with a sign-in as secret references, never values', () => {
    const text = editedProxiesText(YAML, {
      add: {
        name: 'us1',
        url: 'http://us.example:8080',
        signIn: { user: 'PROXY_POOL_US1_USER', pass: 'PROXY_POOL_US1_PASS' },
      },
    });
    expect(text).toContain('${secret:PROXY_POOL_US1_USER}');
    expect(text).toContain('${secret:PROXY_POOL_US1_PASS}');
  });

  test('removes one proxy and leaves the rest', () => {
    const text = editedProxiesText(`${YAML}`.replace('machine:', '  us1:\n    url: http://us.example:1\nmachine:'), {
      remove: 'eu1',
    });
    expect(text).not.toContain('eu1');
    expect(text).toContain('us1');
  });

  test('moves the switch, keeping the keys it did not touch', () => {
    const text = editedProxiesText(`${YAML}  scope:\n    - ferrets\n`, { machine: { via: 'eu1', onDown: 'direct' } });
    expect(text).toContain('via: eu1');
    expect(text).toContain('onDown: direct');
    expect(text).toContain('ferrets');
  });

  test('a file that is not a mapping is refused with a sentence, never overwritten', () => {
    expect(() =>
      editedProxiesText('- just\n- a list\n', { add: { name: 'us1', url: 'http://us.example:8080' } }),
    ).toThrow('not a mapping');
  });
});

describe('writeProxies', () => {
  test('writes the edited text against the etag read, and answers what the daemon decided', async () => {
    const { client, calls } = recordingClient(() => ({ outcome: 'pending', etag: 'e2' }));
    const current = { status: STATUS, text: YAML, etag: 'e1', waiting: [] } as unknown as Parameters<
      typeof writeProxies
    >[1];
    expect(await writeProxies(client, current, { remove: 'eu1' })).toEqual({ outcome: 'pending', etag: 'e2' });
    expect(calls[0]).toMatchObject({ route: 'PUT /v1/config/file', body: { path: 'proxies.yaml', etag: 'e1' } });
  });
});

describe('secrets and small helpers', () => {
  test('a filing entry is the exact valid reference entry read, and invalid or absent entries are never guessed', () => {
    // Arrange + Act + Assert
    expect(proxyEntry(YAML, 'eu1')).toEqual({ url: 'socks5://eu.example:1080' });
    expect(proxyEntry(YAML, 'absent')).toBeUndefined();
    expect(proxyEntry('pool: off\n', 'us1')).toBeUndefined();
    expect(proxyEntry('pool:\n  us1:\n    url: bad\n', 'us1')).toBeUndefined();
  });
  test('secret names come from the pool name, upper-cased with dashes as underscores', () => {
    expect(secretNamesFor('us-east-1')).toEqual({
      user: 'PROXY_POOL_US_EAST_1_USER',
      pass: 'PROXY_POOL_US_EAST_1_PASS',
    });
  });

  test('a sign-in goes to the daemon by proxy name, in one body, and nowhere else', async () => {
    const { client, calls } = recordingClient(() => ({}));
    await fileSignIn(client, 'us1', 'carol', 'v', {
      revision: 'e1',
      entry: { url: 'http://proxy.example:8080' },
      request: '00000000-0000-4000-8000-000000000001',
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      route: 'POST /v1/proxies/:name/sign-in',
      params: { name: 'us1' },
      body: { username: 'carol', password: 'v' },
    });
  });

  test('reasonOf says the error, or that the machine did not answer', () => {
    expect(reasonOf(new Error('  boom  '))).toBe('boom');
    expect(reasonOf(new Error(' '))).toBe('This machine did not answer.');
    expect(reasonOf('x')).toBe('This machine did not answer.');
  });

  test("the Browser tab's proxy address is the address only, or nothing", async () => {
    const answers = ['proxy:\n  url: http://b.example:3128\n  password: ${secret:X}\n', 'proxy: off\n', 'pages: 1\n'];
    const seen: (string | undefined)[] = [];
    for (const text of answers) {
      const { client } = recordingClient(() => ({ text, etag: 'e' }));
      seen.push(await browserProxyAddress(client));
    }
    expect(seen).toEqual(['http://b.example:3128', undefined, undefined]);
  });
});

describe('otherProxiesUsing', () => {
  const pair = (user: string, pass: string): string =>
    `    username: \${secret:${user}}\n    password: \${secret:${pass}}\n`;
  const pool =
    'pool:\n  us1:\n    url: http://a.test:1\n' +
    pair('PROXY_POOL_US1_USER', 'PROXY_POOL_US1_PASS') +
    '  eu1:\n    url: http://b.test:1\n' +
    pair('PROXY_POOL_US1_USER', 'PROXY_POOL_EU1_PASS') +
    '  ap1:\n    url: http://c.test:1\n' +
    pair('PROXY_POOL_AP1_USER', 'PROXY_POOL_AP1_PASS') +
    '  plain:\n    url: http://d.test:1\n';
  const own = ['PROXY_POOL_US1_USER', 'PROXY_POOL_US1_PASS'];

  test('names the other proxies that use one of the secrets, never the proxy itself, one with no sign-in, or an unrelated one', () => {
    expect(otherProxiesUsing(pool, 'us1', own)).toEqual(['eu1']);
  });
  test('a file with no pool, or no text, names nobody', () => {
    expect(otherProxiesUsing('machine:\n  via: off\n', 'us1', own)).toEqual([]);
    expect(otherProxiesUsing('', 'us1', own)).toEqual([]);
  });
});
