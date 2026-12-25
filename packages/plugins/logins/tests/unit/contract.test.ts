import { describe, expect, test } from 'bun:test';
import {
  loginFileLoosens,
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

  test('a budget in a login file loosens nothing, whatever is done to it: nothing measures it', () => {
    const budget = (daily: number | undefined) => ({
      budget: daily === undefined ? undefined : { daily: { hard: daily } },
    });
    expect(loginLoosening('a', budget(5), budget(10))).toEqual([]);
    expect(loginLoosening('a', budget(5), {})).toEqual([]);
    expect(loginLoosening('a', budget(5), undefined)).toEqual([]);
    expect(loginLoosening('a', budget(10), budget(5))).toEqual([]);
    expect(loginLoosening('a', {}, budget(5))).toEqual([]);
    expect(loginLoosening('a', undefined, budget(5))).toEqual([]);
  });

  test('the mark "allowed for automatic moves" loosens when turned on — a new file included — and never when turned off', () => {
    const on = { allowAutoMove: true };
    const off = { allowAutoMove: false };
    expect(loginLoosening('a', {}, on)).toHaveLength(1);
    expect(loginLoosening('a', off, on)).toHaveLength(1);
    expect(loginLoosening('a', undefined, on)).toHaveLength(1);
    expect(loginLoosening('a', {}, on)).toEqual(['The Warden may move ferrets to and from the login a by itself.']);
    expect(loginLoosening(undefined, {}, on)).toEqual(['The Warden may move ferrets to and from this login by itself.']);
    expect(loginLoosening('a', on, on)).toEqual([]);
    expect(loginLoosening('a', on, off)).toEqual([]);
    expect(loginLoosening('a', on, {})).toEqual([]);
    expect(loginLoosening('a', on, undefined)).toEqual([]);
    expect(loginLoosening('a', undefined, off)).toEqual([]);
    // a mark and a raised budget: only the mark is a sentence
    expect(
      loginLoosening('a', { budget: { daily: { hard: 5 } } }, { ...on, budget: { daily: { hard: 9 } } }),
    ).toHaveLength(1);
  });

  test('the collection\'s loosens names the login through the place it is told, and says "this login" without one, in every sentence', () => {
    const on = { allowAutoMove: true } as never;
    const moved = (path: string) =>
      ({ store: 'environment', harness: 'claude-code', env: { ANTHROPIC_AUTH_TOKEN: '${secret:ACME_KEY}', ANTHROPIC_BASE_URL: path } }) as never;
    expect(loginFileLoosens(undefined, on, { name: 'amber', names: () => [] })).toEqual([
      'The Warden may move ferrets to and from the login amber by itself.',
    ]);
    expect(loginFileLoosens(undefined, on)).toEqual(['The Warden may move ferrets to and from this login by itself.']);
    expect(loginFileLoosens(moved('https://a.example.test'), moved('https://b.example.test'), { name: 'amber', names: () => [] })[0]).toBe(
      'the login amber would send its key to b.example.test (now a.example.test)',
    );
    expect(loginFileLoosens(moved('https://a.example.test'), moved('https://b.example.test'))[0]).toBe(
      'this login would send its key to b.example.test (now a.example.test)',
    );
  });
});
