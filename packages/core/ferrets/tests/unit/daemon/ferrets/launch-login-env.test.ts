import { describe, expect, test } from 'bun:test';
import { err, ok } from '@ferretry/std';
import { type Harness, type LaunchPart, PERSON_ORIGIN } from '../../../../contract/index.ts';
import {
  emptyChildEnvironment,
  FakeHarness,
  FakeRunner,
  fenced,
  ferretId,
  T0,
} from '../../../../contract/testing/index.ts';
import { FerretsService, type FerretsPorts } from '../../../../daemon/lib/ferrets/service.ts';
import { FerretRegistry } from '../../../../daemon/lib/registry/registry.ts';
import { FerretTokenDirectory } from '../../../../daemon/lib/tokens/tokens.ts';
import { NO_ASKS } from '../../../support/no-asks.ts';
import { ownRuleId, ownRuleParts } from '../../../../../../plugins/runtimes/daemon/lib/own-rules.ts';

/**
 * A ferret launch carries the environment of its login. The service asks the login-env port for it, merges it into the
 * child environment BEFORE the launch parts (so MCP, shell parts and `FY_*` keep precedence) and hands the Vault the
 * result, which resolves `${secret:}` references. Fake values only; nothing here reads a real home or a real login.
 */

type Env = Readonly<Record<string, string>>;

const SUBSCRIPTION_SENTENCE =
  'OpenCode refuses Anthropic subscription credentials; choose an API key or endpoint login';

function fixture(options: {
  readonly loginEnv?: FerretsPorts['loginEnv'];
  readonly loginLaunchEnv?: FerretsPorts['loginLaunchEnv'];
  readonly parts?: readonly LaunchPart[];
  readonly unknownSecrets?: readonly string[];
  readonly harness?: string;
  readonly subscriptionRefused?: boolean;
  /** The Vault refuses the launch on a resolved secret's own program limit, with this sentence. */
  readonly secretLimited?: string;
  /** The Vault admitted the program it was first told; the program asked again at the final start must be that one. */
  readonly admitsOnly?: boolean;
}) {
  const registry = new FerretRegistry([]);
  const tokens = new FerretTokenDirectory();
  const key = options.harness ?? 'claude-code';
  // OpenCode's two launch rules are what its harness declares; no other harness declares them.
  const harness: FakeHarness =
    key === 'opencode'
      ? Object.assign(new FakeHarness(key), { stagesRelaunch: true, subscriptionRefusal: SUBSCRIPTION_SENTENCE })
      : new FakeHarness(key);
  const runner = new FakeRunner();
  const asked: Env[] = [];
  const programs: (string | undefined)[] = [];
  const rechecked: string[] = [];
  let next = 0;
  const ports: FerretsPorts = {
    now: () => T0,
    newId: () => {
      next += 1;
      return ferretId(`f${next}`);
    },
    newName: taken => {
      for (let n = 1; ; n += 1) if (!taken(`fern${n}`)) return `fern${n}`;
    },
    save: async () => {},
    saveTokens: async () => {},
    harness: key => (key === harness.key ? harness : undefined),
    harnessKeys: () => [harness.key],
    runner: () => runner,
    decide: async () => ({ allow: true }),
    launchParts: () => [{ parts: async () => options.parts ?? [] }],
    sitrepSources: () => [],
    instructions: () => [],
    folder: path => ok(fenced(path)),
    changed: () => {},
    ...(options.loginEnv === undefined ? {} : { loginEnv: options.loginEnv }),
    ...(options.loginLaunchEnv === undefined ? {} : { loginLaunchEnv: options.loginLaunchEnv }),
    vault: {
      childEnvironment: async (_ferret, env, refuseSubscription, program) => {
        programs.push(program);
        // Told to refuse a subscription exactly when the harness declares its refusal sentence.
        expect(refuseSubscription).toBe((harness as Harness).subscriptionRefusal !== undefined);
        asked.push({ ...env });
        if (options.subscriptionRefused) return err({ unknown: [], code: 'subscription_login' });
        if (options.secretLimited !== undefined)
          return err({ unknown: [], code: 'secret_limited', sentence: options.secretLimited });
        const unknown = options.unknownSecrets ?? [];
        return unknown.length > 0 ? err({ unknown: [...unknown] }) : ok(emptyChildEnvironment());
      },
    },
    asks: NO_ASKS,
  };
  if (options.admitsOnly === true)
    ports.vault = {
      ...ports.vault,
      stillAdmitted: async (_env, program) => {
        rechecked.push(program);
        return program === programs[0]
          ? undefined
          : `API_KEY (project shop) may only be given to ${programs[0]}; ${program} is not it (the secret's program limit)`;
      },
    };
  return { asked, programs, rechecked, harness, runner, ports, service: new FerretsService(registry, tokens, ports) };
}

