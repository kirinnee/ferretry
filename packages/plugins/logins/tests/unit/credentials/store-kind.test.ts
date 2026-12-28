/** What a sign-in's store holds, in one word: every row is what the tool itself was seen to take from such a store. */
import { describe, expect, test } from 'bun:test';
import type { FencedPath } from '@ferretry/kernel/contract';
import { readSignInKinds, type StoreKindPorts } from '../../../daemon/adapters/credentials/store-kinds.ts';
import { keychainKind, kindOfStore } from '../../../daemon/lib/credentials/store-kind.ts';

const found = (value: unknown) =>
  ({ outcome: 'found', blob: typeof value === 'string' ? value : JSON.stringify(value) }) as const;
const tokens = { access_token: 'made-up', refresh_token: 'made-up', account_id: 'made-up' };

describe('Codex', () => {
  const key = 'made-up-key';
  test.each([
    ['a key', { OPENAI_API_KEY: key }, 'key'],
    ['a key and its mode', { auth_mode: 'apikey', OPENAI_API_KEY: key }, 'key'],
    ['a key and a field nobody knows', { OPENAI_API_KEY: key, later: 1 }, 'key'],
    ['an account', { tokens }, 'account'],
    ['an account and its mode', { auth_mode: 'chatgpt', tokens }, 'account'],
    ['both: the key goes out', { OPENAI_API_KEY: key, tokens }, 'key'],
    ['both, and the mode says key', { auth_mode: 'apikey', OPENAI_API_KEY: key, tokens }, 'key'],
    ['both, and the mode says account', { auth_mode: 'chatgpt', OPENAI_API_KEY: key, tokens }, 'account'],
    ['a mode for what is not there', { auth_mode: 'chatgpt', OPENAI_API_KEY: key }, 'none'],
    ['the other mode for what is not there', { auth_mode: 'apikey', tokens }, 'none'],
    ['a mode nobody knows', { auth_mode: 'later', OPENAI_API_KEY: key }, 'unclear'],
    ['a mode in capitals', { auth_mode: 'ApiKey', OPENAI_API_KEY: key }, 'unclear'],
    ['an empty key', { OPENAI_API_KEY: '' }, 'none'],
    ['nothing', {}, 'none'],
    ['text that is no document', '{"OPENAI_API_KEY": "made-up', 'unclear'],
    ['a list', [], 'unclear'],
  ] as const)('%s', (_what, value, kind) => {
    expect(kindOfStore('codex', found(value))).toBe(kind);
  });

  test('no file is none, a file nobody can read is unclear', () => {
    expect(kindOfStore('codex', { outcome: 'absent' })).toBe('none');
    expect(kindOfStore('codex', { outcome: 'unreadable', reason: 'closed' })).toBe('unclear');
  });
});

describe('Claude Code', () => {
  test.each([
    ['an account', { claudeAiOauth: { accessToken: 'made-up' } }, 'account'],
    ['an account that can only be renewed', { claudeAiOauth: { refreshToken: 'made-up' } }, 'account'],
    ['an account with nothing in it', { claudeAiOauth: { accessToken: '' } }, 'none'],
    ['nobody', { claudeAiOauth: null, mcpOAuth: {} }, 'none'],
    ['an account of another shape', { claudeAiOauth: 'made-up' }, 'unclear'],
    ['text that is no document', 'made-up', 'unclear'],
  ] as const)('%s', (_what, value, kind) => {
    expect(kindOfStore('claude', found(value))).toBe(kind);
  });

  test('no file is none, a file nobody can read is unclear', () => {
    expect(kindOfStore('claude', { outcome: 'absent' })).toBe('none');
    expect(kindOfStore('claude', { outcome: 'unreadable', reason: 'closed' })).toBe('unclear');
  });

  test('where the sign-in may lie in the keychain, the account file of the store says it', () => {
    expect(keychainKind('none', '{"oauthAccount":{"emailAddress":"a@example.com"}}')).toBe('account');
    expect(keychainKind('none', '{"theme":"dark"}')).toBe('none');
    expect(keychainKind('none', '{"oauthAccount":null}')).toBe('none');
    expect(keychainKind('none', '{')).toBe('unclear');
    expect(keychainKind('none', '[]')).toBe('unclear');
    expect(keychainKind('none', undefined)).toBe('none');
    expect(keychainKind('account', '{"theme":"dark"}')).toBe('account');
  });
});

