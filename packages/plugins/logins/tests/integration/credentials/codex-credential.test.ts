/**
 * `logins:openai`'s `credential()` against Logins' REAL owned store and the kernel's REAL roots port, on a temporary
 * FY_HOME with fake tokens: it answers a shared credential only for a signed-in, owned Codex login, says why in one
 * sentence otherwise, renews only a login whose token is due (and says "needs approval" if that is refused), and the file it
 * shares is the one Codex's ferret home is linked to.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import {
  link,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { FencedPath, RootsPort } from '@ferretry/kernel/contract';
import { ensureInternalRootBases, type HostFs, nodeFs, rootsPortFor } from '@ferretry/kernel/host';
import type { LoginFile } from '../../../contract/index.ts';
import { sampleLogin } from '../../../contract/testing/index.ts';
import { codexCredentialSource } from '../../../daemon/adapters/credentials/codex-credential.ts';
import { OwnedLoginStore } from '../../../daemon/adapters/credentials/owned-store.ts';
import { loginKinds } from '../../../daemon/lib/kinds.ts';
import { classifyCredential } from '../../../daemon/lib/shared/identity.ts';

const NOW = Date.parse('2026-10-16T09:00:00Z');
const jwt = (claims: unknown) => `fixture.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.fixture`;
const TOKENS = {
  tokens: {
    access_token: jwt({ exp: (NOW + 3_600_000) / 1_000 }),
    refresh_token: 'refresh-TESTONLY-credential',
    id_token: jwt({ email: 'codex@example.test' }),
    account_id: 'fixture-account',
  },
  last_refresh: new Date(NOW).toISOString(),
};

const FILES = new Map<string, LoginFile>([
  ['team', { harness: 'codex', store: 'ferretry' } as LoginFile],
  ['mine', { harness: 'codex', store: 'host' } as LoginFile],
  ['work', { harness: 'claude-code', store: 'ferretry' } as LoginFile],
]);

const homes: string[] = [];
afterEach(async () => {
  await Promise.all(homes.splice(0).map(home => rm(home, { recursive: true, force: true })));
});

/** How the fake host Codex home looks: a plain `auth.json`, none, a link in its place, a second name, or no home named at all. */
type HostShape = 'plain' | 'absent' | 'linked' | 'second-name' | 'unnamed';

