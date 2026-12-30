import { describe, expect, test } from 'bun:test';
import { LOGIN_KINDS, type LoginFile } from '../../contract/index.ts';
import type { LaunchStore } from '../../daemon/lib/credentials/credentials-service.ts';
import { kindOf, loginKinds, notPlainFileSentence } from '../../daemon/lib/kinds.ts';
import { sampleLogin } from '../../contract/testing/index.ts';

const RAW = 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789';

const files = new Map<string, LoginFile>([
  ['work', { harness: 'claude-code', store: 'host' } as LoginFile],
  ['team', { harness: 'codex', store: 'ferretry' } as LoginFile],
  [
    'ds',
    {
      harness: 'claude-code',
      store: 'environment',
      preset: 'deepseek',
      env: {
        ANTHROPIC_AUTH_TOKEN: '${secret:DEEPSEEK_API_KEY}',
        ANTHROPIC_API_KEY: RAW,
        ANTHROPIC_BASE_URL: 'https://api.deepseek.com',
      },
    } as LoginFile,
  ],
]);

const STORE = '/fy/state/logins/credentials';
const kinds = loginKinds({
  clock: { sleep: async () => undefined },
  // What the credential service names for a Ferretry-kept Claude login; nothing for any other.
  launchStore: async (id): Promise<LaunchStore> =>
    id === 'work'
      ? { kind: 'owned', variables: { CLAUDE_SECURESTORAGE_CONFIG_DIR: `${STORE}/work` }, usable: true }
      : { kind: 'none' },
  files: () => files,
  view: async id => sampleLogin(id),
  check: async id => sampleLogin(id),
  startSignIn: async () => {
    throw new Error('not used');
  },
  signInStatus: async () => {
    throw new Error('not used');
  },
  credentialProblem: async () => undefined,
  shareCredential: async () => undefined,
});

describe('an own account of a tool that signs in by itself', () => {
  const asked: string[] = [];
  const own = loginKinds({
    clock: { sleep: async () => undefined },
    files: () => files,
    toolLogins: {
      has: id => id === 'kiro-work',
      credential: async (id, harness) => {
        asked.push(`${harness} ${id}`);
        return { kind: 'unavailable', sentence: 'The Kiro account kiro-work is switched off' };
      },
    },
    view: async id => sampleLogin(id),
    check: async id => sampleLogin(id),
    launchStore: async (): Promise<LaunchStore> => ({ kind: 'none' }),
    startSignIn: async () => {
      throw new Error('not used');
    },
    signInStatus: async () => {
      throw new Error('not used');
    },
    credentialProblem: async () => undefined,
    shareCredential: async () => undefined,
  });

  test('one kind holds it; it hands a launch its own lent file or its own refusal, and no variable, key or quota', async () => {
    expect(LOGIN_KINDS.filter(kind => own[kind].holds('kiro-work'))).toEqual(['api-key']);
    expect(LOGIN_KINDS.filter(kind => own[kind].holds('kiro-gone'))).toEqual([]);
    const kind = own['api-key'];
    expect(await kind.env('kiro-work', 'kiro')).toEqual({});
    expect(await kind.quota?.('kiro-work')).toBeUndefined();
    expect(await kind.status('kiro-work')).toEqual({ state: 'signed-in' });
    await expect(kind.signIn('kiro-work')).rejects.toThrow('the account kiro-work is signed in from Settings, Logins');
    expect(await kind.credential?.('kiro-work', 'kiro')).toEqual({
      kind: 'unavailable',
      sentence: 'The Kiro account kiro-work is switched off',
    });
    expect(asked).toEqual(['kiro kiro-work']);
  });

  test('a key login beside it stays what it was: no file, its own words', async () => {
    const kind = own['api-key'];
    expect(await kind.credential?.('ds', 'claude-code')).toEqual({ kind: 'none' });
    await expect(kind.signIn('ds')).rejects.toThrow('there is no api-key login named ds');
    expect(await own.endpoint.env('ds', 'claude-code')).toMatchObject({
      ANTHROPIC_AUTH_TOKEN: '${secret:DEEPSEEK_API_KEY}',
    });
    expect(asked).toHaveLength(1);
  });
});

