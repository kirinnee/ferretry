import { describe, expect, test } from 'bun:test';
import type { RuntimesApi } from '@ferretry/plugin-runtimes/contract';
import type { FerretPaneLimit } from '@ferretry/core-ferrets/contract';
import { WardenFleetFacts } from '../../daemon/adapters/fleet-facts.ts';
import type { LoginFactsApi, UsageHeadroomApi } from '../../contract/others.ts';

type Runtimes = Pick<RuntimesApi, 'catalog' | 'tools' | 'resolve'>;
type Catalog = Awaited<ReturnType<RuntimesApi['catalog']>>;

const row = (name: string, extra: { login?: string } = {}): Catalog[number] =>
  ({
    name,
    wrapper: `${name}-wrapper`,
    credential: { id: extra.login ?? `${name}-login`, store: 'ferretry' },
  }) as unknown as Catalog[number];

const NOW = '2026-11-14T10:00:00.000Z';

function facts(
  parts: {
    readonly runtimes?: Runtimes | undefined;
    readonly logins?: LoginFactsApi | undefined;
    readonly usage?: UsageHeadroomApi | undefined;
    readonly ferrets?: () => Promise<readonly FerretPaneLimit[]>;
    readonly staleAfterMs?: () => Promise<number | undefined>;
    readonly busyRuntimes?: () => Promise<readonly string[]>;
  } = {},
) {
  const runtimes: Runtimes | undefined =
    'runtimes' in parts
      ? parts.runtimes
      : {
          catalog: async () => [row('alpha'), row('beta', { login: 'shared' }), row('delta')],
          tools: async () => [],
          resolve: async () => ({ ok: true }) as never,
        };
  return new WardenFleetFacts(
    () => runtimes,
    () => ('logins' in parts ? parts.logins : { list: async () => ({ logins: [] }) }),
    () => parts.usage,
    parts.ferrets ?? (async () => []),
    () => NOW,
    parts.staleAfterMs ?? (async () => undefined),
    parts.busyRuntimes ?? (async () => []),
  ).facts();
}

describe('the fleet facts the Warden moves a ferret from (the real adapter)', () => {
  test('refuses to choose a login blind when Runtimes is not there', async () => {
    await expect(facts({ runtimes: undefined })).rejects.toThrow('no login can be chosen');
  });

  test('carries the age a usage reading may have, and leaves it to the default when it cannot be read', async () => {
    expect((await facts({ staleAfterMs: async () => 45_000 })).staleAfterMs).toBe(45_000);
    expect('staleAfterMs' in (await facts({ staleAfterMs: async () => undefined }))).toBe(false);
    expect(
      'staleAfterMs' in
        (await facts({
          staleAfterMs: async () => {
            throw new Error('the file could not be read');
          },
        })),
    ).toBe(false);
    expect('staleAfterMs' in (await facts())).toBe(false);
  });

  test('reads the runtimes, the tools and the logins, and stamps the time', async () => {
    const result = await facts({
      logins: { list: async () => ({ logins: [{ id: 'alpha-login', status: { word: 'ready' } }] }) },
    });
    expect(result.runtimes.map(runtime => runtime.name)).toEqual(['alpha', 'beta', 'delta']);
    expect(result.credentials).toEqual([{ id: 'alpha-login', status: { word: 'ready' } }] as never);
    expect(result.tools).toEqual([]);
    expect(result.unlaunchable).toEqual({});
    expect(result.paneLimits?.size).toBe(0);
    expect(result.now).toBe(NOW);
  });

  test('C-110 Logins that cannot be read refuses to choose a login: never every login read as signed out', async () => {
    await expect(
      facts({
        logins: {
          list: async () => {
            throw new Error('logins is down');
          },
        },
      }),
    ).rejects.toThrow('the logins could not be read, so no login can be chosen');
  });

  test('C-110 an absent Logins refuses to choose a login, as an absent Runtimes does', async () => {
    await expect(facts({ logins: undefined })).rejects.toThrow('the logins are not available');
  });

  test('a limit is the login’s: named directly, or through the runtime that hit it, first word kept', async () => {
    const result = await facts({
      usage: {
        headroomPercent: async () => undefined,
        paneLimits: async () => [
          { runtime: 'alpha', notice: 'usage window', spend: false, retryAt: 5 },
          { login: 'shared', notice: 'budget', spend: true },
          { runtime: 'nowhere', notice: 'lost', spend: false },
          { notice: 'nameless', spend: false },
        ],
      },
      ferrets: async () => [{ ferret: 'f1', login: 'alpha-login', notice: 'ferret saw it', spend: false } as never],
    });
    expect([...(result.paneLimits ?? [])]).toEqual([
      ['alpha-login', { notice: 'ferret saw it', spend: false }],
      ['shared', { notice: 'budget', spend: true }],
    ]);
  });

  test('a pane limit that cannot be read, or a usage provider without one, only ever adds nothing', async () => {
    const broken = await facts({
      usage: {
        headroomPercent: async () => undefined,
        paneLimits: async () => {
          throw new Error('usage is down');
        },
      },
      ferrets: async () => {
        throw new Error('ferrets is down');
      },
    });
    expect(broken.paneLimits?.size).toBe(0);
    const bare = await facts({ usage: { headroomPercent: async () => undefined } });
    expect(bare.paneLimits?.size).toBe(0);
  });

  test('a runtime the start would refuse is named unlaunchable with the start’s own sentence', async () => {
    const result = await facts({
      runtimes: {
        catalog: async () => [row('alpha'), row('beta'), row('gamma'), row('Not A Name'), row('delta')],
        tools: async () => [],
        resolve: async id =>
          id === 'alpha'
            ? ({ ok: false, refusal: 'unknown', sentence: 'no runtime alpha' } as never)
            : id === 'beta'
              ? ({ ok: false, refusal: 'not_signed_in', sentence: 'signed out' } as never)
              : ({ ok: true } as never),
      },
    });
    expect(result.unlaunchable).toEqual({
      'alpha-wrapper': 'no runtime alpha',
      'Not A Name-wrapper': 'Not A Name is not a runtime name',
    });
  });
});

