import { describe, it } from 'bun:test';
import should from 'should';
import type { KnownHarnessKey } from '@ferretry/core-ferrets/contract';
import { THIRD_HARNESS_KEY } from '@ferretry/core-ferrets/contract/testing';
import type { LoginView } from '@ferretry/plugin-logins/contract';
import type { ProfileFile, RuntimeFile } from '../../../contract/index.ts';
import { stableSuffix } from '../../../contract/derived-name.ts';
import { runtimeStartAnswer } from '../../../daemon/lib/service/runtime-start-answer.ts';
import { loginUsers } from '../../../daemon/lib/service/login-users.ts';
import { createRuntimesApi, type RuntimesApiDeps } from '../../../daemon/lib/service/runtimes-api.ts';

const NOW = Date.parse('2026-11-08T12:00:00Z');

it('a configured default or renamed runtime refuses incompatible login metadata before any status read', async () => {
  let reads = 0;
  let configuredDefault: string | undefined = 'work';
  const runtimes = createRuntimesApi({
    runtimes: () =>
      new Map([
        ['work', { login: 'subscription', harness: 'opencode', profile: 'plain' }],
        ['inferred', { login: 'subscription', profile: 'plain' }],
        ['claude-default', { login: 'subscription', harness: 'opencode', profile: 'plain' }],
      ]),
    profiles: () => new Map(),
    defaultSetting: () => configuredDefault,
    harnesses: () => ['opencode'],
    currentName: async name => (name === 'old' ? 'work' : undefined),
    logins: {
      launchRefusal: async () => 'subscription refused',
      list: async () => {
        reads++;
        throw new Error('must not read status');
      },
    },
    now: () => NOW,
  });
  should(await runtimes.default()).equal('work');
  for (const name of ['work', 'old'])
    should(await runtimes.resolve(name as never)).deepEqual({
      ok: false,
      refusal: 'not_signed_in',
      sentence: 'subscription refused',
    });
  should(await runtimes.resolve('inferred' as never, 'opencode')).deepEqual({
    ok: false,
    refusal: 'not_signed_in',
    sentence: 'subscription refused',
  });
  configuredDefault = undefined;
  should(await runtimes.default()).equal('claude-default');
  should(await runtimes.resolve(undefined)).deepEqual({
    ok: false,
    refusal: 'not_signed_in',
    sentence: 'subscription refused',
  });
  should(reads).equal(0);
});

const runtimeFile = (over: Partial<RuntimeFile> = {}): RuntimeFile => ({
  login: 'main',
  profile: 'default',
  ...over,
});

/** The parts of a login view the runtimes read; the rest of the wire shape is not this module's. */
const loginView = (over: {
  id?: string;
  harness?: KnownHarnessKey;
  harnesses?: readonly KnownHarnessKey[];
  store?: string;
  word?: string;
  /** The health level of a login that WAS signed in and was refused (`LoginView.ended`). */
  ended?: boolean;
  disabled?: LoginView['disabled'];
  /** The provider the login declares (an environment login may say it). */
  provider?: 'anthropic' | 'openai';
}) =>
  ({
    id: over.id ?? 'main',
    harness: over.harness ?? 'claude-code',
    harnesses: over.harnesses ?? [over.harness ?? 'claude-code'],
    ...(over.store === undefined ? {} : { store: over.store }),
    status: { word: over.word ?? 'ready' },
    ...(over.ended === true ? { ended: { signIn: 1, reason: 'rejected', since: '2026-11-08T11:00:00.000Z' } } : {}),
    ...(over.disabled === undefined ? {} : { disabled: over.disabled }),
    ...(over.provider === undefined ? {} : { provider: over.provider }),
  }) as unknown as LoginView;

interface Rig {
  runtimes?: Record<string, RuntimeFile>;
  profiles?: readonly string[];
  defaultSetting?: string;
  harnesses?: readonly KnownHarnessKey[];
  currentName?: RuntimesApiDeps['currentName'];
  installed?: RuntimesApiDeps['installed'];
  primeInstalled?: RuntimesApiDeps['primeInstalled'];
  /** The ids of the environment logins whose templates Logins gives clean. */
  templated?: readonly string[];
  /** Logins cannot read the environment templates at all (the call throws). */
  templatesThrow?: boolean;
  logins?: readonly LoginView[] | 'throws';
}

