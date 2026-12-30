import { describe, expect, test } from 'bun:test';
import type { RuntimesApi } from '@ferretry/plugin-runtimes/contract';
import type { FerretPaneLimit } from '@ferretry/core-ferrets/contract';
import { WardenFleetFacts } from '../../daemon/adapters/fleet-facts.ts';
import type { LoginFactsApi, UsageHeadroomApi } from '../../contract/others.ts';
import { allowedMove } from '../../daemon/lib/auto-move-allowed.ts';
import { providerOf, rankMoveTargets } from '../../daemon/lib/auto-move.ts';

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
    readonly states?: () => Promise<ReadonlyMap<string, string>>;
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
    parts.states,
  ).facts();
}

describe('the fleet facts the Warden moves a ferret from (the real adapter)', () => {
  test('refuses to choose a login blind when Runtimes is not there', async () => {
    await expect(facts({ runtimes: undefined })).rejects.toThrow('no login can be chosen');
  });

  test('carries the zone a device really reported, and none from Usage off or a Usage without it', async () => {
    const withZone = (reportedTimeZone: (() => string | undefined) | undefined): UsageHeadroomApi => ({
      headroomPercent: async () => undefined,
      ...(reportedTimeZone === undefined ? {} : { reportedTimeZone }),
    });
    expect((await facts({ usage: withZone(() => 'America/Los_Angeles') })).reportedZone).toBe('America/Los_Angeles');
    expect((await facts({ usage: withZone(() => undefined) })).reportedZone).toBeUndefined();
    expect((await facts({ usage: withZone(undefined) })).reportedZone).toBeUndefined();
    expect((await facts({ usage: undefined })).reportedZone).toBeUndefined();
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

  describe('the list a real home writes: the plugin KEY (claude-code), never the family a ferret says (claude)', () => {
    const MODEL = 'exact-model';
    const keyed = (name: string, harness: string): Catalog[number] =>
      ({
        ...row(name),
        harness,
        launch: { available: true },
        modelSet: { source: 'model-set', models: [{ id: MODEL, available: true }] },
      }) as unknown as Catalog[number];
    const REAL = (): Runtimes => ({
      catalog: async () => [
        keyed('claude-a', 'claude-code'),
        keyed('claude-b', 'claude-code'),
        keyed('claude-c', 'claude-code'),
        keyed('codex-a', 'codex'),
        keyed('codex-b', 'codex'),
      ],
      tools: async () => [
        { harness: 'claude-code', label: 'Claude Code', installed: true },
        { harness: 'codex', label: 'Codex', installed: true },
      ],
      resolve: async () => ({ ok: true }) as never,
    });
    const ready = async (
      agent: string,
      harness: 'claude' | 'codex',
      trigger: 'rate_limited' | 'login_ended',
      logins: LoginFactsApi = { list: async () => ({ logins: [] }) },
    ) => {
      const read = await facts({ runtimes: REAL(), logins });
      return rankMoveTargets({
        source: { agent, harness, model: MODEL },
        facts: read,
        targets: [],
        minHeadroomPercent: 0,
        trigger,
      }).ready.map(runtime => runtime.name);
    };

    test('a Claude ferret that hit its limit has the other Claude logins to move to, and never a Codex one', async () => {
      expect(await ready('claude-a', 'claude', 'rate_limited')).toEqual(['claude-b', 'claude-c']);
    });

    test('a Claude ferret whose login ended has them too', async () => {
      expect(await ready('claude-a', 'claude', 'login_ended')).toEqual(['claude-b', 'claude-c']);
    });

    test('a harness word the family table has no row for stays as it is: never read as Claude, so no move is judged for it', async () => {
      const read = await facts({
        runtimes: {
          catalog: async () => [keyed('claude-a', 'claude-code'), keyed('other-a', 'some-other')],
          tools: async () => [{ harness: 'some-other', label: 'Other', installed: true }],
          resolve: async () => ({ ok: true }) as never,
        },
      });
      expect(read.runtimes.map(runtime => runtime.harness as string)).toEqual(['claude', 'some-other']);
      expect(read.tools.map(tool => tool.harness)).toEqual(['some-other']);
    });

    test('a login that declares no provider reads as the provider of its own harness: anthropic for Claude, openai for Codex', async () => {
      const read = await facts({ runtimes: REAL() });
      const providers = read.runtimes.map(runtime => [runtime.name, providerOf(runtime, read)]);
      expect(providers).toEqual([
        ['claude-a', 'anthropic'],
        ['claude-b', 'anthropic'],
        ['claude-c', 'anthropic'],
        ['codex-a', 'openai'],
        ['codex-b', 'openai'],
      ]);
    });

    test('Codex is unchanged: its own word was always the family', async () => {
      expect(await ready('codex-a', 'codex', 'rate_limited')).toEqual(['codex-b']);
    });

    test('a pair is moved without asking only when BOTH logins are marked; any other pair is a question to the owner', async () => {
      const marked = (...ids: string[]): LoginFactsApi => ({
        list: async () => ({
          logins: ['claude-a-login', 'claude-b-login', 'claude-c-login'].map(id => ({
            id,
            status: { word: 'ready' },
            ...(ids.includes(id) ? { allowAutoMove: true } : {}),
          })),
        }),
      });
      const decide = async (ids: string[]) => {
        const read = await facts({ runtimes: REAL(), logins: marked(...ids) });
        const target = read.runtimes.find(runtime => runtime.name === 'claude-b');
        return target === undefined ? 'no target' : allowedMove(read, 'claude-a', target);
      };
      expect(await decide(['claude-a-login', 'claude-b-login'])).toEqual({
        from: 'claude-a-login',
        to: 'claude-b-login',
      });
      expect(await decide(['claude-a-login'])).toBeUndefined();
      expect(await decide(['claude-b-login'])).toBeUndefined();
      expect(await decide([])).toBeUndefined();
    });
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

  test('a login nobody answered for is allowed from the hour after the notice on; a yes in words at once; nothing said of it, or not to be read, is no', async () => {
    const now = Date.parse(NOW);
    const said = { logins: { yes: 'yes', unset: 'unset' }, addresses: { yes: '', unset: '' } };
    const rows = async (answer: () => Promise<typeof said & { from?: number }>) => {
      const read = await facts({
        logins: {
          list: async () => ({
            logins: ['yes', 'unset', 'unsaid'].map(id => ({ id, status: { word: 'ready' }, allowAutoMove: true })),
          }),
          autoMoveAnswers: answer,
        },
      });
      return [
        read.movesFrom,
        ...read.credentials.map(
          row => (row.moveSaid ? 'said ' : '') + (row.allowAutoMove ? 'moves' : row.movesLater ? 'later' : 'no'),
        ),
      ];
    };
    expect(await rows(async () => said)).toEqual([undefined, 'said moves', 'later', 'no']);
    expect(await rows(async () => ({ ...said, from: now + 1 }))).toEqual([now + 1, 'said moves', 'later', 'no']);
    expect(await rows(async () => ({ ...said, from: now }))).toEqual([now, 'said moves', 'moves', 'no']);
    expect(await rows(async () => await Promise.reject(new Error('down')))).toEqual([undefined, 'no', 'no', 'no']);
  });

  test('where a login goes is what its file says, whatever the list knows of it; one nothing is said of goes nobody knows where', async () => {
    const read = await facts({
      logins: {
        list: async () => ({
          logins: ['own', 'gateway', 'unsaid'].map(id => ({ id, status: { word: 'ready' }, allowAutoMove: true })),
        }),
        autoMoveAnswers: async () => ({
          logins: { own: 'yes', gateway: 'yes', unsaid: 'yes' },
          addresses: { own: '', gateway: 'https://gateway.example.com' },
        }),
      },
    });
    expect(read.credentials.map(row => row.goesTo)).toEqual([
      {},
      { address: 'https://gateway.example.com' },
      { unknown: true },
    ]);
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

  test('a Usage that cannot read, or has no steady reads, leaves the rows as Logins gave them', async () => {
    const plain = (await facts({ logins })).credentials;
    for (const parts of [
      {
        usage: usageWith(async () => {
          throw new Error('usage is down');
        }),
      },
      { usage: usageWith(undefined) },
      { usage: undefined },
    ])
      expect((await facts({ logins, ...parts })).credentials).toEqual(plain);
  });

  test('a provider row OLDER than the stamp Logins already carries never replaces it; an equal one neither', async () => {
    const stamped = {
      list: async () =>
        ({
          logins: [
            { id: 'alpha-login', usage: { ...usageOf(10), at: '2026-11-14T09:59:55.000Z' } },
            { id: 'shared', usage: { ...usageOf(20), provider: { at: '2026-11-14T09:59:55.000Z', windows: [] } } },
          ],
        }) as never,
    };
    const result = await facts({
      logins: stamped,
      usage: usageWith(async () => [
        { login: 'alpha-login', source: 'provider', freshAt: '2026-11-14T09:59:40.000Z', reading: usageOf(95) },
        { login: 'shared', source: 'provider', freshAt: '2026-11-14T09:59:55.000Z', reading: usageOf(95) },
      ]),
    });
    expect(result.credentials.map(row => row.usage)).toEqual([
      { ...usageOf(10), at: '2026-11-14T09:59:55.000Z' },
      { ...usageOf(20), provider: { at: '2026-11-14T09:59:55.000Z', windows: [] } },
    ] as never);
  });

  test('a NEWER provider row replaces a row whose own stamp is missing or not an instant', async () => {
    const result = await facts({
      logins: {
        list: async () =>
          ({
            logins: [
              { id: 'alpha-login', usage: { ...usageOf(10), at: 'long ago' } },
              { id: 'shared', usage: usageOf(20) },
            ],
          }) as never,
      },
      usage: usageWith(async () => [
        { login: 'alpha-login', source: 'provider', freshAt: FRESH, reading: usageOf(95) },
        { login: 'shared', source: 'provider', freshAt: FRESH, reading: usageOf(96) },
      ]),
    });
    expect(result.credentials.map(row => row.usage)).toEqual([
      { ...usageOf(95), at: FRESH },
      { ...usageOf(96), at: FRESH },
    ] as never);
  });

  describe('a newer provider row that leaves a window out', () => {
    const FUTURE = '2026-11-14T12:00:00.000Z';
    const PAST = '2026-11-14T09:00:00.000Z';
    const full = (resetsAt: string) => ({ usedPercent: 100, resetsAt });
    const loginsWith = (fiveHour: unknown, weekly: unknown) => ({
      list: async () =>
        ({
          logins: [{ id: 'alpha-login', usage: { fiveHour, weekly, at: '2026-11-14T09:59:55.000Z' } }],
        }) as never,
    });
    const readFresh = async (existing: { fiveHour: unknown; weekly: unknown }, reading: unknown) =>
      (
        await facts({
          logins: loginsWith(existing.fiveHour, existing.weekly),
          usage: usageWith(async () => [
            { login: 'alpha-login', source: 'provider', freshAt: '2026-11-14T09:59:59.000Z', reading },
          ]),
        })
      ).credentials[0]?.usage;
    const AT = '2026-11-14T09:59:59.000Z';

    test('keeps the exhausted window whose reset is still ahead, and takes the rest from the newer row', async () => {
      expect(
        await readFresh(
          { fiveHour: full(FUTURE), weekly: { usedPercent: 40 } },
          { fiveHour: {}, weekly: { usedPercent: 41 } },
        ),
      ).toEqual({ fiveHour: full(FUTURE), weekly: { usedPercent: 41 }, at: AT } as never);
      expect(
        await readFresh(
          { fiveHour: { usedPercent: 3 }, weekly: full(FUTURE) },
          { fiveHour: { usedPercent: 4 }, weekly: { usedPercent: undefined } },
        ),
      ).toEqual({ fiveHour: { usedPercent: 4 }, weekly: full(FUTURE), at: AT } as never);
    });

    test('an exhausted window said by its left share is kept the same way', async () => {
      const byLeft = { leftPercent: 0, resetsAt: FUTURE };
      expect(
        await readFresh({ fiveHour: byLeft, weekly: { usedPercent: 1 } }, { fiveHour: {}, weekly: { usedPercent: 2 } }),
      ).toEqual({ fiveHour: byLeft, weekly: { usedPercent: 2 }, at: AT } as never);
    });

    test('drops nothing that is not an exhausted, still unreset window: a reset one, a roomy one and a newer measure', async () => {
      const partial = { fiveHour: {}, weekly: { usedPercent: 2 } };
      // The reset is behind us: the window has come back, the omission stands.
      expect(await readFresh({ fiveHour: full(PAST), weekly: { usedPercent: 1 } }, partial)).toEqual({
        ...partial,
        at: AT,
      } as never);
      // Not full.
      expect(await readFresh({ fiveHour: { usedPercent: 99, resetsAt: FUTURE }, weekly: {} }, partial)).toEqual({
        ...partial,
        at: AT,
      } as never);
      // Full but with no reset to wait for.
      expect(await readFresh({ fiveHour: { usedPercent: 100 }, weekly: {} }, partial)).toEqual({
        ...partial,
        at: AT,
      } as never);
      // The newer row measured the window: its number stands even when lower.
      expect(
        await readFresh(
          { fiveHour: full(FUTURE), weekly: {} },
          { fiveHour: { usedPercent: 10 }, weekly: { usedPercent: 2 } },
        ),
      ).toEqual({ fiveHour: { usedPercent: 10 }, weekly: { usedPercent: 2 }, at: AT } as never);
      // A window that only names its reset is still a window the row said something of.
      expect(
        await readFresh(
          { fiveHour: full(FUTURE), weekly: {} },
          { fiveHour: { resetsAt: PAST }, weekly: { usedPercent: 2 } },
        ),
      ).toEqual({ fiveHour: { resetsAt: PAST }, weekly: { usedPercent: 2 }, at: AT } as never);
    });
  });

  test('a busy set that cannot be read is no empty one: the rows come back as Logins gave them and Usage is never asked', async () => {
    let asked = 0;
    const plain = (await facts({ logins })).credentials;
    const result = await facts({
      logins,
      busyRuntimes: async () => {
        throw new Error('ferrets is down');
      },
      usage: usageWith(async () => {
        asked += 1;
        return [{ login: 'alpha-login', source: 'provider', freshAt: FRESH, reading: usageOf(95) }];
      }),
    });
    expect(asked).toBe(0);
    expect(result.credentials).toEqual(plain);
  });

  describe('the start of a limit with no time', () => {
    const noTime = (ferret: string, login: string, extra: { spend?: boolean; retryAt?: number } = {}) =>
      ({ ferret, login, notice: `${ferret} hit it`, spend: extra.spend ?? false, ...extra }) as never;
    const at = (iso: string) => Date.parse(iso);
    const older = '2026-11-14T08:00:00.000Z';
    const newer = '2026-11-14T09:00:00.000Z';

    test('is the ferret’s stateAt from the Ferrets list, and a ferret the list does not name has none, so its limit holds', async () => {
      const result = await facts({
        ferrets: async () => [noTime('f1', 'alpha-login'), noTime('f2', 'delta-login'), noTime('f3', 'beta-login')],
        states: async () =>
          new Map([
            ['f1', older],
            ['f3', 'not a time'],
          ]),
      });
      expect(result.paneLimits?.get('alpha-login')).toEqual({ notice: 'f1 hit it', spend: false, since: at(older) });
      expect(result.paneLimits?.get('delta-login')).toEqual({ notice: 'f2 hit it', spend: false });
      expect(result.paneLimits?.get('beta-login')).toEqual({ notice: 'f3 hit it', spend: false });
    });

    test('is the newest of two ferrets on one login, held for good when either start is unknown, and a spend limit if either is', async () => {
      const two = await facts({
        ferrets: async () => [noTime('f1', 'alpha-login'), noTime('f2', 'alpha-login', { spend: true })],
        states: async () =>
          new Map([
            ['f1', older],
            ['f2', newer],
          ]),
      });
      expect(two.paneLimits?.get('alpha-login')).toEqual({ notice: 'f1 hit it', spend: true, since: at(newer) });

      const unknown = await facts({
        ferrets: async () => [noTime('f1', 'alpha-login'), noTime('f2', 'alpha-login')],
        states: async () => new Map([['f1', older]]),
      });
      expect(unknown.paneLimits?.get('alpha-login')).toEqual({ notice: 'f1 hit it', spend: false });
      const unknownFirst = await facts({
        ferrets: async () => [noTime('f2', 'alpha-login'), noTime('f1', 'alpha-login')],
        states: async () => new Map([['f1', older]]),
      });
      expect(unknownFirst.paneLimits?.get('alpha-login')).toEqual({ notice: 'f2 hit it', spend: false });
    });

    test('keeps a timed limit as first said, and a row of the Usage feed neither replaces nor merges into the ferrets’ limit', async () => {
      const result = await facts({
        ferrets: async () => [
          noTime('f1', 'alpha-login', { retryAt: 4_000_000_000_000 }),
          noTime('f2', 'alpha-login'),
          noTime('f3', 'delta-login'),
        ],
        states: async () =>
          new Map([
            ['f1', older],
            ['f2', newer],
            ['f3', older],
          ]),
        usage: {
          headroomPercent: async () => undefined,
          paneLimits: async () =>
            [
              { login: 'delta-login', notice: 'feed says so', spend: false },
              { login: 'beta-login', notice: 'feed only', spend: false },
            ] as never,
        },
      });
      expect(result.paneLimits?.get('alpha-login')).toEqual({
        notice: 'f1 hit it',
        spend: false,
        retryAt: 4_000_000_000_000,
        since: at(older),
      });
      expect(result.paneLimits?.get('delta-login')).toEqual({ notice: 'f3 hit it', spend: false, since: at(older) });
      expect(result.paneLimits?.get('beta-login')).toEqual({ notice: 'feed only', spend: false });
    });

    test('is none, and every such limit holds, when the Ferrets list cannot be read', async () => {
      const result = await facts({
        ferrets: async () => [noTime('f1', 'alpha-login')],
        states: async () => {
          throw new Error('the list is not answering');
        },
      });
      expect(result.paneLimits?.get('alpha-login')).toEqual({ notice: 'f1 hit it', spend: false });
    });
  });
});
