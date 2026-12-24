import { describe, expect, test } from 'bun:test';
import {
  HarnessLoginSubmissionSchema,
  HarnessLoginSubmitRequestSchema,
  LOGIN_KINDS,
  LoginListSchema,
  LoginViewSchema,
  loginLoosening,
} from '../../contract/index.ts';
import { fakeLogins, loginsConformance, sampleLogin } from '../../contract/testing/index.ts';
import manifest from '../../manifest.ts';

const route = (key: string) => manifest.actions.routes.find(candidate => candidate.key === key);

describe('logins contract', () => {
  test('the fake passes the conformance suite, empty and with a login', async () => {
    expect((await loginsConformance(() => fakeLogins())).ok).toBe(true);
    expect((await loginsConformance(() => fakeLogins([sampleLogin('work')]))).ok).toBe(true);
  });

  test('the manifest declares seventeen routes (thirteen reads and sign-ins, two reviewed change routes, the two token-login routes) under /v1/logins or /v1/models, the five login keys and the two machine.credentials keys (antigravity, kiro)', () => {
    expect(manifest.actions.routes).toHaveLength(17);
    expect(
      manifest.actions.routes.every(
        declared => declared.path.startsWith('/v1/logins') || declared.path.startsWith('/v1/models'),
      ),
    ).toBe(true);
    expect(manifest.hooks.takes.map(take => `${take.hook.name}:${'key' in take ? take.key : undefined}`)).toEqual(
      // the five login keys, the doctor row for the login folders (`logins-store`), then the machine credentials (Antigravity, Kiro)
      [
        ...LOGIN_KINDS.map(kind => `logins:${kind}`),
        'doctor.checks:undefined',
        'machine.credentials:antigravity',
        'machine.credentials:kiro',
      ],
    );
  });

  test('both token-login routes are person acts on fleet/configure, never stored, and audited', () => {
    for (const key of ['POST /v1/logins/:loginId/token/start', 'POST /v1/logins/:loginId/token/code']) {
      const declared = route(key);
      expect(declared?.caller).toBe('person');
      expect(String(declared?.capability?.capability)).toBe('fleet');
      expect(declared?.capability?.axis).toBe('configure');
      expect(declared?.noStore).toBe(true);
      expect(declared?.audit).not.toHaveProperty('skip');
    }
  });

  test('every sign-in route is a person act on fleet/configure, never stored', () => {
    for (const key of [
      'POST /v1/logins/sign-in',
      'GET /v1/logins/sign-in/:flowId',
      'POST /v1/logins/sign-in/:flowId',
      'DELETE /v1/logins/sign-in/:flowId',
    ]) {
      const declared = route(key);
      expect(declared?.caller).toBe('person');
      expect(String(declared?.capability?.capability)).toBe('fleet');
      expect(declared?.capability?.axis).toBe('configure');
      expect(declared?.noStore).toBe(true);
    }
  });

  test('Check now and Test are fleet/configure open to a ferret caller; the list and presets are fleet/use reads', () => {
    expect(route('POST /v1/logins/:loginId/check')?.capability?.axis).toBe('configure');
    expect(route('POST /v1/logins/:loginId/test')?.capability?.axis).toBe('configure');
    expect(route('GET /v1/logins')?.capability?.axis).toBe('use');
    expect(route('GET /v1/logins/presets')?.noStore).toBeUndefined();
  });

  test('S167 (declaration only) a login Test is recorded as a secret use and spends no value out', () => {
    expect(route('POST /v1/logins/:loginId/test')?.audit as unknown).toEqual({ record: 'secrets.used:login-test' });
  });

  test('a login row and the list have no field that could carry a token', () => {
    const row = sampleLogin('work');
    expect(LoginViewSchema.safeParse({ ...row, refreshToken: 'x' }).success).toBe(false);
    expect(LoginListSchema.safeParse({ format: 1, machine: 'm', logins: [row], accessToken: 'x' }).success).toBe(false);
  });

  test('a sign-in submission carries the value in, and no flow shape can hold a token out', () => {
    expect(HarnessLoginSubmitRequestSchema.safeParse({ code: 'abc' }).success).toBe(true);
    expect(HarnessLoginSubmitRequestSchema.safeParse({ method: 'recheck' }).success).toBe(true);
    expect(HarnessLoginSubmissionSchema.safeParse({ outcome: 'refused', reason: 'x', token: 'y' }).success).toBe(false);
  });

  test('dropping or raising a budget limit is a loosening; lowering or adding one is not', () => {
    const budget = (daily: number | undefined) => ({
      budget: daily === undefined ? undefined : { daily: { hard: daily } },
    });
    expect(loginLoosening('a', budget(5), budget(10))).toHaveLength(1);
    expect(loginLoosening('a', budget(5), {})).toHaveLength(1);
    expect(loginLoosening('a', budget(10), budget(5))).toEqual([]);
    expect(loginLoosening('a', {}, budget(5))).toEqual([]);
    expect(loginLoosening('a', undefined, budget(5))).toEqual([]);
  });

  test('says each budget change of a login’s own file by the setting, and promises no behaviour', () => {
    const word = (budget: object | undefined) => ({ budget });
    const cases: ReadonlyArray<readonly [string, object | undefined, object | undefined, readonly string[]]> = [
      [
        'trigger up',
        { daily: { trigger: 5 } },
        { daily: { trigger: 50 } },
        ['Login walk: the daily limit for new ferrets goes up to $50.00 (was $5.00)'],
      ],
      [
        'hard up',
        { daily: { hard: 10 } },
        { daily: { hard: 100 } },
        ['Login walk: the daily hard limit goes up to $100.00 (was $10.00)'],
      ],
      [
        'weekly',
        { weekly: { hard: 10.5 } },
        { weekly: { hard: 20.25 } },
        ['Login walk: the weekly hard limit goes up to $20.25 (was $10.50)'],
      ],
      [
        'weekly trigger',
        { weekly: { trigger: 1 } },
        { weekly: { trigger: 2 } },
        ['Login walk: the weekly limit for new ferrets goes up to $2.00 (was $1.00)'],
      ],
      [
        'a cent more than shown',
        { daily: { hard: 5 } },
        { daily: { hard: 5.004 } },
        ['Login walk: the daily hard limit goes up to $5.004 (was $5.00)'],
      ],
      [
        'a tiny amount',
        { daily: { hard: 0.001 } },
        { daily: { hard: 0.002 } },
        ['Login walk: the daily hard limit goes up to $0.002 (was $0.001)'],
      ],
      [
        'trigger removed',
        { daily: { trigger: 5, hard: 10 } },
        { daily: { hard: 10 } },
        ['Login walk: the daily limit for new ferrets is removed (was $5.00)'],
      ],
      [
        'hard removed',
        { daily: { trigger: 5, hard: 10 } },
        { daily: { trigger: 5 } },
        ['Login walk: the daily hard limit is removed (was $10.00)'],
      ],
      [
        'weekly removed',
        { weekly: { hard: 10 } },
        { daily: { hard: 10 } },
        ['Login walk: the weekly hard limit is removed (was $10.00)'],
      ],
      [
        'both levels',
        { daily: { trigger: 5, hard: 10 } },
        { daily: { trigger: 50, hard: 100 } },
        [
          'Login walk: the daily limit for new ferrets goes up to $50.00 (was $5.00)',
          'Login walk: the daily hard limit goes up to $100.00 (was $10.00)',
        ],
      ],
      [
        'whole budget gone',
        { daily: { trigger: 5 } },
        undefined,
        ['Login walk: the daily limit for new ferrets is removed (was $5.00)'],
      ],
    ];
    for (const [label, before, after, expected] of cases)
      expect({ label, said: loginLoosening('walk', word(before), word(after)) }).toEqual({ label, said: expected });
  });

  test('shows an amount as written when two decimals would hide it', () => {
    const up = (was: number, now: number) =>
      loginLoosening('walk', { budget: { daily: { hard: was } } }, { budget: { daily: { hard: now } } });
    expect(up(5, 5.004)).toEqual(['Login walk: the daily hard limit goes up to $5.004 (was $5.00)']);
    expect(up(1e-21, 2e-21)).toEqual(['Login walk: the daily hard limit goes up to $2e-21 (was $1e-21)']);
    expect(up(1e21, 2e21)).toEqual(['Login walk: the daily hard limit goes up to $2e+21 (was $1e+21)']);
    expect(up(0.001, 0.002)).not.toEqual(up(0.001, 0.003));
  });

  test('never shortens or changes a login id in a sentence', () => {
    const id = 'a-login-with-a-very-very-long-name-that-goes-on-and-on';
    expect(loginLoosening(id, { budget: { daily: { hard: 1 } } }, {})).toEqual([
      `Login ${id}: the daily hard limit is removed (was $1.00)`,
    ]);
  });

  test('names the leaf’s own login as "This login", and lowering a limit says nothing', () => {
    expect(
      loginLoosening('this login', { budget: { daily: { hard: 5 } } }, { budget: { daily: { hard: 9 } } }),
    ).toEqual(['This login: the daily hard limit goes up to $9.00 (was $5.00)']);
    expect(
      loginLoosening('this login', { budget: { daily: { hard: 9 } } }, { budget: { daily: { hard: 5 } } }),
    ).toEqual([]);
  });

  test('the mark "allowed for automatic moves" loosens when turned on — a new file included — and never when turned off', () => {
    const on = { allowAutoMove: true };
    const off = { allowAutoMove: false };
    expect(loginLoosening('a', {}, on)).toHaveLength(1);
    expect(loginLoosening('a', off, on)).toHaveLength(1);
    expect(loginLoosening('a', undefined, on)).toHaveLength(1);
    expect(loginLoosening('a', {}, on)[0]).toContain('login "a" is allowed for automatic moves');
    expect(loginLoosening('a', on, on)).toEqual([]);
    expect(loginLoosening('a', on, off)).toEqual([]);
    expect(loginLoosening('a', on, {})).toEqual([]);
    expect(loginLoosening('a', on, undefined)).toEqual([]);
    expect(loginLoosening('a', undefined, off)).toEqual([]);
    // a mark and a raised budget are two sentences
    expect(
      loginLoosening('a', { budget: { daily: { hard: 5 } } }, { ...on, budget: { daily: { hard: 9 } } }),
    ).toHaveLength(2);
  });
});
