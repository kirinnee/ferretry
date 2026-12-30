/** What the store of each sign-in on this computer holds: the person's own files, and the folders Ferretry keeps. */
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FencedPath, RootName } from '@ferretry/kernel/contract';
import { nodeFs, rootsPortFor } from '@ferretry/kernel/host';
import { OwnedLoginStore } from '../../../daemon/adapters/credentials/owned-store.ts';
import { readSignInKinds, type StoreKindPorts } from '../../../daemon/adapters/credentials/store-kinds.ts';

const homes: string[] = [];
afterEach(async () => {
  await Promise.all(homes.splice(0).map(home => rm(home, { recursive: true, force: true })));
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

test('a store that Ferretry keeps is read where it lies, with the account file beside it', async () => {
  const home = await mkdtemp(join(tmpdir(), 'logins-store-kinds-'));
  homes.push(home);
  const base = join(home, 'state', 'logins', 'credentials');
  await mkdir(join(base, 'claude'), { recursive: true, mode: 0o700 });
  const roots = rootsPortFor(
    nodeFs(() => 'fixture'),
    { home, plugin: 'logins', worktrees: `${home}-worktrees` },
    ['credentials'] as readonly RootName[],
    () => undefined,
  );
  const store = new OwnedLoginStore(roots.root('credentials'), () => 0);
  const accountFile = join(base, 'claude', '.claude.json');
  expect(await store.accountText({ harness: 'claude', accountFile })).toBeUndefined();
  await writeFile(accountFile, '{"theme":"dark"}');
  expect(await store.accountText({ harness: 'claude', accountFile })).toBe('{"theme":"dark"}');
  expect(await store.accountText({ harness: 'codex' } as never)).toBeUndefined();
  const folder = join(base, 'claude');
  const resolution = {
    harness: 'claude',
    store: 'ferretry',
    ownedDirectory: folder,
    credentialFile: join(folder, '.credentials.json'),
  } as never;
  expect(await store.material(resolution)).toEqual({ outcome: 'absent' });
});