const api = (rig: Rig = {}) =>
  createRuntimesApi({
    runtimes: () => new Map(Object.entries(rig.runtimes ?? { 'claude-default': runtimeFile() })),
    profiles: () => new Map((rig.profiles ?? ['default']).map(name => [name, {} as ProfileFile])),
    defaultSetting: () => rig.defaultSetting,
    harnesses: () => rig.harnesses ?? ['claude-code', 'codex'],
    logins: {
      environmentTemplates: async () => {
        if (rig.templatesThrow === true) throw new Error('templates are unreadable');
        return (rig.templated ?? []).map(id => ({ kind: 'templates', id, harness: 'claude-code' }) as never);
      },
      list: async () => {
        if (rig.logins === 'throws') throw new Error('logins are down');
        return { logins: rig.logins ?? [loginView({})] } as unknown as Awaited<
          ReturnType<RuntimesApiDeps['logins']['list']>
        >;
      },
    },
    now: () => NOW,
    ...(rig.currentName === undefined ? {} : { currentName: rig.currentName }),
    ...(rig.installed === undefined ? {} : { installed: rig.installed }),
    ...(rig.primeInstalled === undefined ? {} : { primeInstalled: rig.primeInstalled }),
  });

describe('createRuntimesApi — list and get', () => {
  it('should list runtimes by name with the harness their login drives and that they can launch', async () => {
    // Arrange
    const runtimes = api({
      runtimes: { zed: runtimeFile(), 'claude-default': runtimeFile({}) },
    });

    // Act
    const actual = await runtimes.list();

    // Assert
    should(actual.map(summary => summary.id)).deepEqual(['claude-default', 'zed']);
    should(actual[0]).containDeep({
      harness: 'claude-code',
      login: 'main',
      profile: 'default',
      launch: { available: true },
    });
    should(await runtimes.get('absent' as never)).be.undefined();
  });

  it("should carry the file's channel key on the summary, and nothing when the file says none", async () => {
    // Act
    const actual = await api({
      runtimes: { typed: runtimeFile({ channel: 'typed' }), bare: runtimeFile() },
    }).list();

    // Assert
    should(actual.find(summary => summary.id === 'typed')?.channel).equal('typed');
    should(actual.find(summary => summary.id === 'bare')).not.have.property('channel');
  });

  it('should prefer the harness a runtime file names over its login', async () => {
    // Act
    const actual = await api({
      runtimes: { work: runtimeFile({ harness: 'codex' }) },
      logins: [loginView({ harness: 'claude-code' })],
    }).list();

    // Assert
    should(actual[0]?.harness).equal('codex');
  });

  it('should leave out a runtime whose login this machine does not know and whose file names no harness', async () => {
    // Act
    const actual = await api({ runtimes: { ghost: runtimeFile({ login: 'gone' }) }, logins: [] }).list();

    // Assert
    should(actual).deepEqual([]);
  });

  it('should know no login at all when Logins cannot answer, and so list nothing', async () => {
    // Act
    const actual = await api({ logins: 'throws' }).list();

    // Assert
    should(actual).deepEqual([]);
  });

  it('should still list a runtime whose file names its harness when its login is unknown', async () => {
    // Act
    const actual = await api({ runtimes: { work: runtimeFile({ harness: 'codex' }) }, logins: [] }).list();

    // Assert
    should(actual[0]).containDeep({
      harness: 'codex',
      launch: { available: false, reason: 'Login main does not exist' },
    });
  });
});

