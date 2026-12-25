/**
 * The name side of the key-beside-its-word rule: a map entry named for a credential, a name that ends in `key` alone, the
 * values that are places or words, and the text of a person's own rules at an import. Fake only: every key is made up here,
 * from pieces (the repository is public).
 */
import { describe, expect, test } from 'bun:test';
import {
  findFlagSecrets,
  findKeysBesideWords,
  keyBesideWordRanges,
  mapEntryRanges,
  pruneRefused,
  refusedAt,
  namesCredential,
  refusedTextLine,
} from '../../src/credential-words/index.ts';

/** Both cases and a digit, no dash: what a key beside a name that ends in `key` alone has to look like. */
const KEY = ['Zk3pQ9', 'vLm2Xa', '7TrB'].join('');

const refused = (line: string): boolean => keyBesideWordRanges(line).length > 0;

describe('a map entry named for a credential is judged as name: value', () => {
  test.each([
    ['Authorization', `Bearer ${KEY}`],
    ['authorization', `Basic ${KEY}`],
    ['Proxy-Authorization', `Bearer ${KEY}`],
    ['X-Api-Key', KEY],
    ['MY_TOKEN', KEY],
    ['OPENAI_KEY', KEY],
  ])('%s under headers or env is found, once, at the key', (name, value) => {
    const found = findKeysBesideWords({ headers: { [name]: value } });
    expect(found).toHaveLength(1);
    expect(found[0]?.path).toEqual(['headers', name]);
    expect(found[0]?.name).toBe(name);
    const [range] = mapEntryRanges(name, value);
    expect(value.slice(range?.[0], range?.[1])).toBe(KEY);
  });

  test('the scheme word stays out of the range; a pointer, a placeholder and a path are none', () => {
    for (const value of [
      'Bearer ${secret:ACME}',
      'Bearer $ACME_TOKEN',
      'Bearer <token>',
      'Bearer YOUR_API_KEY',
      '/run/keys/app1',
    ])
      expect(mapEntryRanges('Authorization', value)).toEqual([]);
    expect(mapEntryRanges('Authorization', `Bearer ${KEY}`)).toEqual([[7, 7 + KEY.length]]);
  });

  test('a name that is no credential is never judged, and neither is a value in a list', () => {
    expect(findKeysBesideWords({ headers: { 'Content-Type': KEY } })).toEqual([]);
    expect(findKeysBesideWords({ headers: { Authorization: [`Bearer ${KEY}`] } })).toEqual([]);
  });
});

describe('a name that ends in key alone counts only when the value looks like a key', () => {
  test.each([['OPENAI_KEY'], ['STRIPE_KEY'], ['ACME_KEY'], ['key']])(
    '%s beside a key-shaped value is refused',
    name => {
      expect(refused(`${name}=${KEY}`)).toBe(true);
    },
  );

  test.each([
    'CACHE_KEY=v2-node-modules-20',
    'PARTITION_KEY=',
    'HOST_KEY=',
    'PUBLIC_KEY=',
    `PUBLIC_KEY=${KEY}`,
    'I18N_KEY=',
    'cache-key: node-modules-v2',
    'hotkey: Ctrl+Shift+K',
    'hotkey: ctrl-shift-2',
    'sort_key=created_at_2026',
    'primary key: customer_id_v2',
    'idempotency-key: order-2026-0001',
    'token: Sha256Digest',
    'SSH_KEY=id_ed25519_work',
    'SIGNING_KEY=keys/release2026.pem',
    'AWS_PROFILE_KEY=team-prod-eu1',
  ])('%s goes through', line => {
    expect(refused(line)).toBe(false);
  });

  test.each([
    'API_KEY',
    'SECRET_KEY',
    'PRIVATE_KEY',
    'ACCESS_KEY',
    'AUTH_KEY',
    'SIGNING_KEY',
    'CLIENT_KEY',
    'ENCRYPTION_KEY',
    'SERVICE_KEY',
    'X-Api-Key',
    'apiKey',
    'api_keys',
  ])('%s counts on its own, with a low-variety value too', name => {
    expect(refused(`${name}=${['Aa1', 'Aa1', 'Aa1', 'Aa1', 'Aa'].join('')}`)).toBe(true);
  });

  test('token, secret and password names are as before', () => {
    for (const name of ['ACME_TOKEN', 'client_secret', 'DB_PASSWORD']) expect(refused(`${name}=${KEY}`)).toBe(true);
  });

  test('a value that ends like a file or starts with id_ is a place', () => {
    for (const value of ['release.pem', 'deploy.key', 'id_ed25519_work', 'signing2026.pub', 'creds2026Ab.json'])
      expect(refused(`ACME_API_KEY=${value}`)).toBe(false);
  });
});

describe('the older name tests stay as wide as they were', () => {
  test('the flag rule and the mask still name every key-ending name a credential', () => {
    for (const name of ['CACHE_KEY', 'PUBLIC_KEY', 'hotkey', 'SSH_KEY', 'primary_key', 'HOST_KEY'])
      expect(namesCredential(name)).toBe(true);
  });

  test('the flag rule still refuses a key-shaped value after a flag named for a cache key', () => {
    expect(findFlagSecrets({ args: ['--cache-key', KEY] }).length).toBeGreaterThan(0);
  });
});