async function fixture(
  options: {
    readonly status?: 'ready' | 'needs_sign_in';
    readonly seed?: (credentials: string) => Promise<void>;
    readonly host?: HostShape;
  } = {},
) {
  const fyHome = await mkdtemp(join(tmpdir(), 'logins-codex-credential-'));
  homes.push(fyHome);
  const base = join(fyHome, 'state', 'logins', 'credentials');
  await mkdir(join(base, 'team'), { recursive: true, mode: 0o700 });
  // The person's own Codex home: a FIXTURE, never the real one. Its `auth.json` holds fake tokens.
  // (outside FY_HOME, as the real one is: the kernel's fence refuses a host file inside the state home)
  const hostRoot = await mkdtemp(join(tmpdir(), 'logins-codex-host-'));
  homes.push(hostRoot);
  const hostHome = join(hostRoot, '.codex');
  const hostAuth = join(hostHome, 'auth.json');
  await mkdir(hostHome, { recursive: true, mode: 0o700 });
  const shape = options.host ?? 'plain';
  if (shape === 'plain' || shape === 'second-name') await writeFile(hostAuth, JSON.stringify(TOKENS), { mode: 0o600 });
  if (shape === 'second-name') await link(hostAuth, join(hostHome, 'second-name'));
  if (shape === 'linked') {
    await writeFile(join(hostHome, 'elsewhere.json'), JSON.stringify(TOKENS), { mode: 0o600 });
    await symlink(join(hostHome, 'elsewhere.json'), hostAuth);
  }
  // Every way the daemon could look INSIDE the host file is recorded: a read of its contents is a failure of the contract.
  const hostReads: string[] = [];
  const base0 = nodeFs(() => 'fixture');
  const fs: HostFs = {
    ...base0,
    readText: async path => {
      if (path.startsWith(hostHome)) hostReads.push(`readText ${path}`);
      return await base0.readText(path);
    },
    readBytes: async path => {
      if (path.startsWith(hostHome)) hostReads.push(`readBytes ${path}`);
      return await base0.readBytes(path);
    },
    openRead: async path => {
      const opened = await base0.openRead(path);
      if (!path.startsWith(hostHome)) return opened;
      return {
        ...opened,
        read: async limit => {
          hostReads.push(`read ${path}`);
          return await opened.read(limit);
        },
        readWindow: async (offset, length) => {
          hostReads.push(`readWindow ${path}`);
          return await opened.readWindow(offset, length);
        },
      };
    },
  };
  await ensureInternalRootBases(fs, { home: fyHome, plugin: 'codex' }, ['agent-homes']);
  const port = (plugin: string, declared: Parameters<typeof rootsPortFor>[2], shareCredentials?: readonly string[]) =>
    rootsPortFor(fs, { home: fyHome, plugin, worktrees: `${fyHome}-worktrees` }, declared, () => undefined, {
      privateFiles: ['state/logins/credentials'],
      ...(shareCredentials === undefined ? {} : { shareCredentials }),
      hostCodexHome: () => (shape === 'unnamed' ? undefined : hostHome),
    });
  const logins: RootsPort = port('logins', ['credentials'], ['auth.json']);
  const codex: RootsPort = port('codex', ['agent-homes']);
  if (options.seed === undefined)
    await writeFile(join(base, 'team', 'auth.json'), JSON.stringify(TOKENS), { mode: 0o600 });
  else await options.seed(base);
  const store = new OwnedLoginStore(logins.root('credentials'), () => NOW);
  const catalog = store.catalog(() => FILES);
  const source = codexCredentialSource({ catalog, store, roots: logins });
  const refreshes: string[] = [];
  const word = options.status ?? 'ready';
  const view = (id: string) =>
    sampleLogin(id, {
      status: {
        word,
        label: word === 'ready' ? 'Ready' : 'Sign in',
        reason: word === 'ready' ? 'access_current' : 'access_expired_no_refresh',
        explanation: word === 'ready' ? 'The access token is current.' : 'The access token has expired.',
        lastCheckInconclusive: false,
      },
    });
  const kinds = loginKinds({
    clock: { sleep: async () => undefined },
    files: () => FILES,
    launchStore: async () => ({ kind: 'none' as const }),
    view: async id => view(id),
    check: async id => {
      refreshes.push(id);
      return view(id);
    },
    startSignIn: async () => {
      throw new Error('not used');
    },
    signInStatus: async () => {
      throw new Error('not used');
    },
    credentialProblem: id => source.problem(id),
    shareCredential: id => source.share(id),
  });
  return { fyHome, base, codex, kinds, refreshes, source, store, logins, hostHome, hostAuth, hostReads };
}