describe('createRuntimesApi — why a start cannot happen', () => {
  const reasonOf = async (rig: Rig): Promise<string | undefined> => {
    const [summary] = await api(rig).list();
    return summary !== undefined && !summary.launch.available ? summary.launch.reason : undefined;
  };

  it('should name the runtime when its own file switches it off, with the reason and the day', async () => {
    // Act
    const reason = await reasonOf({
      runtimes: { 'claude-default': runtimeFile({ disabled: { reason: 'billing', until: '2026-12-01' } }) },
    });

    // Assert
    should(reason).equal('claude-default is switched off (billing) until 2026-12-01T00:00:00.000Z');
  });

  it('should name the login when only the login is switched off', async () => {
    // Act
    const reason = await reasonOf({ logins: [loginView({ disabled: { source: 'login' } })] });

    // Assert
    should(reason).equal('Its login main is switched off');
  });

  it('should treat a switch-off whose until has passed as gone', async () => {
    // Act
    const [summary] = await api({
      runtimes: { 'claude-default': runtimeFile({ disabled: { reason: 'old', until: '2026-01-01' } }) },
    }).list();

    // Assert
    should(summary?.launch).deepEqual({ available: true });
    should(summary?.disabled).be.undefined();
  });

  it('should say the profile is missing', async () => {
    should(await reasonOf({ profiles: [] })).equal('Profile default does not exist');
  });

  it('should say a login that needs sign-in does', async () => {
    should(await reasonOf({ logins: [loginView({ word: 'needs_sign_in' })] })).equal('Login main needs sign-in');
  });

  it('should say the harness is not on this machine', async () => {
    should(await reasonOf({ harnesses: ['codex'] })).equal('claude-code is not on this machine');
  });
});

describe('createRuntimesApi — default runtime', () => {
  it('keeps a saved derived default while its login is ready', async () => {
    should(
      await api({ runtimes: {}, logins: [loginView({ id: 'derived' })], defaultSetting: 'derived' }).default(),
    ).equal('derived');
  });
  it('should use the named default over everything', async () => {
    should(
      await api({ defaultSetting: 'zed', runtimes: { zed: runtimeFile(), 'claude-default': runtimeFile() } }).default(),
    ).equal('zed');
  });

  it('should read a saved default that is no longer a runtime as unset (2 logins, the saved one needs sign-in)', async () => {
    // Arrange — "claude-out" was a derived runtime; its login now needs sign-in, so nothing derives it any more.
    const logins = [loginView({ id: 'claude-two' }), loginView({ id: 'claude-out', word: 'needs_sign_in' })];

    // Act
    const actual = await api({ runtimes: {}, logins, defaultSetting: 'claude-out' }).default();

    // Assert — the first runtime that can start, not the dangling name
    should(actual).equal('claude-two');
  });

  it('should fall back to claude-default, else the first runtime that can launch, else nothing', async () => {
    should(await api().default()).equal('claude-default');
    // No runtime file: the ready login's own runtime is the default.
    should(await api({ runtimes: {} }).default()).equal('main');
    should(await api({ runtimes: {}, logins: [] }).default()).be.undefined();
  });
  it('skips an implicit fallback whose missing login cannot identify its harness', async () => {
    should(await api({ runtimes: { 'claude-default': runtimeFile({ login: 'missing' }) } }).default()).equal('main');
  });
});