describe('the five login kinds', () => {
  test('there is one per key the manifest takes, each saying which harnesses can spend it', () => {
    expect(Object.keys(kinds)).toEqual([...LOGIN_KINDS]);
    expect(kinds.anthropic.harnesses).toEqual(['claude-code']);
    expect(kinds.openai.harnesses).toEqual(['codex']);
  });

  test('a login is the kind of its harness when it is a sign-in, and of its preset when it is a key', () => {
    expect(kindOf(files.get('work') as LoginFile)).toBe('anthropic');
    expect(kindOf(files.get('team') as LoginFile)).toBe('openai');
    expect(kindOf(files.get('ds') as LoginFile)).toBe('endpoint');
  });

  test('env hands back references and plain settings and drops a value that looks like a secret', async () => {
    const env = await kinds.endpoint.env('ds', 'claude-code');

    expect(env).toEqual({
      ANTHROPIC_AUTH_TOKEN: '${secret:DEEPSEEK_API_KEY}',
      ANTHROPIC_BASE_URL: 'https://api.deepseek.com',
    });
    expect(JSON.stringify(env)).not.toContain(RAW);
  });

  test('Qwen Coding Plan spends the same reference under OpenCode’s native variable only for OpenCode', async () => {
    const env = { ANTHROPIC_AUTH_TOKEN: '${secret:FIXTURE_QWEN_KEY}' };
    files.set('qwen', { harness: 'claude-code', store: 'environment', preset: 'qwen-coding-plan', env } as LoginFile);
    try {
      expect(await kinds.endpoint.env('qwen', 'opencode')).toEqual({
        ...env,
        ALIBABA_CODING_PLAN_API_KEY: '${secret:FIXTURE_QWEN_KEY}',
      });
      expect(await kinds.endpoint.env('qwen', 'claude-code')).toEqual(env);
      await expect(kinds.endpoint.env('qwen', 'codex')).rejects.toThrow('cannot be spent');
    } finally {
      files.delete('qwen');
    }
  });

  test('exactly one kind holds a login: its own, never another’s, and none holds a name nobody wrote', () => {
    const holders = (login: string) => LOGIN_KINDS.filter(kind => kinds[kind].holds(login));

    expect(holders('work')).toEqual(['anthropic']);
    expect(holders('team')).toEqual(['openai']);
    expect(holders('ds')).toEqual(['endpoint']);
    expect(holders('ghost')).toEqual([]);
  });

  test('a sign-in kind refreshes through the check, and a key kind has nothing to refresh', async () => {
    expect(await kinds.openai.refresh?.('team')).toEqual({ state: 'signed-in' });
    expect(kinds.endpoint.refresh).toBeUndefined();
  });

  test('a sign-in login (OAuth) answers an empty environment: its credential is not env', async () => {
    expect(await kinds.anthropic.env('work', 'claude-code')).toEqual({});
    expect(await kinds.openai.env('team', 'codex')).toEqual({});
  });

  test('a signed-in Claude login launches with exactly its store variable, kept apart from the login file’s own env', async () => {
    expect(await kinds.anthropic.launchEnvironment?.('work', 'claude-code')).toEqual({
      ok: true,
      value: { CLAUDE_SECURESTORAGE_CONFIG_DIR: `${STORE}/work` },
    });
    expect(await kinds.anthropic.env('work', 'claude-code')).toEqual({});
  });

  test('F2: a sign-in file the kernel calls not_own is unavailable with the remedy sentence, and no path', async () => {
    const wedged = loginKinds({
      clock: { sleep: async () => undefined },
      credentialProblem: async () => undefined,
      shareCredential: async () => 'not_own',
      launchStore: async () => ({ kind: 'none' as const }),
      files: () => files,
      view: async id => sampleLogin(id),
      check: async id => sampleLogin(id),
      startSignIn: async () => {
        throw new Error('not used');
      },
      signInStatus: async () => {
        throw new Error('not used');
      },
    });

    const answer = await wedged.openai.credential?.('team', 'codex');

    expect(answer).toEqual({ kind: 'unavailable', sentence: notPlainFileSentence('team') });
    expect(answer?.kind === 'unavailable' ? answer.sentence : '').toContain('remove the extra link');
    expect(JSON.stringify(answer)).not.toContain('/');
  });

  test('a Claude login with no usable sign-in refuses with the sentence the check gave, not a signed-out pane', async () => {
    const signedOut = loginKinds({
      clock: { sleep: async () => undefined },
      launchStore: async (): Promise<LaunchStore> => ({
        kind: 'owned',
        variables: { CLAUDE_SECURESTORAGE_CONFIG_DIR: `${STORE}/work` },
        usable: true,
      }),
      credentialProblem: async () => undefined,
      shareCredential: async () => undefined,
      files: () => files,
      view: async id =>
        sampleLogin(id, {
          status: {
            word: 'needs_sign_in',
            label: 'Sign in',
            reason: 'access_expired_no_refresh',
            explanation: 'The access token has expired.',
            lastCheckInconclusive: false,
          },
        }),
      check: async id => sampleLogin(id),
      startSignIn: async () => {
        throw new Error('not used');
      },
      signInStatus: async () => {
        throw new Error('not used');
      },
    });

    const answered = await signedOut.anthropic.launchEnvironment?.('work', 'claude-code');

    expect(answered?.ok).toBe(false);
    if (answered === undefined || answered.ok) return;
    expect(answered.error).toContain('The access token has expired.');
    expect(answered.error).toContain('work');
  });

  test('only the Claude half of a Claude login has a store variable; Codex and environment logins add none here', async () => {
    expect(await kinds.anthropic.launchEnvironment?.('work', 'codex')).toEqual({ ok: true, value: {} });
    expect(await kinds.endpoint.launchEnvironment?.('ds', 'claude-code')).toBeUndefined();
    expect(kinds.openai.launchEnvironment).toBeUndefined();
    expect(kinds.proxy.launchEnvironment).toBeUndefined();
  });

  test('a kind refuses a login of another kind rather than answering for it', async () => {
    await expect(kinds.anthropic.status('team')).rejects.toThrow('no anthropic login named team');
  });

  test('a login the owner must sign in to again reads as signed out, with the sentence the check gave', async () => {
    const needsSignIn = (id: string) =>
      sampleLogin(id, {
        status: {
          word: 'needs_sign_in',
          label: 'Sign in',
          reason: 'access_expired_no_refresh',
          explanation: 'The access token has expired.',
          lastCheckInconclusive: false,
        },
      });
    const signedOut = loginKinds({
      clock: { sleep: async () => undefined },
      launchStore: async (): Promise<LaunchStore> => ({ kind: 'none' }),
      files: () => files,
      view: async id => needsSignIn(id),
      check: async id => needsSignIn(id),
      startSignIn: async () => {
        throw new Error('not used');
      },
      signInStatus: async () => {
        throw new Error('not used');
      },
      credentialProblem: async () => undefined,
      shareCredential: async () => undefined,
    });

    expect(await signedOut.anthropic.status('work')).toEqual({
      state: 'signed-out',
      sentence: 'The access token has expired.',
    });
    expect(await kinds.anthropic.status('work')).toEqual({ state: 'signed-in' });
  });
});

