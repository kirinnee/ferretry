import { describe, expect, test } from 'bun:test';
import {
  HarnessLoginSubmissionSchema,
  HarnessLoginSubmitRequestSchema,
  LOGIN_KINDS,
  LoginListSchema,
  LoginViewSchema,
  allowsAutoMove,
  loginFileLoosens,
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

  test('the manifest declares twenty-three routes (fourteen reads and sign-ins, three reviewed change routes (stage, apply, give back), the two token-login routes, four of the own accounts) under /v1/logins or /v1/models, the five login keys and the two machine.credentials keys (antigravity, kiro)', () => {
    expect(manifest.actions.routes).toHaveLength(23);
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

  test('giving a staged change back is a narrowing person act: the grant and the device are asked, never a passkey', () => {
    const declared = route('DELETE /v1/logins/changes/:changeId');
    expect(declared?.caller).toBe('person');
    expect(declared?.capability?.narrowing).toBe(true);
    expect(String(declared?.capability?.capability)).toBe('fleet');
    expect(declared?.capability?.axis).toBe('configure');
    expect(declared?.noStore).toBe(true);
    expect(declared?.unlockExempt).toBeUndefined();
    expect(declared?.audit).not.toHaveProperty('skip');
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

  test('a login change (its address too) is fleet/configure to stage and to apply, and only a person applies it', () => {
    const [stage, apply] = [route('POST /v1/logins/changes'), route('POST /v1/logins/changes/:changeId/apply')];
    for (const declared of [stage, apply]) {
      expect(String(declared?.capability?.capability)).toBe('fleet');
      expect(declared?.capability?.axis).toBe('configure');
      expect(declared?.noStore).toBe(true);
    }
    expect(apply?.caller).toBe('person');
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
    expect(loginLoosening('a', budget(10), budget(5))).toEqual([]);
    expect(loginLoosening('a', {}, budget(5))).toEqual([]);
    expect(loginLoosening('a', undefined, budget(5))).toEqual([]);
  });

  test('a login file that goes away loosens, whatever stood in it: the budgets count by login id, and the file cannot see them', () => {
    const sentences = [
      'login "a" is removed, which may leave a budget that counts and stops it',
      'it stays in effect until you say yes',
    ];
    expect(loginLoosening('a', {}, undefined)).toEqual(sentences);
    expect(loginLoosening('a', { allowAutoMove: true, budget: { daily: { hard: 5 } } }, undefined)).toEqual(sentences);
    expect(loginLoosening(undefined, {}, undefined)[0]).toStartWith('this login is removed');
    expect(loginLoosening('a', undefined, undefined)).toEqual([]);
    const file = { harness: 'claude-code', store: 'host' } as never;
    expect(loginFileLoosens(file, undefined, { name: 'a', names: () => [] })).toEqual(sentences);
  });

  test('every login is allowed for automatic moves until the owner takes it out: only letting one in again loosens', () => {
    const on = { allowAutoMove: true };
    const off = { allowAutoMove: false };
    expect([allowsAutoMove({}), allowsAutoMove(on), allowsAutoMove(off)]).toEqual([true, true, false]);
    expect(loginLoosening('a', off, on)).toHaveLength(1);
    expect(loginLoosening('a', off, on)[0]).toContain('login "a" is allowed for automatic moves');
    // The key taken out of the file says the same as `true`: nobody but the owner lets a login in that way either.
    expect(loginLoosening('a', off, {})).toHaveLength(1);
    expect(loginLoosening('a', off, off)).toEqual([]);
    // A yes in words counts at once and also for a login with another address, so only the owner writes one, into a new file too.
    expect(loginLoosening('a', {}, on)).toHaveLength(1);
    expect(loginLoosening('a', undefined, on)).toHaveLength(1);
    expect(loginLoosening('a', on, on)).toEqual([]);
    // A new login that says nothing is as every other.
    expect(loginLoosening('a', undefined, {})).toEqual([]);
    expect(loginLoosening('a', on, off)).toEqual([]);
    expect(loginLoosening('a', on, {})).toEqual([]);
    expect(loginLoosening('a', undefined, off)).toEqual([]);
    // a mark and a raised budget: only the mark is a sentence
    expect(
      loginLoosening('a', { ...off, budget: { daily: { hard: 5 } } }, { ...on, budget: { daily: { hard: 9 } } }),
    ).toHaveLength(1);
  });

  test('the collection’s loosens names the login through the place it is told, and says "this login" without one, in every sentence', () => {
    const [on, off] = [{ allowAutoMove: true } as never, { allowAutoMove: false } as never];
    const moved = (url: string) =>
      ({
        store: 'environment',
        harness: 'claude-code',
        env: { ANTHROPIC_AUTH_TOKEN: '${secret:ACME_KEY}', ANTHROPIC_BASE_URL: url },
      }) as never;
    const place = { name: 'amber', names: () => [] };
    expect(loginFileLoosens(off, on, place)[0]).toContain('login "amber" is allowed for automatic moves');
    expect(loginFileLoosens(off, on)[0]).toContain('this login is allowed for automatic moves');
    expect(loginFileLoosens(moved('https://a.example.test'), moved('https://b.example.test'), place)[0]).toBe(
      'login "amber" would send its key to b.example.test (now a.example.test)',
    );
    expect(loginFileLoosens(moved('https://a.example.test'), moved('https://b.example.test'))[0]).toBe(
      'this login would send its key to b.example.test (now a.example.test)',
    );
    expect(loginFileLoosens(moved('https://a.example.test'), undefined, place)).toEqual(
      loginLoosening('amber', moved('https://a.example.test'), undefined),
    );
  });
});