describe('the stores of this computer', () => {
  const HOST_ACCOUNT = '{"oauthAccount":{"emailAddress":"host@example.com"}}';
  const read = async (files: Record<string, string | Error>, over: Partial<StoreKindPorts> = {}) => {
    const entry = (id: string, resolution: object) => ({ id, resolution: { harness: 'claude', ...resolution } });
    return await readSignInKinds({
      roots: {
        harnessFile: (path: string) => {
          const text = files[path];
          if (text instanceof Error) throw text;
          return {
            stat: async () => (text === undefined ? undefined : { size: text.length }),
            readText: async () => text,
          } as never;
        },
      },
      userHome: () => '/home/one',
      hasKeychain: () => false,
      entries: async () =>
        [
          entry('mine', { store: 'host', unavailable: 'read where it lies' }),
          entry('mine-codex', { store: 'host', harness: 'codex', unavailable: 'read where it lies' }),
          entry('kept', { store: 'ferretry', home: '/kept' as FencedPath }),
          entry('gone', { store: 'ferretry', unavailable: 'no folder' }),
          entry('variables', { store: 'environment' }),
        ] as never,
      owned: { material: async () => ({ outcome: 'absent' }), accountText: async () => '{"theme":"dark"}' },
      accountSource: () => ({}) as never,
      ...over,
    });
  };

  test('one word for each sign-in, and none for a login of variables', async () => {
    const files = {
      '/home/one/.claude/.credentials.json': '{"claudeAiOauth":{"accessToken":"made-up"}}',
      '/home/one/.codex/auth.json': '{"OPENAI_API_KEY":"made-up"}\n',
    };
    const kinds = await read(files);
    expect(kinds).toEqual({ mine: 'account', 'mine-codex': 'key', kept: 'none', gone: 'unclear' });
    expect(JSON.stringify(kinds)).not.toContain('made-up');
  });

  test('a file that is too large, or that nobody may open, is unclear and says nothing more', async () => {
    const kinds = await read({
      '/home/one/.claude/.credentials.json': 'x'.repeat(4 * 1024 * 1024),
      '/home/one/.codex/auth.json': new Error('/home/one/.codex/auth.json: closed'),
    });
    expect(kinds).toMatchObject({ mine: 'unclear', 'mine-codex': 'unclear' });
    expect((await read({ '/home/one/.codex/auth.json': ' \n' }))['mine-codex']).toBe('none');
  });

  test('on a Mac each store is asked by the account file that belongs to it, never by another one', async () => {
    const mac = { hasKeychain: () => true };
    expect(await read({ '/home/one/.claude.json': HOST_ACCOUNT }, mac)).toMatchObject({
      mine: 'account',
      kept: 'none',
    });
    const kept = { material: async () => ({ outcome: 'absent' }) as const, accountText: async () => HOST_ACCOUNT };
    expect(await read({ '/home/one/.claude.json': '{}' }, { ...mac, owned: kept })).toMatchObject({
      mine: 'none',
      'mine-codex': 'none',
      kept: 'account',
    });
    expect((await read({ '/home/one/.claude.json': '{' }, mac)).mine).toBe('unclear');
    expect((await read({ '/home/one/.claude.json': HOST_ACCOUNT })).mine).toBe('none');
    expect((await read({}, { ...mac, accountSource: () => undefined })).kept).toBe('none');
  });
});