describe('createRuntimesApi — a login that ENDED keeps its derived runtime (so a ferret on it can be moved for "login ended")', () => {
  const ended = (id: string) => loginView({ id, word: 'needs_sign_in', ended: true });

  it('lists the derived runtime of an ended login, not launchable, with the sign-in reason; a login never signed in derives none', async () => {
    const rig = api({
      runtimes: {},
      logins: [ended('claude-out'), loginView({ id: 'codex-new', harness: 'codex', word: 'needs_sign_in' })],
    });

    const listed = await rig.list();

    should(listed.map(summary => summary.id)).deepEqual(['claude-out']);
    should(listed[0]?.launch).deepEqual({ available: false, reason: 'Login claude-out needs sign-in' });
  });

  it('refuses a start on it with "sign in", not "unknown runtime"', async () => {
    const rig = api({ runtimes: {}, logins: [ended('claude-out')] });

    should(await rig.resolve('claude-out' as never)).deepEqual({
      ok: false,
      refusal: 'not_signed_in',
      sentence: 'Login claude-out needs sign-in',
    });
  });

  it('leaves nothing behind when the login is deleted, and when it is signed in again the runtime is simply ready', async () => {
    should((await api({ runtimes: {}, logins: [] }).list()).map(summary => summary.id)).deepEqual([]);
    const again = api({ runtimes: {}, logins: [loginView({ id: 'claude-out' })] });
    should((await again.list())[0]?.launch).deepEqual({ available: true });
  });

  it('is not the default while it cannot start: a saved default on it falls to the next runtime that can', async () => {
    const logins = [loginView({ id: 'claude-two' }), ended('claude-out')];

    should(await api({ runtimes: {}, logins, defaultSetting: 'claude-out' }).default()).equal('claude-two');
  });

  it('goes, when the default cannot start, to a ready login of the SAME harness and provider before any other harness', async () => {
    // A nameless start whose saved default is an ended Codex login: the second Codex login, not the Claude login that sorts first.
    const logins = [
      loginView({ id: 'claude-main' }),
      loginView({ id: 'codex-b', harness: 'codex' }),
      loginView({ id: 'codex-a', harness: 'codex', word: 'needs_sign_in', ended: true }),
    ];
    const rig = api({ runtimes: {}, logins, defaultSetting: 'codex-a' });

    should(await rig.default()).equal('codex-b');
    should(await rig.resolve(undefined)).containDeep({ ok: true });
  });

  it('is as before when no ready login has the same harness and provider: Claude Code first, a Codex login of another provider passed over', async () => {
    const logins = [
      loginView({ id: 'claude-main' }),
      loginView({ id: 'codex-env', harness: 'codex', provider: 'anthropic' }),
      loginView({ id: 'codex-a', harness: 'codex', word: 'needs_sign_in', ended: true }),
    ];

    should(await api({ runtimes: {}, logins, defaultSetting: 'codex-a' }).default()).equal('claude-main');
    should(
      await api({
        runtimes: {},
        logins: [
          loginView({ id: 'codex-a', harness: 'codex', word: 'needs_sign_in', ended: true }),
          loginView({ id: 'claude-main' }),
        ],
        defaultSetting: 'codex-a',
      }).default(),
    ).equal('claude-main');
  });

  it('is not the fallback default either (the fallback name claude-default on an ended login, a second login ready)', async () => {
    const logins = [ended('claude-default'), loginView({ id: 'claude-two' })];

    should(await api({ runtimes: {}, logins }).default()).equal('claude-two');
  });

  it('stays the saved default when its login is SWITCHED OFF (not ended): the start is refused, never silently sent to another login', async () => {
    const off = loginView({ id: 'claude-off', disabled: { reason: 'billing', until: '2026-12-01' } as never });
    const rig = api({ runtimes: {}, logins: [off, loginView({ id: 'claude-two' })], defaultSetting: 'claude-off' });

    should(await rig.default()).equal('claude-off');
    should(await rig.resolve(undefined)).containDeep({ ok: false, refusal: 'disabled' });
  });

  it('stays the fallback default when its login is SWITCHED OFF, a second login ready', async () => {
    const off = loginView({ id: 'claude-default', disabled: { reason: 'billing', until: '2026-12-01' } as never });
    const rig = api({ runtimes: {}, logins: [off, loginView({ id: 'claude-two' })] });

    should(await rig.default()).equal('claude-default');
    should(await rig.resolve(undefined)).containDeep({ ok: false, refusal: 'disabled' });
  });

  it('is the default when nothing else can start, so a start says "sign in" and not "no default"', async () => {
    const rig = api({ runtimes: {}, logins: [ended('claude-out')] });

    should(await rig.default()).equal('claude-out');
    should(await rig.resolve(undefined)).containDeep({ ok: false, refusal: 'not_signed_in' });
  });
});