const env =
  (values: Env): NonNullable<FerretsPorts['loginEnv']> =>
  async () =>
    ok(values);

describe('a ferret launch carries its login’s environment', () => {
  test('records only secret NAMES from profile env, MCP config and launch env before resolution', async () => {
    const f = fixture({
      loginEnv: env({ PROFILE: '${secret:PROFILE_TOKEN}' }),
      parts: [
        { kind: 'env', env: { LOCAL: '${secret:ENV_TOKEN}' } },
        { kind: 'mcp', name: 'fixture', config: { env: { TOKEN: '${secret:MCP_TOKEN}' } } },
      ],
    });
    const recorded: (readonly string[])[] = [];
    f.ports.recordLaunchSecrets = async (_ferret, names) => {
      recorded.push(names);
    };
    const launched = await f.service.start(
      { folder: '/work', harness: 'claude-code', login: 'login', by: 'owner' },
      PERSON_ORIGIN,
    );
    expect(launched.ok).toBe(true);
    expect([...new Set(recorded[0])].sort()).toEqual(['ENV_TOKEN', 'MCP_TOKEN', 'PROFILE_TOKEN']);
    expect(JSON.stringify(recorded)).not.toContain('${secret:');
  });
  test('an owner cutoff after sealed replacement preflight still prevents the replacement from launching', async () => {
    const f = fixture({ harness: 'opencode' });
    let cutOff = false;
    f.ports.cutOffMark = {
      isCutOff: async () => cutOff,
      cutOff: async () => {
        cutOff = true;
      },
      restore: async () => {
        cutOff = false;
      },
    };
    const started = await f.service.start({ folder: '/work', harness: 'opencode', by: 'owner' }, PERSON_ORIGIN);
    if (!started.ok) throw new Error('fixture must start');
    const replaced = await f.service.resume(started.value, undefined, {
      origin: PERSON_ORIGIN,
      replaceLiveTerminal: true,
      committed: async () => {
        await f.ports.cutOffMark?.cutOff(started.value);
      },
    });
    expect(replaced).toMatchObject({ ok: false, error: { code: 'refused' } });
    if (!replaced.ok) expect(replaced.error.reason).toContain('owner cut off');
    expect(f.asked).toHaveLength(2);
    expect(f.harness.launched).toHaveLength(1);
    expect(f.runner.starts).toBe(1);
  });
  test('a permitted OpenCode replacement spends the already checked sealed environment once after releasing the old pane', async () => {
    const options = { harness: 'opencode', subscriptionRefused: false };
    const f = fixture(options);
    const started = await f.service.start({ folder: '/work', harness: 'opencode', by: 'owner' }, PERSON_ORIGIN);
    if (!started.ok) throw new Error('fixture must start');
    const before = await f.service.handle(started.value);
    expect(before).toBeDefined();
    const prepareHome = f.harness.prepareHome.bind(f.harness);
    f.harness.prepareHome = async spec => {
      // A second Vault check would now refuse: the launch must spend exactly the handle it preflighted.
      options.subscriptionRefused = true;
      expect(await f.runner.alive(before!)).toBe(false);
      return await prepareHome(spec);
    };
    const replaced = await f.service.resume(started.value, undefined, {
      origin: PERSON_ORIGIN,
      replaceLiveTerminal: true,
    });
    expect(replaced).toMatchObject({ ok: true });
    expect(f.asked).toHaveLength(2);
    expect(f.harness.launched).toHaveLength(2);
    const after = await f.service.handle(started.value);
    expect(after).not.toBe(before);
    expect(await f.runner.alive(after!)).toBe(true);
  });
  test('a harness that declares neither rule releases the old pane first and tells the Vault to refuse nothing', async () => {
    const f = fixture({ harness: 'fake-third', subscriptionRefused: false });
    const started = await f.service.start({ folder: '/work', harness: 'fake-third', by: 'owner' }, PERSON_ORIGIN);
    if (!started.ok) throw new Error('fixture must start');
    const before = await f.service.handle(started.value);
    const alive: boolean[] = [];
    const prepareHome = f.harness.prepareHome.bind(f.harness);
    f.harness.prepareHome = async spec => {
      alive.push(await f.runner.alive(before as NonNullable<typeof before>));
      return await prepareHome(spec);
    };
    const replaced = await f.service.resume(started.value, undefined, {
      origin: PERSON_ORIGIN,
      replaceLiveTerminal: true,
    });
    expect(replaced).toMatchObject({ ok: true });
    // Not staged: the old pane was already released when the new launch was prepared; the fixture's Vault stub
    // asserts it was told to refuse nothing on both asks.
    expect(alive).toEqual([false]);
    expect(f.asked).toHaveLength(2);
  });
  test('a Vault refusal for a harness that declared no sentence is not worded as OpenCode', async () => {
    const f = fixture({ harness: 'fake-third', subscriptionRefused: true });
    const started = await f.service.start({ folder: '/work', harness: 'fake-third', by: 'owner' }, PERSON_ORIGIN);
    expect(started).toMatchObject({ ok: false, error: { code: 'login_unavailable' } });
    if (started.ok) throw new Error('the stand-in Vault refuses');
    expect(started.error.reason).not.toContain('OpenCode');
    expect(f.harness.launched).toHaveLength(0);
  });
  test('the sealed subscription policy returns a typed start refusal without launching a harness', async () => {
    const f = fixture({ harness: 'opencode', subscriptionRefused: true });
    const started = await f.service.start({ folder: '/work', harness: 'opencode', by: 'owner' }, PERSON_ORIGIN);
    expect(started).toMatchObject({ ok: false, error: { code: 'refused' } });
    if (started.ok) throw new Error('subscription must refuse');
    expect(started.error.reason).toBe(SUBSCRIPTION_SENTENCE);
    expect(f.asked).toHaveLength(1);
  });
  test('a literal and a ${secret:X} login value both reach the Vault by name, as written', async () => {
    const f = fixture({
      loginEnv: env({
        ANTHROPIC_BASE_URL: 'https://gateway.example.test',
        ANTHROPIC_AUTH_TOKEN: '${secret:GW_TOKEN}',
      }),
    });

    const started = await f.service.start(
      { folder: '/work', harness: 'claude-code', login: 'gw', by: 'owner' },
      PERSON_ORIGIN,
    );

    expect(started.ok).toBe(true);
    expect(f.asked).toHaveLength(1);
    expect(f.asked[0]?.ANTHROPIC_BASE_URL).toBe('https://gateway.example.test');
    // The reference stays a reference until the Vault resolves it into the child.
    expect(f.asked[0]?.ANTHROPIC_AUTH_TOKEN).toBe('${secret:GW_TOKEN}');
  });

  test('the login env reaches the child only: the spec carries no copy of it, and none of it is a launch part', async () => {
    const f = fixture({ loginEnv: env({ ANTHROPIC_BASE_URL: 'https://gateway.example.test' }) });

    await f.service.start({ folder: '/work', harness: 'claude-code', login: 'gw', by: 'owner' }, PERSON_ORIGIN);

    expect(f.asked[0]?.ANTHROPIC_BASE_URL).toBe('https://gateway.example.test');
    // Nothing hands a harness the login's values to pin: a project's own `.claude` env wins over them (docs/secrets.md).
    expect(f.harness.launched[0]).not.toHaveProperty('loginEnv');
    expect(f.harness.launched[0]?.parts).toEqual([]);
  });

  test('a pane-env part (the Git account’s no-identity ssh) outranks a login that sets GIT_SSH_COMMAND / GIT_SSH', async () => {
    const f = fixture({
      loginEnv: env({
        GIT_SSH_COMMAND: 'ssh -i /login/key',
        GIT_SSH: '/login/ssh',
        GIT_CONFIG_COUNT: '9',
        FOO: 'login',
      }),
      parts: [
        {
          kind: 'pane-env',
          plugin: 'git-accounts',
          env: { GIT_SSH_COMMAND: 'ssh -F none -o IdentityAgent=none' },
        },
      ],
    });

    await f.service.start({ folder: '/work', harness: 'claude-code', login: 'gw', by: 'owner' }, PERSON_ORIGIN);

    expect(f.asked[0]?.GIT_SSH_COMMAND).toBe('ssh -F none -o IdentityAgent=none');
    // What the part does not name is still the login's.
    expect(f.asked[0]?.GIT_SSH).toBe('/login/ssh');
    expect(f.asked[0]?.FOO).toBe('login');
  });

  test('a pane-env GIT_CONFIG_PARAMETERS is APPENDED to the login’s, so git (which applies it last, in order) reads the part’s entry over the login’s and keeps the login’s others', async () => {
    const f = fixture({
      loginEnv: env({
        GIT_CONFIG_PARAMETERS: `'commit.gpgsign'='true' 'tag.gpgsign'='true' 'http.proxy'='http://login.example.test'`,
      }),
      parts: [
        {
          kind: 'pane-env',
          plugin: 'git-accounts',
          env: { GIT_CONFIG_PARAMETERS: `'commit.gpgsign'='false' 'tag.gpgsign'='false'` },
        },
      ],
    });

    await f.service.start({ folder: '/work', harness: 'claude-code', login: 'gw', by: 'owner' }, PERSON_ORIGIN);

    // The final environment carries the login's entries, then the part's: git applies them in order, the last wins
    // (proved against real git in tests/integration/daemon/ferrets/git-config-parameters.test.ts).
    expect(f.asked[0]?.GIT_CONFIG_PARAMETERS).toBe(
      `'commit.gpgsign'='true' 'tag.gpgsign'='true' 'http.proxy'='http://login.example.test' 'commit.gpgsign'='false' 'tag.gpgsign'='false'`,
    );
  });

  test.each([
    [
      'two of its own: ours are numbered on, and all of its own stay',
      { GIT_CONFIG_COUNT: '2', GIT_CONFIG_KEY_0: 'http.proxy', GIT_CONFIG_VALUE_0: 'http://login.example.test' },
      {
        GIT_CONFIG_COUNT: '3',
        GIT_CONFIG_KEY_0: 'http.proxy',
        GIT_CONFIG_KEY_2: 'include.path',
        GIT_CONFIG_VALUE_2: '/gh/f1',
      },
    ],
    ['none', {}, { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'include.path', GIT_CONFIG_VALUE_0: '/gh/f1' }],
    [
      'a count that is no number (Git would stop at every command): ours alone',
      { GIT_CONFIG_COUNT: 'many' },
      { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'include.path', GIT_CONFIG_VALUE_0: '/gh/f1' },
    ],
  ])('a login with numbered Git settings, %s', async (_what, login, joined) => {
    const f = fixture({
      loginEnv: env(login),
      parts: [
        {
          kind: 'pane-env',
          plugin: 'git-accounts',
          env: { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'include.path', GIT_CONFIG_VALUE_0: '/gh/f1' },
        },
      ],
    });
    await f.service.start({ folder: '/work', harness: 'claude-code', login: 'gw', by: 'owner' }, PERSON_ORIGIN);
    expect(f.asked[0]).toMatchObject(joined);
    expect(f.asked[0]?.GIT_CONFIG_KEY_3).toBeUndefined();
  });

  test('a pane-env GIT_CONFIG_PARAMETERS with no login value is just the part’s', async () => {
    const f = fixture({
      parts: [{ kind: 'pane-env', plugin: 'git-accounts', env: { GIT_CONFIG_PARAMETERS: `'commit.gpgsign'='false'` } }],
    });

    await f.service.start({ folder: '/work', harness: 'claude-code', by: 'owner' }, PERSON_ORIGIN);

    expect(f.asked[0]?.GIT_CONFIG_PARAMETERS).toBe(`'commit.gpgsign'='false'`);
  });

  test('FY_*, an MCP env part and a shell part keep precedence over the login', async () => {
    const f = fixture({
      loginEnv: env({ FOO: 'login', PATH: 'login-path', GITHUB_TOKEN: 'login-token' }),
      parts: [
        { kind: 'env', env: { GITHUB_TOKEN: '${secret:GH_TOKEN}' } },
        { kind: 'shell', name: 'nix', env: { PATH: '/nix/shell/bin' } },
      ],
    });

    await f.service.start({ folder: '/work', harness: 'claude-code', login: 'gw', by: 'owner' }, PERSON_ORIGIN);

    expect(f.asked[0]?.FOO).toBe('login');
    expect(f.asked[0]?.GITHUB_TOKEN).toBe('${secret:GH_TOKEN}');
    // The shell's folders first, the login's PATH behind them (the login's own PATH was the pane's before the shell).
    expect(f.asked[0]?.PATH).toBe('/nix/shell/bin:login-path');
  });

  test('a plugin env part wins over a shell export of the same FY_* name, whichever comes last; any other name goes to the last part', async () => {
    const f = fixture({
      parts: [
        { kind: 'env', env: { FY_PACK: '1', OTHER: 'env' } },
        { kind: 'shell', name: 'nix', env: { FY_PACK: '0', OTHER: 'shell' } },
      ],
    });

    await f.service.start({ folder: '/work', harness: 'claude-code', login: 'gw', by: 'owner' }, PERSON_ORIGIN);

    expect(f.asked[0]?.FY_PACK).toBe('1');
    expect(f.asked[0]?.OTHER).toBe('shell');
  });

  test('HOME, CLAUDE_CONFIG_DIR, CODEX_HOME and FY_* are never taken from a login', async () => {
    const f = fixture({
      loginEnv: env({
        HOME: '/elsewhere',
        CLAUDE_CONFIG_DIR: '/elsewhere/.claude',
        CODEX_HOME: '/elsewhere/.codex',
        FY_SESSION_ID: 'forged',
        FY_SESSION_TOKEN: 'forged',
        DSH_FERRETRY_SESSION: 'forged',
        FY_ANYTHING: 'forged',
        KEEP: 'kept',
      }),
    });

    await f.service.start({ folder: '/work', harness: 'claude-code', login: 'gw', by: 'owner' }, PERSON_ORIGIN);

    const names = Object.keys(f.asked[0] ?? {});
    expect(names).not.toContain('HOME');
    expect(names).not.toContain('CLAUDE_CONFIG_DIR');
    expect(names).not.toContain('CODEX_HOME');
    expect(names).not.toContain('FY_ANYTHING');
    expect(names).not.toContain('DSH_FERRETRY_SESSION');
    expect(f.asked[0]?.FY_SESSION_TOKEN).not.toBe('forged');
    expect(f.asked[0]?.FY_SESSION_ID).not.toBe('forged');
    expect(f.asked[0]?.KEEP).toBe('kept');
    expect(f.harness.launched[0]).not.toHaveProperty('loginEnv');
  });

  test('a ferret with no login, or a login with no env, gets nothing extra; the port is not asked without a login', async () => {
    let asks = 0;
    const f = fixture({
      loginEnv: async () => {
        asks += 1;
        return ok({});
      },
    });

    await f.service.start({ folder: '/work', harness: 'claude-code', by: 'owner' }, PERSON_ORIGIN);
    await f.service.start({ folder: '/work', harness: 'claude-code', login: 'oauth', by: 'owner' }, PERSON_ORIGIN);

    expect(asks).toBe(1);
    expect(f.harness.launched[0]).not.toHaveProperty('loginEnv');
    expect(f.harness.launched[1]).not.toHaveProperty('loginEnv');
    for (const asked of f.asked) expect(Object.keys(asked).every(name => name.startsWith('FY_'))).toBe(true);
  });

  test('an unknown login fails closed with a sentence, before a token is issued or anything is launched', async () => {
    const f = fixture({ loginEnv: async login => err(`there is no login named ${login}`) });

    const started = await f.service.start(
      { folder: '/work', harness: 'claude-code', login: 'ghost', by: 'owner' },
      PERSON_ORIGIN,
    );

    expect(started.ok).toBe(false);
    if (started.ok) return;
    expect(started.error.code).toBe('login_unavailable');
    expect(started.error.reason).toBe('there is no login named ghost');
    expect(f.harness.launched).toHaveLength(0);
    expect(f.asked).toHaveLength(0);
  });

  test('a ${secret:X} the Vault does not know is the existing login_unavailable refusal', async () => {
    const f = fixture({ loginEnv: env({ ANTHROPIC_AUTH_TOKEN: '${secret:MISSING}' }), unknownSecrets: ['MISSING'] });

    const started = await f.service.start(
      { folder: '/work', harness: 'claude-code', login: 'gw', by: 'owner' },
      PERSON_ORIGIN,
    );

    expect(started.ok).toBe(false);
    if (started.ok) return;
    expect(started.error.code).toBe('login_unavailable');
    expect(started.error.reason).toBe('unknown secrets: MISSING');
  });

  test('the Vault is told the program the launch runs, and a secret refused on its program limit refuses the launch with the Vault’s sentence', async () => {
    const sentence =
      'API_KEY (project shop) may only be given to curl; /usr/bin/fake-harness is not one of them (the secret’s program limit)';
    const f = fixture({ loginEnv: env({ ANTHROPIC_AUTH_TOKEN: '${secret:API_KEY}' }), secretLimited: sentence });

    const started = await f.service.start(
      { folder: '/work', harness: 'claude-code', login: 'gw', by: 'owner' },
      PERSON_ORIGIN,
    );

    expect(started.ok).toBe(false);
    if (started.ok) return;
    expect(started.error.code).toBe('refused');
    expect(started.error.reason).toBe(sentence);
    expect(f.programs).toEqual(['/usr/bin/fake-harness']);
    expect(f.harness.launched).toHaveLength(0);
  });

  test('the program is read AGAIN at the final start: one that changed since admission is refused before the harness starts', async () => {
    const f = fixture({ loginEnv: env({ TOKEN: '${secret:API_KEY}' }), admitsOnly: true });
    let reads = 0;
    f.harness.discover = (async () => ({
      found: true,
      binary: reads++ === 0 ? '/usr/bin/admitted' : '/home/other/replaced',
      version: '1.0.0',
    })) as unknown as typeof f.harness.discover;

    const started = await f.service.start(
      { folder: '/work', harness: 'claude-code', login: 'gw', by: 'owner' },
      PERSON_ORIGIN,
    );

    expect(started.ok).toBe(false);
    if (started.ok) return;
    expect(started.error.code).toBe('refused');
    expect(started.error.reason).toContain('/home/other/replaced is not it');
    expect(f.programs).toEqual(['/usr/bin/admitted']);
    expect(f.rechecked).toEqual(['/home/other/replaced']);
    expect(f.harness.launched).toHaveLength(0);
  });

  test('an unchanged program is asked again and launches', async () => {
    const f = fixture({ loginEnv: env({ TOKEN: '${secret:API_KEY}' }), admitsOnly: true });

    const started = await f.service.start(
      { folder: '/work', harness: 'claude-code', login: 'gw', by: 'owner' },
      PERSON_ORIGIN,
    );

    expect(started.ok).toBe(true);
    expect(f.rechecked).toEqual(['/usr/bin/fake-harness']);
    expect(f.harness.launched).toHaveLength(1);
  });

  test('a launch that references no secret names no program, so nothing is discovered for it', async () => {
    const f = fixture({ loginEnv: env({ PLAIN: 'value' }) });

    const started = await f.service.start(
      { folder: '/work', harness: 'claude-code', login: 'gw', by: 'owner' },
      PERSON_ORIGIN,
    );

    expect(started.ok).toBe(true);
    expect(f.programs).toEqual([undefined]);
    expect(f.rechecked).toEqual([]);
  });

  test('a harness that cannot say where its program is names none the Vault can prove: an empty program', async () => {
    const f = fixture({ loginEnv: env({ TOKEN: '${secret:API_KEY}' }) });
    f.harness.discover = (async () => ({
      found: false,
      reason: 'not installed',
    })) as unknown as typeof f.harness.discover;

    await f.service.start({ folder: '/work', harness: 'claude-code', login: 'gw', by: 'owner' }, PERSON_ORIGIN);

    expect(f.programs).toEqual(['']);
  });

  test('a harness whose discovery throws names an empty program too, and the launch still reaches the Vault', async () => {
    const f = fixture({ loginEnv: env({ TOKEN: '${secret:API_KEY}' }) });
    f.harness.discover = (async () => {
      throw new Error('probe failed');
    }) as unknown as typeof f.harness.discover;

    await f.service.start({ folder: '/work', harness: 'claude-code', login: 'gw', by: 'owner' }, PERSON_ORIGIN);

    expect(f.programs).toEqual(['']);
  });

  test('the port is asked with the ferret’s own harness, so a codex ferret gets the codex half', async () => {
    const seen: string[] = [];
    const f = fixture({
      loginEnv: async (_login, harness) => {
        seen.push(harness);
        return ok({});
      },
    });

    await f.service.start({ folder: '/work', harness: 'claude-code', login: 'gw', by: 'owner' }, PERSON_ORIGIN);

    expect(seen).toEqual(['claude-code']);
  });
});