describe('logins:openai credential()', () => {
  test('a signed-in owned Codex login answers a shared credential that links into a ferret home', async () => {
    const f = await fixture();

    const answer = await f.kinds.openai.credential?.('team', 'codex');

    expect(answer?.kind).toBe('file');
    if (answer?.kind !== 'file') throw new Error('expected a file answer');
    expect(JSON.stringify(answer)).toBe('{"kind":"file","credential":{"credential":"auth.json"}}');
    expect(JSON.stringify(answer)).not.toContain(f.fyHome);
    const home = f.codex.root('agent-homes', { subfolder: 'fern' });
    const at = home.resolve('auth.json');
    if (!at.ok) throw new Error(at.error);
    await home.linkCredential(answer.credential, at.value as FencedPath);
    const placed = join(f.fyHome, 'state', 'codex', 'agent-homes', 'fern', 'auth.json');
    expect((await lstat(placed)).isSymbolicLink()).toBe(true);
    expect(await readlink(placed)).toBe(join(f.base, 'team', 'auth.json'));
    expect(JSON.parse(await readFile(placed, 'utf8'))).toEqual(TOKENS);
  });

  test('a Codex key sign-in (auth_mode apikey with a non-empty key) is a sign-in too', async () => {
    const f = await fixture({
      seed: async base => {
        await writeFile(
          join(base, 'team', 'auth.json'),
          JSON.stringify({ OPENAI_API_KEY: 'fake-key', auth_mode: 'apikey' }),
          { mode: 0o600 },
        );
      },
    });
    expect((await f.kinds.openai.credential?.('team', 'codex'))?.kind).toBe('file');
  });

  test('it never renews: the refresh path is not touched by any answer', async () => {
    const f = await fixture();
    await f.kinds.openai.credential?.('team', 'codex');
    await f.kinds.openai.credential?.('team', 'claude-code');
    await f.kinds.openai.credential?.('mine', 'codex');
    expect(f.refreshes).toEqual([]);
  });

  test('a login with no sign-in file is unavailable, in a sentence that names it and tells the remedy', async () => {
    const f = await fixture({ seed: async () => undefined });
    const answer = await f.kinds.openai.credential?.('team', 'codex');
    expect(answer).toEqual({
      kind: 'unavailable',
      sentence: 'the login team is not signed in; sign it in from Logins and start the ferret again',
    });
  });

  test('an empty file and a file without tokens are unavailable, naming the login', async () => {
    for (const body of ['', '{}', '[]', 'not json', JSON.stringify({ OPENAI_API_KEY: '' })]) {
      const f = await fixture({
        seed: async base => {
          await writeFile(join(base, 'team', 'auth.json'), body, { mode: 0o600 });
        },
      });
      const answer = await f.kinds.openai.credential?.('team', 'codex');
      expect(answer?.kind).toBe('unavailable');
      expect(answer?.kind === 'unavailable' ? answer.sentence : '').toContain('team');
    }
  });

  test('a login the status says needs signing in is unavailable with the explanation', async () => {
    const f = await fixture({ status: 'needs_sign_in' });
    const answer = await f.kinds.openai.credential?.('team', 'codex');
    expect(answer).toEqual({
      kind: 'unavailable',
      sentence: 'the login team needs signing in: The access token has expired.',
    });
  });

  test('a harness other than Codex is unavailable', async () => {
    const f = await fixture();
    const answer = await f.kinds.openai.credential?.('team', 'claude-code');
    expect(answer).toEqual({ kind: 'unavailable', sentence: 'the login team is spent by Codex only' });
  });

  test('a login of another kind is refused, and only the openai kind has a credential at all', async () => {
    const f = await fixture();
    await expect(f.kinds.openai.credential?.('work', 'codex')).rejects.toThrow('no openai login named work');
    for (const kind of ['anthropic', 'api-key', 'proxy', 'endpoint'] as const)
      expect(f.kinds[kind].credential).toBeUndefined();
  });

  test('F2: a file with a second name is unavailable, in one sentence that says what to remove and names no path', async () => {
    const f = await fixture({
      seed: async base => {
        await writeFile(join(base, 'team', 'auth.json'), JSON.stringify(TOKENS), { mode: 0o600 });
        const { link } = await import('node:fs/promises');
        await link(join(base, 'team', 'auth.json'), join(dirname(base), 'second-name'));
      },
    });
    const answer = await f.kinds.openai.credential?.('team', 'codex');
    expect(answer).toEqual({
      kind: 'unavailable',
      sentence:
        'the sign-in file of the login team is not a plain file with a single name (another link to it exists, or it is itself a link); remove the extra link, or sign the login out and in again from Logins, then start the ferret again',
    });
    expect(JSON.stringify(answer)).not.toContain(f.fyHome);
  });
});

describe('codexCredentialSource asked directly, as the other callers of the port ask it', () => {
  test('a Claude login in an owned store is not a Codex sign-in, and the kernel is not asked to share its file', async () => {
    const f = await fixture();
    expect(await f.source.problem('work')).toBe('the login work is not a Codex sign-in');
  });

  test('a host Codex login is usable, and a login nobody knows has nothing to share', async () => {
    const f = await fixture();
    expect(await f.source.problem('mine')).toBeUndefined();
    expect(typeof (await f.source.share('mine'))).toBe('object');
    expect(await f.source.share('nobody')).toBeUndefined();
  });

  test('a host login of another harness is not shared as Codex', async () => {
    const f = await fixture();
    const claudeHost = {
      entry: async () =>
        ({ resolution: { harness: 'claude', store: 'host', unavailable: 'x' } }) as Awaited<
          ReturnType<Parameters<typeof codexCredentialSource>[0]['catalog']['entry']>
        >,
    };
    const source = codexCredentialSource({ catalog: claudeHost, store: f.store, roots: f.logins });
    expect(await source.share('mine')).toBeUndefined();
  });
});