describe('createRuntimesApi — resolve', () => {
  it('should refuse with unknown when nothing is named and the machine has no default', async () => {
    // Act
    const actual = await api({ runtimes: {}, logins: [] }).resolve(undefined);

    // Assert
    should(actual).deepEqual({
      ok: false,
      refusal: 'unknown',
      sentence: 'no runtime was named, and this machine has no default runtime for new agents',
    });
  });

  it('should resolve the default runtime when nothing is named', async () => {
    // Act
    const actual = await api().resolve(undefined);

    // Assert
    should(actual.ok).be.true();
    if (actual.ok) should(actual.runtime.id).equal('claude-default');
  });

  it('should refuse with unknown for a runtime that does not exist', async () => {
    should(await api().resolve('nope' as never)).deepEqual({
      ok: false,
      refusal: 'unknown',
      sentence: 'no runtime nope exists on this machine',
    });
  });

  it('should resolve a name a runtime was renamed from to the runtime it is now', async () => {
    const actual = await api({
      runtimes: { play: runtimeFile() },
      currentName: async former => (former === 'work' ? 'play' : undefined),
    }).resolve('work' as never);

    should(actual.ok).be.true();
    if (actual.ok) should(actual.runtime.id).equal('play');
  });

  it('should refuse a former name whose current runtime is no longer configured, or that cannot be read', async () => {
    const gone = await api({ runtimes: {}, currentName: async () => 'play' }).resolve('work' as never);
    const unreadable = await api({
      runtimes: { play: runtimeFile() },
      currentName: async () => {
        throw new Error('ids.json could not be read');
      },
    }).resolve('work' as never);

    should(gone).containDeep({ ok: false, refusal: 'unknown' });
    should(unreadable).containDeep({ ok: false, refusal: 'unknown' });
  });

  it('should refuse with no_login when no harness can be named for the runtime', async () => {
    // Act
    const actual = await api({ runtimes: { ghost: runtimeFile({ login: 'gone' }) }, logins: [] }).resolve(
      'ghost' as never,
    );

    // Assert
    should(actual).containDeep({ ok: false, refusal: 'no_login' });
    if (!actual.ok)
      should(actual.sentence).containEql('ghost runs on the login gone, which this machine does not know');
  });

  it('should refuse with no_login when the harness is named but the login is not there', async () => {
    // Act
    const actual = await api({ runtimes: { work: runtimeFile({ harness: 'codex' }) }, logins: [] }).resolve(
      'work' as never,
    );

    // Assert
    should(actual).deepEqual({ ok: false, refusal: 'no_login', sentence: 'Login main does not exist' });
  });

  it('should refuse with disabled and the reason it was switched off', async () => {
    // Act
    const actual = await api({
      runtimes: { 'claude-default': runtimeFile({ disabled: { reason: 'billing' } }) },
    }).resolve('claude-default' as never);

    // Assert
    should(actual).deepEqual({
      ok: false,
      refusal: 'disabled',
      sentence: 'claude-default is switched off (billing)',
    });
  });

  it('should refuse with no_profile when the profile is missing', async () => {
    should(await api({ profiles: [] }).resolve('claude-default' as never)).deepEqual({
      ok: false,
      refusal: 'no_profile',
      sentence: 'Profile default does not exist',
    });
  });

  it('should refuse with not_signed_in when the login needs sign-in or the harness is off the machine', async () => {
    should(await api({ logins: [loginView({ word: 'needs_sign_in' })] }).resolve('claude-default' as never)).deepEqual({
      ok: false,
      refusal: 'not_signed_in',
      sentence: 'Login main needs sign-in',
    });
    should(await api({ harnesses: [] }).resolve('claude-default' as never)).deepEqual({
      ok: false,
      refusal: 'not_signed_in',
      sentence: 'claude-code is not on this machine',
    });
  });
});