describe('the launch and credential answers when the store or the share cannot deliver', () => {
  const needsSignIn = (id: string) =>
    sampleLogin(id, {
      status: {
        word: 'needs_sign_in',
        label: 'Sign in',
        reason: 'access_expired_no_refresh',
        explanation: 'The access token has expired.',
        lastCheckInconclusive: false,
      },
    });
  const kindsWith = (more: Partial<Parameters<typeof loginKinds>[0]>) =>
    loginKinds({
      clock: { sleep: async () => undefined },
      launchStore: async () => ({ kind: 'none' as const }),
      files: () => files,
      view: async id => sampleLogin(id),
      check: async id => sampleLogin(id),
      startSignIn: async () => {
        throw new Error('not used');
      },
      signInStatus: async () => {
        throw new Error('not used');
      },
      credentialProblem: async () => undefined,
      shareCredential: async () => undefined,
      ...more,
    });

  test('a signed-in Claude login whose store holds nothing a harness can launch with refuses, quoting nothing', async () => {
    const unusable = kindsWith({
      launchStore: async (): Promise<LaunchStore> => ({
        kind: 'owned',
        variables: { CLAUDE_SECURESTORAGE_CONFIG_DIR: `${STORE}/work` },
        usable: false,
      }),
    });

    expect(await unusable.anthropic.launchEnvironment?.('work', 'claude-code')).toEqual({
      ok: false,
      error: 'the login work has sign-in material this build cannot use, so the ferret was not started',
    });
  });

  test('a Claude login whose store cannot be asked refuses with a fixed sentence, never the failure', async () => {
    const broken = kindsWith({
      launchStore: async () => {
        throw new Error(`cannot open ${STORE}/work`);
      },
    });

    const answered = await broken.anthropic.launchEnvironment?.('work', 'claude-code');

    expect(answered).toEqual({ ok: false, error: 'the login work could not be read, so the ferret was not started' });
    expect(JSON.stringify(answered)).not.toContain(STORE);
  });

  test('a Codex login the status says needs signing in is unavailable with the explanation, and nothing is shared', async () => {
    let shared = 0;
    const signedOut = kindsWith({
      view: async id => needsSignIn(id),
      shareCredential: async () => {
        shared += 1;
        return undefined;
      },
    });

    expect(await signedOut.openai.credential?.('team', 'codex')).toEqual({
      kind: 'unavailable',
      sentence: 'the login team needs signing in: The access token has expired.',
    });
    expect(shared).toBe(0);
  });

  const due = (id: string) =>
    sampleLogin(id, {
      status: {
        word: 'refresh_due',
        label: 'Refresh due',
        reason: 'access_expired_refreshable',
        explanation: 'The access token has expired. It renews itself the next time it is used.',
        lastCheckInconclusive: false,
      },
    });
  const SHARED = { credential: 'auth.json' } as unknown as Awaited<
    ReturnType<Parameters<typeof loginKinds>[0]['shareCredential']>
  >;

  test('a Codex login that is due renews BEFORE the file is shared, once, and the renewed login is then shared', async () => {
    const order: string[] = [];
    const renewing = kindsWith({
      view: async id => due(id),
      check: async id => {
        order.push(`check ${id}`);
        return sampleLogin(id);
      },
      shareCredential: async () => {
        order.push('share');
        return SHARED;
      },
    });

    const answer = await renewing.openai.credential?.('team', 'codex');

    expect(order).toEqual(['check team', 'share']);
    expect(answer?.kind === 'file' ? answer.credential : undefined).toBe(SHARED as never);
  });

  test('a Codex login that is fresh is never renewed: a launch spends no single-use token it does not need', async () => {
    let checks = 0;
    const fresh = kindsWith({
      check: async id => {
        checks += 1;
        return sampleLogin(id);
      },
      shareCredential: async () => SHARED,
    });

    expect((await fresh.openai.credential?.('team', 'codex'))?.kind).toBe('file');
    expect(checks).toBe(0);
  });

  test('a renewal the provider refused says "needs approval" at the start and shares nothing', async () => {
    let shared = 0;
    const refused = kindsWith({
      view: async id => due(id),
      check: async id => needsSignIn(id),
      shareCredential: async () => {
        shared += 1;
        return SHARED;
      },
    });

    expect(await refused.openai.credential?.('team', 'codex')).toEqual({
      kind: 'unavailable',
      sentence:
        'the login team needs approval in a browser before a ferret can start on it: The access token has expired.',
    });
    expect(shared).toBe(0);
  });

  test('a renewal that could not run never refuses the launch and quotes nothing of its failure', async () => {
    const wedged = kindsWith({
      view: async id => due(id),
      check: async () => {
        throw new Error(`cannot spawn codex at ${STORE}/team`);
      },
      shareCredential: async () => SHARED,
    });

    const answer = await wedged.openai.credential?.('team', 'codex');

    expect(answer?.kind).toBe('file');
    expect(JSON.stringify(answer)).not.toContain(STORE);
  });

  test('a renewal that leaves the login due still starts it: the harness renews its own file on first use', async () => {
    const still = kindsWith({
      view: async id => due(id),
      check: async id => due(id),
      shareCredential: async () => SHARED,
    });

    expect((await still.openai.credential?.('team', 'codex'))?.kind).toBe('file');
  });

  test('a Codex sign-in the kernel would not share is unavailable in a sentence naming the login', async () => {
    const refused = kindsWith({ shareCredential: async () => undefined });

    expect(await refused.openai.credential?.('team', 'codex')).toEqual({
      kind: 'unavailable',
      sentence: 'the sign-in file of the login team could not be shared with Codex',
    });
  });
});