describe('the text of a person own rules at an import', () => {
  const rules = (...lines: string[]): string => lines.join('\n');

  test('a text of ordinary lines, with every line from the review, is written as it is', () => {
    expect(
      refusedTextLine(
        rules(
          '# Rules',
          'cache-key: node-modules-v2',
          'hotkey: Ctrl+Shift+K',
          'primary key: customer_id_v2',
          'Use `fy secret set NAME` and write ${secret:NAME}.',
          'token: Sha256Digest',
        ),
      ),
    ).toBeUndefined();
  });

  test('one line that holds a key beside its word is named by line and by name, never by value', () => {
    const found = refusedTextLine(rules('# Rules', 'be kind', `OPENAI_KEY=${KEY}`, 'be brief'));
    expect(found).toEqual({ line: 3, name: 'OPENAI_KEY' });
    expect(JSON.stringify(found)).not.toContain(KEY);
  });

  test('a line an older rule refuses is named by its line too, with no name', () => {
    expect(refusedTextLine(rules('# Rules', `run srv --api-key ${KEY}`))).toEqual({ line: 2 });
  });

  test('a Windows line ending does not move the line', () => {
    expect(refusedTextLine(`one\r\ntwo\r\nACME_SERVICE_TOKEN=${KEY}\r\n`)).toEqual({
      line: 3,
      name: 'ACME_SERVICE_TOKEN',
    });
  });
});

describe('what an import leaves out of settings and servers: only the refused value, in its own place', () => {
  const allow = [
    'Bash(ls)',
    `Bash(curl -H "Authorization: Bearer ${KEY}" https://api.example.test/*)`,
    `Bash(API_TOKEN=${KEY} npm run deploy:*)`,
    'Bash(git status)',
  ];
  const deny = ['Bash(rm -rf:*)', 'Read(.env)'];

  test('a refused entry of a list goes alone; the deny list beside it stays whole', () => {
    const { kept, left } = pruneRefused({ permissions: { allow, deny }, theme: 'dark' });
    expect(kept).toEqual({ permissions: { allow: ['Bash(ls)', 'Bash(git status)'], deny }, theme: 'dark' });
    expect(left.map(item => item.place)).toEqual(['permissions.allow, entry 2', 'permissions.allow, entry 3']);
    expect(left.map(item => item.name)).toEqual(['Authorization', 'API_TOKEN']);
    expect(JSON.stringify(left)).not.toContain(KEY);
  });

  test('a refused top-level setting goes alone, with a note naming its place', () => {
    const { kept, left } = pruneRefused({ model: 'opus', apiKeyHelper: 'x', nested: { OPENAI_KEY: KEY, keep: 'me' } });
    expect(kept).toEqual({ model: 'opus', apiKeyHelper: 'x', nested: { keep: 'me' } });
    expect(left.map(item => item.place)).toEqual(['nested.OPENAI_KEY']);
  });

  test('a list refused only as a whole (a flag and its value in two entries) goes whole, once', () => {
    const { kept, left } = pruneRefused({ args: ['-u', `acme:${KEY}`], other: 1 });
    expect(left.map(item => item.place)).toEqual(['args']);
    expect(kept).toEqual({ other: 1 });
  });

  test('a list whose rest is refused only together goes whole, not entry by entry', () => {
    const { kept, left } = pruneRefused({ args: [`API_TOKEN=${KEY}`, '--api-key', KEY, '--fine'], other: 1 });
    expect(left.map(item => item.place)).toEqual(['args']);
    expect(kept).toEqual({ other: 1 });
  });

  test('a map entry whose NAME is the key is said as "an entry", never by the key', () => {
    const named = ['sk', 'ant', 'api03', KEY].join('-');
    const { left } = pruneRefused({ m: { [named]: 'x', keep: 'me' } });
    expect(left.map(item => item.place)).toEqual(['m.an entry']);
    expect(JSON.stringify(left)).not.toContain(KEY);
  });

  test('a document with nothing refused comes back as it is', () => {
    const settings = { permissions: { allow: ['Bash(ls)'], deny }, model: 'opus' };
    const { kept, left } = pruneRefused(settings);
    expect(kept).toEqual(settings);
    expect(left).toEqual([]);
  });

  test('the name of a variable in capitals is no key', () => {
    expect(refusedAt('api_key', 'DEEPSEEK_API_KEY_2')).toBeUndefined();
    expect(refusedAt('api_key', ['A9F3K2L8', 'Q7W2E4R6', 'Z1X8C5V3'].join('_'))).toBeDefined();
    expect(refusedAt('api_key', KEY)).toBeDefined();
  });
});

describe('the whole text is judged as the write judges it', () => {
  test.each(['password:\n  KEYHERE', 'Authorization:\n Bearer KEYHERE'])('%j is refused here too', text => {
    expect(refusedTextLine(text.replace('KEYHERE', KEY))).toBeDefined();
  });
});