describe('the self-renewing login facts the adapter reads at the boundary', () => {
  const read = async (login: Record<string, unknown>) =>
    (
      await facts({
        logins: { list: async () => ({ logins: [{ id: 'l1', status: { word: 'ready' }, ...login }] }) as never },
      })
    ).credentials[0];

  test('a well formed provider, ended, counter and expected end are kept', async () => {
    const credential = await read({
      provider: 'openai',
      ended: { signIn: 2, reason: 'revoked', since: NOW, extra: 'dropped' },
      signInCounter: 3,
      expectedEndAt: NOW,
    });
    expect(credential).toEqual({
      id: 'l1',
      status: { word: 'ready' },
      provider: 'openai',
      ended: { signIn: 2, reason: 'revoked', since: NOW },
      signInCounter: 3,
      expectedEndAt: NOW,
    } as never);
  });

  test('only an explicit true is the owner’s mark: false, absent and anything else read as unmarked', async () => {
    expect(await read({ allowAutoMove: true })).toEqual({
      id: 'l1',
      status: { word: 'ready' },
      allowAutoMove: true,
    } as never);
    for (const unmarked of [{ allowAutoMove: false }, { allowAutoMove: 'true' }, { allowAutoMove: 1 }, {}]) {
      expect(await read(unmarked)).toEqual({ id: 'l1', status: { word: 'ready' } } as never);
    }
  });

  test('a malformed one is absent, and the row is never rejected for it', async () => {
    for (const bad of [
      { provider: 'google', ended: 'yes', signInCounter: -1, expectedEndAt: 5 },
      { ended: { signIn: 1.5, reason: 'x', since: NOW }, signInCounter: 1.5 },
      { ended: { signIn: 1, reason: 7, since: NOW } },
      { ended: ['no'] },
    ]) {
      expect(await read(bad)).toEqual({ id: 'l1', status: { word: 'ready' } } as never);
    }
  });
});

describe('Usage’s steady reads laid over the logins (piece 13)', () => {
  const usageOf = (word: number) => ({
    fiveHour: { usedPercent: word },
    weekly: { usedPercent: word },
  });
  const logins = {
    list: async () =>
      ({
        logins: [
          { id: 'alpha-login', usage: { ...usageOf(10), at: '2026-11-14T08:00:00.000Z' } },
          { id: 'shared', usage: usageOf(20) },
        ],
      }) as never,
  };
  const FRESH = '2026-11-14T09:59:50.000Z';
  const usageWith = (readings: UsageHeadroomApi['readings']): UsageHeadroomApi => ({
    headroomPercent: async () => undefined,
    ...(readings === undefined ? {} : { readings }),
  });

  test('asks Usage once, with every login and only the busy ones: the working ferrets’ own', async () => {
    const asked: unknown[] = [];
    await facts({
      logins,
      busyRuntimes: async () => ['alpha', 'nowhere'],
      usage: usageWith(async request => {
        asked.push(request);
        return [];
      }),
    });
    expect(asked).toEqual([{ logins: ['alpha-login', 'shared'], busy: ['alpha-login'] }]);
  });

  test('a provider reading Usage stamped fresh replaces the row’s usage and carries that stamp as its age', async () => {
    const result = await facts({
      logins,
      usage: usageWith(async () => [
        { login: 'alpha-login', source: 'provider', freshAt: FRESH, reading: usageOf(95) },
      ]),
    });
    expect(result.credentials.find(row => row.id === 'alpha-login')?.usage).toEqual({ ...usageOf(95), at: FRESH });
    expect(result.credentials.find(row => row.id === 'shared')?.usage).toEqual(usageOf(20));
  });

  test('a cached native reading, or one with no stamp, is never made fresh', async () => {
    const result = await facts({
      logins,
      usage: usageWith(async () => [
        { login: 'alpha-login', source: 'cached-native', freshAt: FRESH, reading: usageOf(95) },
        { login: 'shared', source: 'provider', reading: usageOf(95) },
      ]),
    });
    expect(result.credentials.map(row => row.usage)).toEqual([
      { ...usageOf(10), at: '2026-11-14T08:00:00.000Z' },
      usageOf(20),
    ] as never);
  });

  test('a stamp that is not an instant, or a reading that is not a usage, changes nothing', async () => {
    const result = await facts({
      logins,
      usage: usageWith(async () => [
        { login: 'alpha-login', source: 'provider', freshAt: 'yesterday', reading: usageOf(95) },
        { login: 'shared', source: 'provider', freshAt: FRESH, reading: { fiveHour: 'full' } },
      ]),
    });
    expect(result.credentials.map(row => row.usage)).toEqual([
      { ...usageOf(10), at: '2026-11-14T08:00:00.000Z' },
      usageOf(20),
    ] as never);
  });

  test('a Usage that cannot read, has no steady reads, or a busy list that fails, leaves the rows as Logins gave them', async () => {
    const plain = (await facts({ logins })).credentials;
    for (const parts of [
      {
        usage: usageWith(async () => {
          throw new Error('usage is down');
        }),
      },
      { usage: usageWith(undefined) },
      { usage: undefined },
      {
        usage: usageWith(async () => []),
        busyRuntimes: async () => {
          throw new Error('ferrets is down');
        },
      },
    ])
      expect((await facts({ logins, ...parts })).credentials).toEqual(plain);
  });
});