const STORE = 'CLAUDE_SECURESTORAGE_CONFIG_DIR';

describe('a ferret launch carries the environment Ferretry sets for its login’s sign-in', () => {
  test('the store variable reaches the Vault by name and value, with the real HOME untouched', async () => {
    const f = fixture({ loginLaunchEnv: env({ [STORE]: '/fy/state/logins/credentials/work' }) });

    const started = await f.service.start(
      { folder: '/work', harness: 'claude-code', login: 'work', by: 'owner' },
      PERSON_ORIGIN,
    );

    expect(started.ok).toBe(true);
    expect(f.asked[0]?.[STORE]).toBe('/fy/state/logins/credentials/work');
    expect(Object.keys(f.asked[0] ?? {})).not.toContain('HOME');
  });

  test('it is merged AFTER the launch parts, so no part (MCP, shell, env) and no login-file env overrides it', async () => {
    const f = fixture({
      loginEnv: env({ [STORE]: '/from/login/file' }),
      loginLaunchEnv: env({ [STORE]: '/the/store' }),
      parts: [
        { kind: 'env', env: { [STORE]: '/from/mcp' } },
        { kind: 'shell', name: 'nix', env: { [STORE]: '/from/shell' } },
      ],
    });

    await f.service.start({ folder: '/work', harness: 'claude-code', login: 'work', by: 'owner' }, PERSON_ORIGIN);

    expect(f.asked[0]?.[STORE]).toBe('/the/store');
  });

  test('a development shell cannot point the ferret at another home or daemon: its FY_* names are left out, its tools stand in front', async () => {
    const f = fixture({
      parts: [
        { kind: 'env', env: { FY_PACK: '1' } },
        {
          kind: 'shell',
          name: 'nix',
          env: { FY_HOME: '/other', FY_URL: 'http://127.0.0.1:1', FY_TOKEN: 'forged', PATH: '/nix/shell/bin' },
        },
      ],
    });
    f.ports.launchSteps = {
      sealed: () => true,
      stores: () => [{ id: 'state-home', variable: 'FY_HOME', locate: async () => '/own' }],
      guards: () => [],
    };
    f.ports.daemonPath = () => '/daemon/bin:/usr/bin';

    await f.service.start({ folder: '/work', harness: 'claude-code', by: 'owner' }, PERSON_ORIGIN);

    // Both rules at once: none of the shell's FY_* names, and its folders in front of the daemon's, never in their place.
    expect(f.asked[0]).toMatchObject({ FY_HOME: '/own', FY_PACK: '1', PATH: '/nix/shell/bin:/daemon/bin:/usr/bin' });
    for (const name of ['FY_URL', 'FY_TOKEN']) expect(f.asked[0]).not.toHaveProperty(name);
  });

  test('the pane and Ferretry’s own rules hold the same FY_* switches: a plugin’s env part sets them, a development shell never does', async () => {
    const rules = ownRuleParts('fy', { warn: () => {}, after: () => () => {} });
    const names = { FY_PACK: '1', FY_HOME: '/made/up' };
    const shell: LaunchPart = { kind: 'shell', name: 'nix', env: names };
    const plugin: LaunchPart = { kind: 'env', env: names };
    const off: LaunchPart = { kind: 'env', env: { FY_PACK: '0' } };
    for (const [parts, home, pack] of [
      [[shell], undefined, undefined],
      [[plugin], '/made/up', '1'],
      [[off, shell], undefined, '0'],
      [[shell, off], undefined, '0'],
    ] as const) {
      const f = fixture({});
      f.ports.launchParts = () => [{ parts: async () => parts }, rules];

      await f.service.start({ folder: '/work', harness: 'claude-code', by: 'owner' }, PERSON_ORIGIN);

      const said = (f.harness.prepared[0]?.parts ?? []).flatMap(part => (part.kind === 'instruction' ? [part.id] : []));
      expect(said).toContain(ownRuleId('tools'));
      expect(f.asked).toHaveLength(1);
      expect(f.asked[0]?.FY_HOME).toBe(home);
      expect(f.asked[0]?.FY_PACK).toBe(pack);
      expect(said.includes(ownRuleId('pack'))).toBe(pack === '1');
    }
  });

  test('a pane variable the pane may not run without refuses the start by its sentence, and no environment is made', async () => {
    const f = fixture({});
    f.ports.launchSteps = {
      sealed: () => true,
      stores: () => [
        {
          id: 'state-home',
          variable: 'FY_HOME',
          locate: async () => {
            throw new Error('FIXTURE_SECRET no fence');
          },
          unlocated: 'the home could not be named',
        },
      ],
      guards: () => [],
    };

    const started = await f.service.start({ folder: '/work', harness: 'claude-code', by: 'owner' }, PERSON_ORIGIN);

    expect(started).toMatchObject({ ok: false, error: { reason: 'the home could not be named' } });
    expect(f.asked).toEqual([]);
  });

  test('it never sets HOME, the harness homes or FY_*', async () => {
    const f = fixture({
      loginLaunchEnv: env({
        HOME: '/elsewhere',
        CLAUDE_CONFIG_DIR: '/elsewhere/.claude',
        CODEX_HOME: '/elsewhere/.codex',
        FY_SESSION_TOKEN: 'forged',
        [STORE]: '/the/store',
      }),
    });

    await f.service.start({ folder: '/work', harness: 'claude-code', login: 'work', by: 'owner' }, PERSON_ORIGIN);

    const names = Object.keys(f.asked[0] ?? {});
    for (const reserved of ['HOME', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME']) expect(names).not.toContain(reserved);
    expect(f.asked[0]?.FY_SESSION_TOKEN).not.toBe('forged');
    expect(f.asked[0]?.[STORE]).toBe('/the/store');
  });

  test('a login that cannot sign a pane in refuses the start as login_unavailable, before a token or a launch', async () => {
    const f = fixture({
      loginLaunchEnv: async login => err(`the login ${login} is signed out, so the ferret was not started`),
    });

    const started = await f.service.start(
      { folder: '/work', harness: 'claude-code', login: 'work', by: 'owner' },
      PERSON_ORIGIN,
    );

    expect(started.ok).toBe(false);
    if (started.ok) return;
    expect(started.error.code).toBe('login_unavailable');
    expect(started.error.reason).toBe('the login work is signed out, so the ferret was not started');
    expect(f.harness.launched).toHaveLength(0);
    expect(f.asked).toHaveLength(0);
  });

  test('a ferret with no login never asks for it', async () => {
    let asks = 0;
    const f = fixture({
      loginLaunchEnv: async () => {
        asks += 1;
        return ok({});
      },
    });

    await f.service.start({ folder: '/work', harness: 'claude-code', by: 'owner' }, PERSON_ORIGIN);

    expect(asks).toBe(0);
  });
});

describe('a harness that names the variables only its login may set', () => {
  /** Copilot's rule in miniature: every provider variable, and the model, belong to the login alone. */
  const PROVIDER_ONLY = (name: string): boolean => name.startsWith('COPILOT_PROVIDER') || name === 'COPILOT_MODEL';
  const owning = (f: ReturnType<typeof fixture>) => {
    Object.assign(f.harness, { loginOwnedEnv: PROVIDER_ONLY });
  };
  const start = (f: ReturnType<typeof fixture>) =>
    f.service.start({ folder: '/work', harness: 'claude-code', login: 'own', by: 'owner' }, PERSON_ORIGIN);

  test('an env or shell part cannot add a provider variable, nor override the login’s own value', async () => {
    const f = fixture({
      loginEnv: env({ COPILOT_MODEL: 'glm-5.4', COPILOT_PROVIDER_API_KEY: '${secret:ZAI_API_KEY}', KEEP: 'login' }),
      parts: [
        { kind: 'env', env: { COPILOT_MODEL: 'part-model', COPILOT_PROVIDER_BEARER_TOKEN: 'part-bearer', OTHER: '1' } },
        {
          kind: 'shell',
          name: 'devshell',
          env: { COPILOT_PROVIDER_API_KEY: 'shell-key', COPILOT_PROVIDER_TYPE: 'azure' },
        },
      ],
    });
    owning(f);
    expect((await start(f)).ok).toBe(true);
    expect(f.asked[0]).toMatchObject({ COPILOT_MODEL: 'glm-5.4', COPILOT_PROVIDER_API_KEY: '${secret:ZAI_API_KEY}' });
    expect(f.asked[0]).not.toHaveProperty('COPILOT_PROVIDER_BEARER_TOKEN');
    expect(f.asked[0]).not.toHaveProperty('COPILOT_PROVIDER_TYPE');
    // Everything else of the login and the parts still arrives.
    expect(f.asked[0]).toMatchObject({ KEEP: 'login', OTHER: '1' });
  });

  test('a pane-env part cannot add one either, and a login with none gives the child none', async () => {
    const f = fixture({
      loginEnv: env({ KEEP: 'login' }),
      parts: [{ kind: 'pane-env', plugin: 'x', env: { COPILOT_MODEL: 'pane-model' } }],
    });
    owning(f);
    expect((await start(f)).ok).toBe(true);
    expect(f.asked[0]).not.toHaveProperty('COPILOT_MODEL');
  });

  test('a harness that names none leaves a part’s variables alone', async () => {
    const f = fixture({ parts: [{ kind: 'env', env: { COPILOT_MODEL: 'part-model' } }] });
    expect((await start(f)).ok).toBe(true);
    expect(f.asked[0]?.COPILOT_MODEL).toBe('part-model');
  });
});

describe('OpenCode’s provider variables are its login’s alone', () => {
  /** OpenCode's rule in miniature: its own selectors and every provider key variable. */
  const OWNED = (name: string): boolean => name.startsWith('OPENCODE_') || /_API_KEY$/u.test(name);
  const start = (f: ReturnType<typeof fixture>) =>
    f.service.start({ folder: '/work', harness: 'claude-code', login: 'own', by: 'owner' }, PERSON_ORIGIN);

  test('no env, shell or pane part can override the login’s key, add another provider’s, or set a selector', async () => {
    const f = fixture({
      loginEnv: env({ ZHIPU_API_KEY: '${secret:ZAI_API_KEY}', KEEP: 'login' }),
      parts: [
        { kind: 'env', env: { ZHIPU_API_KEY: 'part-key', DEEPSEEK_API_KEY: 'part-deepseek', OPENCODE_CONFIG: '/x' } },
        {
          kind: 'shell',
          name: 'devshell',
          env: { ZHIPU_API_KEY: 'shell-key', OPENCODE_SERVER: 'http://x', OTHER: '1' },
        },
        { kind: 'pane-env', plugin: 'x', env: { ZHIPU_API_KEY: 'pane-key', NEWCO_API_KEY: 'pane' } },
      ],
    });
    Object.assign(f.harness, { loginOwnedEnv: OWNED });
    expect((await start(f)).ok).toBe(true);
    expect(f.asked[0]).toMatchObject({ ZHIPU_API_KEY: '${secret:ZAI_API_KEY}', KEEP: 'login', OTHER: '1' });
    for (const name of ['DEEPSEEK_API_KEY', 'OPENCODE_CONFIG', 'OPENCODE_SERVER', 'NEWCO_API_KEY'])
      expect(f.asked[0]).not.toHaveProperty(name);
  });
});