/**
 * `store: host`: the person's OWN Codex sign-in, over the REAL kernel roots port and a FAKE host home (a temp folder with a
 * fake `auth.json`). It is linked into the ferret's home in place (the ferret's Codex refreshes through the link into the
 * person's own file), and no code of ours opens it, copies it or writes anything of it under Logins' own state.
 */
describe('a host Codex login (store: host)', () => {
  const NEEDS = 'the login mine needs sign-in: run codex login in your terminal, then start the ferret again';

  test("credential() answers a file that links the person's own auth.json into the ferret home, in place", async () => {
    const f = await fixture();
    const before = await readdir(f.base);

    const answer = await f.kinds.openai.credential?.('mine', 'codex');

    expect(answer?.kind).toBe('file');
    if (answer?.kind !== 'file') throw new Error('expected a file answer');
    expect(JSON.stringify(answer)).toBe('{"kind":"file","credential":{"credential":"auth.json"}}');
    expect(JSON.stringify(answer)).not.toContain(f.hostHome);
    const home = f.codex.root('agent-homes', { subfolder: 'fern' });
    const at = home.resolve('auth.json');
    if (!at.ok) throw new Error(at.error);
    await home.linkCredential(answer.credential, at.value as FencedPath);
    const placed = join(f.fyHome, 'state', 'codex', 'agent-homes', 'fern', 'auth.json');
    expect((await lstat(placed)).isSymbolicLink()).toBe(true);
    expect(await readlink(placed)).toBe(await realpath(f.hostAuth));

    // A fake `codex` that echoes the CODEX_HOME it was launched with and the sign-in it finds there, then refreshes it in
    // place the way Codex does (open + truncate + write through the path).
    const fake = join(f.fyHome, 'codex');
    await writeFile(
      fake,
      '#!/bin/sh\nprintf "%s\\n" "$CODEX_HOME"\ncat "$CODEX_HOME/auth.json"\nprintf refreshed > "$CODEX_HOME/auth.json"\n',
      {
        mode: 0o700,
      },
    );
    const ran = Bun.spawn([fake], {
      env: { PATH: process.env.PATH ?? '', CODEX_HOME: dirname(placed) },
      stdout: 'pipe',
    });
    const out = await new Response(ran.stdout).text();
    await ran.exited;
    expect(out).toBe(`${dirname(placed)}\n${JSON.stringify(TOKENS)}`);
    // Shared in place: the refresh went through the link into the person's own file, and no copy exists anywhere else.
    expect(await readFile(f.hostAuth, 'utf8')).toBe('refreshed');
    expect(await readdir(f.base)).toEqual(before);
    expect(await readdir(join(f.base, 'team'))).toEqual(['auth.json']);
    expect(await readdir(dirname(placed))).toEqual(['auth.json']);
  });

  test('nobody opens or reads the host file: the status, the problem check and the share only name it', async () => {
    const f = await fixture();
    await f.kinds.openai.credential?.('mine', 'codex');
    await f.source.problem('mine');
    await f.source.share('mine');
    const entry = await f.store.catalog(() => FILES).entry('mine');
    expect('unavailable' in entry.resolution).toBe(true);
    expect(f.hostReads).toEqual([]);
    expect(f.refreshes).toEqual([]);
  });

  test('a missing, linked, second-named or unnamed host sign-in reads as signed out, never as a crash', async () => {
    for (const host of ['absent', 'linked', 'second-name', 'unnamed'] as const) {
      const f = await fixture({ host });
      expect(await f.source.problem('mine')).toBe(NEEDS);
      expect(await f.kinds.openai.credential?.('mine', 'codex')).toEqual({ kind: 'unavailable', sentence: NEEDS });
      expect(f.hostReads).toEqual([]);
    }
  });
});

/**
 * The launch-time renewal, over the REAL sign-in file: the status the hook reads is classified from the bytes on disk
 * (`classifyCredential`, as the status service does), and the renewal is a fake refresh that rewrites that file the way
 * the harness does. So what the test proves is what a ferret's linked home would find after the start.
 */