describe('createRuntimesApi — adding an account makes its runtime (runtimes plan U3)', () => {
  it('should list a runtime for a login the moment it is added, named after it, on the profile of its harness', async () => {
    // Arrange — the same files, read before and after a login is added
    const before = api({ runtimes: {}, logins: [loginView({ id: 'acorn' })] });
    const after = api({
      runtimes: {},
      logins: [
        loginView({ id: 'acorn' }),
        loginView({ id: 'kimi', store: 'environment', harnesses: ['claude-code', 'codex'] }),
      ],
      templated: ['kimi'],
    });

    // Act
    const [listedBefore, listedAfter] = [await before.list(), await after.list()];

    // Assert — nothing was written: the files are empty both times
    should(listedBefore.map(summary => summary.id)).deepEqual(['acorn']);
    should(listedAfter.map(summary => summary.id)).deepEqual(['acorn', 'kimi']);
    should(listedAfter[1]).containDeep({ login: 'kimi', profile: 'ferretry-claude', harness: 'claude-code' });
  });

  it('should name a clashing login by its id and a suffix of that id alone, the same on every read in any order', async () => {
    // Arrange — the owner already has a runtime called "work" on another login
    const runtimes = { work: runtimeFile({ login: 'other' }) };
    const logins = [loginView({ id: 'other' }), loginView({ id: 'work' })];
    const clashing = `work-${stableSuffix('work')}`;

    // Act
    const first = await api({ runtimes, logins }).list();
    const second = await api({ runtimes, logins: [...logins].reverse() }).list();

    // Assert
    should(first.map(summary => summary.id)).deepEqual(second.map(summary => summary.id));
    should(first.map(summary => summary.id).toSorted()).deepEqual(['work', clashing].toSorted());
    should(first.find(summary => summary.id === clashing)?.login).equal('work');
  });

  it('should never re-point a name when another login is deleted: the survivors keep their names, the deleted one is not found', async () => {
    // Arrange — logins work and work-2, and an owner runtime "work" that clashes with the first
    const runtimes = { work: runtimeFile({ login: 'other' }) };
    const other = loginView({ id: 'other' });
    const [work, work2] = [loginView({ id: 'work' }), loginView({ id: 'work-2' })];
    const clashing = `work-${stableSuffix('work')}`;
    const before = api({ runtimes, logins: [other, work, work2] });
    const after = api({ runtimes, logins: [other, work2] });

    // Act
    const resolvedBefore = await before.resolve(clashing as never);
    const resolvedAfter = await after.resolve(clashing as never);
    const survivor = await after.resolve('work-2' as never);

    // Assert — the saved name found login work, then finds nothing (never login work-2)
    should(resolvedBefore.ok).be.true();
    if (resolvedBefore.ok) should(resolvedBefore.runtime.login).equal('work');
    should(resolvedAfter).containDeep({ ok: false, refusal: 'unknown' });
    should(survivor.ok).be.true();
    if (survivor.ok) should(survivor.runtime.login).equal('work-2');
  });

  it('should say a ready login with no runtime file is used by its derived runtime, and one that is not ready by none', async () => {
    // Arrange — the files hold no runtime; one login is ready, one needs sign-in (so derives none)
    const logins = [
      loginView({ id: 'claude-you' }),
      loginView({ id: 'codex-you', harness: 'codex', word: 'needs_sign_in' }),
    ];
    const rig = api({ runtimes: {}, logins });
    const users = loginUsers(
      () => new Map(),
      undefined,
      async handed => await rig.listFor(handed),
    );

    // Act
    const shown = await users.listed?.(logins);

    // Assert — the same names `list` (runtime ls) gives; a removal's `of` still names only files
    should((await rig.list()).map(summary => summary.id)).deepEqual(['claude-you']);
    should(shown).deepEqual({ 'claude-you': ['claude-you'], 'codex-you': [] });
    should(await users.of('claude-you')).deepEqual([]);
  });

  it('should mark a resolution derived only when no runtime file holds the name', async () => {
    // Arrange — `claude-you` is derived from its ready login; `play` is a file
    const rig = api({
      runtimes: { play: runtimeFile({ login: 'other' }) },
      logins: [loginView({ id: 'claude-you' }), loginView({ id: 'other' })],
    });

    // Act
    const derived = await rig.resolve('claude-you' as never);
    const file = await rig.resolve('play' as never);

    // Assert
    should(derived.ok && derived.derived).equal(true);
    should(file.ok && file.derived).equal(undefined);
  });

  it('should look the harness commands up before it reads which are installed', async () => {
    // Arrange — nothing is installed until the lookup is made, as on a daemon that has read no catalogue yet
    let looked = false;
    const rig = api({
      runtimes: {},
      logins: [loginView({ id: 'claude-you' })],
      installed: () => (looked ? ['claude'] : []),
      primeInstalled: async () => {
        looked = true;
      },
    });

    // Act / Assert
    should((await rig.list()).map(summary => summary.id)).deepEqual(['claude-you']);
  });

  it('should run a login that drives both CLIs on the first one installed here', async () => {
    // Arrange
    const both = loginView({ id: 'gateway', store: 'environment', harnesses: ['claude-code', 'codex'] });

    // Act
    const codexOnly = await api({
      runtimes: {},
      logins: [both],
      templated: ['gateway'],
      installed: () => ['codex'],
    }).list();
    const none = await api({ runtimes: {}, logins: [both], templated: ['gateway'], installed: () => [] }).list();

    // Assert
    should(codexOnly[0]).containDeep({ id: 'gateway', harness: 'codex', profile: 'ferretry-codex' });
    // Nothing installed: no runtime for it at all (the login stays, and needs the CLI)
    should(none).deepEqual([]);
  });
});