describe('a signed-in Codex login whose file the kernel shares', () => {
  test('answers the shared credential itself, untouched, after the store and the status agree it is a sign-in', async () => {
    const shared = { credential: 'auth.json' } as unknown as Awaited<
      ReturnType<Parameters<typeof loginKinds>[0]['shareCredential']>
    >;
    const sharing = loginKinds({
      clock: { sleep: async () => undefined },
      launchStore: async () => ({ kind: 'none' as const }),
      files: () => files,
      view: async id => sampleLogin(id),
      check: async id => sampleLogin(id),
      startSignIn: async () => {
        throw new Error('not used');
      },
      signInStatus: async () => {
        throw new Error('not used');
      },
      credentialProblem: async () => undefined,
      shareCredential: async () => shared,
    });

    const answer = await sharing.openai.credential?.('team', 'codex');

    expect(answer?.kind).toBe('file');
    expect(answer?.kind === 'file' ? answer.credential : undefined).toBe(shared as never);
  });
});

describe('the account ids a Claude sign-in names', () => {
  const ids = { accountUuid: 'acct-1', organizationUuid: 'org-1' };
  const withIds = loginKinds({
    clock: { sleep: async () => undefined },
    launchStore: async (): Promise<LaunchStore> => ({ kind: 'none' }),
    accountIds: async id => (id === 'work' ? ids : undefined),
    files: () => files,
    view: async id => sampleLogin(id),
    check: async id => sampleLogin(id),
    startSignIn: async () => {
      throw new Error('not used');
    },
    signInStatus: async () => {
      throw new Error('not used');
    },
    credentialProblem: async () => undefined,
    shareCredential: async () => undefined,
  });

  test('a Claude harness is told the two ids of its login, and a login with none says nothing', async () => {
    expect(await withIds.anthropic.account?.('work', 'claude-code')).toEqual(ids);
    expect(await withIds.anthropic.account?.('other', 'claude-code')).toBeUndefined();
  });

  test('only Claude compares them: Codex, and a machine wired without the reader, get nothing', async () => {
    expect(await withIds.anthropic.account?.('work', 'codex')).toBeUndefined();
    expect(await kinds.anthropic.account?.('work', 'claude-code')).toBeUndefined();
    expect(withIds.openai.account).toBeUndefined();
    expect(withIds.endpoint.account).toBeUndefined();
  });
});