describe('logins:openai credential() renews a due token before the ferret starts', () => {
  const EXPIRED = {
    tokens: {
      access_token: jwt({ exp: (NOW - 3_600_000) / 1_000 }),
      refresh_token: 'refresh-TESTONLY-credential',
      id_token: jwt({ email: 'codex@example.test' }),
      account_id: 'fixture-account',
    },
    last_refresh: new Date(NOW - 86_400_000).toISOString(),
  };

  async function renewing(
    stored: unknown,
    renew: (file: string) => Promise<void>,
  ): Promise<{
    readonly f: Awaited<ReturnType<typeof fixture>>;
    readonly kinds: ReturnType<typeof loginKinds>;
    readonly renewals: string[];
  }> {
    const f = await fixture({
      seed: async base => {
        await writeFile(join(base, 'team', 'auth.json'), JSON.stringify(stored), { mode: 0o600 });
      },
    });
    const file = join(f.base, 'team', 'auth.json');
    const renewals: string[] = [];
    const view = async (id: string) => {
      const state = classifyCredential('codex', { outcome: 'found', blob: await readFile(file, 'utf8') }, NOW).state;
      const word = state === 'valid' ? 'ready' : state === 'refreshable' ? 'refresh_due' : 'needs_sign_in';
      return sampleLogin(id, {
        status: {
          word,
          label: word,
          reason:
            word === 'ready'
              ? 'access_current'
              : word === 'refresh_due'
                ? 'access_expired_refreshable'
                : 'refresh_expired',
          explanation: word === 'needs_sign_in' ? 'The refresh token expired.' : 'The access token is current.',
          lastCheckInconclusive: false,
        },
      });
    };
    const kinds = loginKinds({
      clock: { sleep: async () => undefined },
      files: () => FILES,
      launchStore: async () => ({ kind: 'none' as const }),
      view,
      check: async id => {
        renewals.push(id);
        await renew(file);
        return await view(id);
      },
      startSignIn: async () => {
        throw new Error('not used');
      },
      signInStatus: async () => {
        throw new Error('not used');
      },
      credentialProblem: id => f.source.problem(id),
      shareCredential: id => f.source.share(id),
    });
    return { f, kinds, renewals };
  }

  test('a due login is renewed first, and the file the ferret home links to is the renewed one', async () => {
    const { f, kinds, renewals } = await renewing(EXPIRED, async file => {
      await writeFile(file, JSON.stringify(TOKENS), { mode: 0o600 });
    });

    const answer = await kinds.openai.credential?.('team', 'codex');

    expect(renewals).toEqual(['team']);
    expect(answer?.kind).toBe('file');
    expect(JSON.parse(await readFile(join(f.base, 'team', 'auth.json'), 'utf8'))).toEqual(TOKENS);
  });

  test('a fresh login is not renewed at all', async () => {
    const { kinds, renewals } = await renewing(TOKENS, async () => {
      throw new Error('a fresh login must not be renewed');
    });

    expect((await kinds.openai.credential?.('team', 'codex'))?.kind).toBe('file');
    expect(renewals).toEqual([]);
  });

  test('a due login whose renewal the provider refused (the refresh token is now gone) is "needs approval", at the start', async () => {
    const { f, kinds, renewals } = await renewing(EXPIRED, async file => {
      await writeFile(file, JSON.stringify({ tokens: { ...EXPIRED.tokens, refresh_token: '' } }), { mode: 0o600 });
    });

    const answer = await kinds.openai.credential?.('team', 'codex');

    expect(renewals).toEqual(['team']);
    expect(answer).toEqual({
      kind: 'unavailable',
      sentence:
        'the login team needs approval in a browser before a ferret can start on it: The refresh token expired.',
    });
    expect(JSON.stringify(answer)).not.toContain(f.fyHome);
    expect(JSON.stringify(answer)).not.toContain('TESTONLY');
  });

  test('a due login whose renewal could not run still starts, and the answer carries nothing of the failure', async () => {
    const { f, kinds, renewals } = await renewing(EXPIRED, async () => {
      throw new Error('could not spawn codex under /somewhere/private');
    });

    const answer = await kinds.openai.credential?.('team', 'codex');

    expect(renewals).toEqual(['team']);
    expect(JSON.stringify(answer)).toBe('{"kind":"file","credential":{"credential":"auth.json"}}');
    expect(JSON.stringify(answer)).not.toContain(f.fyHome);
  });
});