describe('createRuntimesApi — an environment login Logins withheld', () => {
  it('should not list a runtime for it: it would stand in for variables nobody read', async () => {
    // Arrange — a key login whose file is not a clean, checked version (no templates for it)
    const key = loginView({ id: 'kimi', store: 'environment' });

    // Act
    const actual = await api({ runtimes: {}, logins: [key], templated: [] }).list();

    // Assert
    should(actual).deepEqual([]);
  });

  it('should list no runtime for it, and not fail, when Logins cannot read the templates at all', async () => {
    // Arrange — the same key login, but the template read itself throws
    const key = loginView({ id: 'kimi', store: 'environment' });

    // Act
    const actual = await api({ runtimes: {}, logins: [key], templatesThrow: true }).list();

    // Assert
    should(actual).deepEqual([]);
  });
});

describe('createRuntimesApi — a login whose CLI is not installed', () => {
  it('should list NO runtime for a Claude-only key login when only Codex is installed', async () => {
    // Arrange
    const key = loginView({ id: 'kimi', store: 'environment' });

    // Act
    const actual = await api({ runtimes: {}, logins: [key], templated: ['kimi'], installed: () => ['codex'] }).list();
    const launchable = await api({
      runtimes: {},
      logins: [key],
      templated: ['kimi'],
      installed: () => ['claude'],
    }).list();

    // Assert
    should(actual).deepEqual([]);
    should(launchable.map(summary => summary.id)).deepEqual(['kimi']);
  });
});

describe('createRuntimesApi — a harness Runtimes has no behaviour for (runtimes plan U4b)', () => {
  it('should refuse a runtime on the fake third harness by name, even though that harness is installed', async () => {
    // Arrange: the third harness is on this machine (Ferrets lists it) and its login is ready.
    const third = THIRD_HARNESS_KEY as KnownHarnessKey;
    const runtimes = api({
      runtimes: { third: runtimeFile({ login: 'third-login' }) },
      logins: [loginView({ id: 'third-login', harness: third })],
      harnesses: [third, 'claude-code', 'codex'],
    });

    // Act
    const actual = await runtimes.get('third' as never);

    // Assert: the sentence is the one refusal, never "not on this machine" and never a launch.
    should(actual?.launch).deepEqual({ available: false, reason: `${third} is not supported here` });
  });

  it('should never pick the fake third harness as the default runtime, nor read it as Claude', async () => {
    // Arrange
    const third = THIRD_HARNESS_KEY as KnownHarnessKey;
    const runtimes = api({
      runtimes: { a: runtimeFile({ login: 'third-login' }), b: runtimeFile() },
      logins: [loginView({ id: 'third-login', harness: third }), loginView({ id: 'main' })],
      harnesses: [third, 'claude-code', 'codex'],
    });

    // Act
    const actual = await runtimes.list();

    // Assert
    should(actual.find(summary => summary.id === 'a')?.harness).equal(third);
    should(actual.find(summary => summary.id === 'a')?.launch.available).be.false();
    should(actual.find(summary => summary.id === 'b')?.launch.available).be.true();
  });
});

describe('runtime.start for a harness Runtimes has no behaviour for (runtimes plan U4b)', () => {
  it('should answer a start on the fake third harness with the one refusal, and start nothing', async () => {
    // Arrange
    const third = THIRD_HARNESS_KEY as KnownHarnessKey;
    const runtimes = api({
      runtimes: { third: runtimeFile({ login: 'third-login' }) },
      logins: [loginView({ id: 'third-login', harness: third })],
      harnesses: [third, 'claude-code', 'codex'],
    });
    const answer = runtimeStartAnswer({
      logins: { list: async () => ({ logins: [loginView({ id: 'third-login', harness: third })] }) as never },
      resolve: (id: never) => runtimes.resolve(id),
    } as never);

    // Act
    const actual = await answer.resolve('third');

    // Assert
    should(actual.ok).be.false();
    should(actual.ok === false ? actual.sentence : '').containEql(`${third} is not supported here`);
  });
});
