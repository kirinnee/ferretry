import { describe, expect, test } from 'bun:test';
import { TOKEN_URL, accessSecretName, idSealName, refreshSealName } from '../../contract/index.ts';
import { CANARY, CLIENT, callbackAddress, jsonReply, makeWorld, tokenBody } from '../support/world.ts';

async function signedIn() {
  const world = await makeWorld();
  const started = await world.service.start('main');
  const nonce = new URL(started.url).searchParams.get('nonce') as string;
  world.http.routes.set(`POST ${TOKEN_URL}`, async () =>
    jsonReply(200, await tokenBody(world.keys, world.clock.nowMs(), { nonce })),
  );
  await world.service.paste(started.flowId, callbackAddress(started.url, { code: 'c', client_id: CLIENT }));
  world.http.seen.length = 0;
  return world;
}

const refreshReply = (_world: Awaited<ReturnType<typeof signedIn>>, over: Record<string, unknown> = {}) =>
  jsonReply(200, {
    access_token: CANARY.access2,
    refresh_token: CANARY.refresh2,
    token_type: 'Bearer',
    expires_in: 3600,
    ...over,
  });

describe('refresh', () => {
  test('sends the saved client id, refresh token and resource, no scope, and replaces the set together', async () => {
    const world = await signedIn();
    world.clock.ms += 56 * 60_000;
    world.http.routes.set(`POST ${TOKEN_URL}`, () => refreshReply(world));
    const outcome = await world.service.refresh('main');
    expect(outcome.ok).toBe(true);
    const sent = world.http.seen.find(seen => seen.url === TOKEN_URL);
    expect(sent?.form).toEqual({
      grant_type: 'refresh_token',
      client_id: CLIENT,
      refresh_token: CANARY.refresh,
      resource: 'https://api.openai.com/v1',
    });
    expect(world.sealed.values.get(refreshSealName('main'))).toBe(CANARY.refresh2);
    expect(world.vault.values.get(accessSecretName('main'))).toBe(CANARY.access2);
    // A refresh that omits `scope` keeps the grant (plan usage stays on).
    expect(world.accounts.file.logins.main?.planUsage).toBe(true);
    expect(Date.parse(world.accounts.file.logins.main?.expiresAt ?? '')).toBe(world.clock.ms + 3600_000);
  });

  test('is single-flight per login: concurrent callers share one request', async () => {
    const world = await signedIn();
    let calls = 0;
    let release: (() => void) | undefined;
    const gate = new Promise<void>(resolve => (release = resolve));
    world.http.routes.set(`POST ${TOKEN_URL}`, async () => {
      calls += 1;
      await gate;
      return refreshReply(world);
    });
    const all = [world.service.refresh('main'), world.service.refresh('main'), world.service.refresh('main')];
    await Promise.resolve();
    release?.();
    const results = await Promise.all(all);
    expect(calls).toBe(1);
    expect(results.every(result => result.ok)).toBe(true);
    // A later refresh is a new request.
    world.http.routes.set(`POST ${TOKEN_URL}`, () => {
      calls += 1;
      return refreshReply(world, { refresh_token: 'canary-third' });
    });
    await world.service.refresh('main');
    expect(calls).toBe(2);
  });

  test('rotation is never lost: when sealing fails the new refresh token is the one the next refresh sends', async () => {
    const world = await signedIn();
    world.http.routes.set(`POST ${TOKEN_URL}`, () => refreshReply(world));
    world.sealed.failNextPut = 1;
    const first = await world.service.refresh('main');
    expect(first.ok).toBe(false);
    expect(first.ok === false && first.retryable).toBe(true);
    // The sealed document still holds the OLD token, but the rotated one is held and used next.
    expect(world.sealed.values.get(refreshSealName('main'))).toBe(CANARY.refresh);
    world.http.seen.length = 0;
    world.http.routes.set(`POST ${TOKEN_URL}`, () =>
      refreshReply(world, { refresh_token: 'canary-fourth', access_token: 'canary-access-fourth' }),
    );
    const second = await world.service.refresh('main');
    expect(second.ok).toBe(true);
    expect(world.http.seen.find(seen => seen.url === TOKEN_URL)?.form.refresh_token).toBe(CANARY.refresh2);
    expect(world.sealed.values.get(refreshSealName('main'))).toBe('canary-fourth');
  });

  test('the new refresh token is sealed before the Vault secret changes', async () => {
    const world = await signedIn();
    const order: string[] = [];
    const sealedPut = world.sealed.put.bind(world.sealed);
    world.sealed.put = async (name, value) => {
      order.push(`sealed:${name}`);
      await sealedPut(name, value);
    };
    const vaultPut = world.vault.put.bind(world.vault);
    world.vault.put = async (name, value) => {
      order.push(`vault:${name}`);
      await vaultPut(name, value);
    };
    world.http.routes.set(`POST ${TOKEN_URL}`, () => refreshReply(world));
    await world.service.refresh('main');
    expect(order.indexOf(`sealed:${refreshSealName('main')}`)).toBeLessThan(
      order.indexOf(`vault:${accessSecretName('main')}`),
    );
  });

  test.each([
    'invalid_grant',
    'invalid_refresh_token',
    'token_expired',
    'refresh_token_expired',
    'refresh_token_invalidated',
    'refresh_token_reused',
  ])('a terminal answer (%s) clears every token and signs the login out, keeping the client id', async code => {
    const world = await signedIn();
    world.http.routes.set(`POST ${TOKEN_URL}`, () => jsonReply(400, { error: code }));
    const outcome = await world.service.refresh('main');
    expect(outcome.ok).toBe(false);
    expect(outcome.ok === false && outcome.signedOut).toBe(true);
    expect(world.sealed.values.size).toBe(0);
    expect(world.vault.values.size).toBe(0);
    expect(world.accounts.file.logins.main).toMatchObject({ status: 'signed-out', clientId: CLIENT });
    expect((await world.service.status('main')).state).toBe('signed-out');
  });

  test('a network failure or a 5xx keeps every token and backs off', async () => {
    const world = await signedIn();
    for (const reply of ['unreachable', jsonReply(503, { error: 'server_error' })] as const) {
      world.http.routes.set(`POST ${TOKEN_URL}`, () => reply);
      const outcome = await world.service.refresh('main');
      expect(outcome.ok === false && outcome.retryable).toBe(true);
      expect(world.sealed.values.get(refreshSealName('main'))).toBe(CANARY.refresh);
      expect(world.vault.values.get(accessSecretName('main'))).toBe(CANARY.access);
      expect(world.accounts.file.logins.main?.status).toBe('signed-in');
    }
  });

  test('invalid_client is a configuration problem, not a sign-out', async () => {
    const world = await signedIn();
    world.http.routes.set(`POST ${TOKEN_URL}`, () => jsonReply(401, { error: 'invalid_client' }));
    const outcome = await world.service.refresh('main');
    expect(outcome.ok === false && outcome.signedOut).toBe(false);
    expect(world.sealed.values.get(refreshSealName('main'))).toBe(CANARY.refresh);
  });

  test('a response missing a token or expiry replaces nothing', async () => {
    const world = await signedIn();
    world.http.routes.set(`POST ${TOKEN_URL}`, () => jsonReply(200, { access_token: 'canary-half', expires_in: 3600 }));
    const outcome = await world.service.refresh('main');
    expect(outcome.ok).toBe(false);
    expect(world.vault.values.get(accessSecretName('main'))).toBe(CANARY.access);
  });

  test('the timer renews only a login inside the margin, and waits out a back-off', async () => {
    const world = await signedIn();
    let calls = 0;
    world.http.routes.set(`POST ${TOKEN_URL}`, () => {
      calls += 1;
      return refreshReply(world);
    });
    await world.service.tick();
    expect(calls).toBe(0);
    world.clock.ms += 56 * 60_000;
    world.http.routes.set(`POST ${TOKEN_URL}`, () => {
      calls += 1;
      return jsonReply(503, {});
    });
    await world.service.tick();
    await world.service.tick();
    expect(calls).toBe(1);
    world.clock.ms += 31_000;
    await world.service.tick();
    expect(calls).toBe(2);
  });
});

describe('the renewal read for a running ferret', () => {
  test('hands back the fresh token, refreshing first when it is inside the margin', async () => {
    const world = await signedIn();
    const early = await world.service.renewed('main');
    expect(early).toMatchObject({ ok: true, token: CANARY.access });
    world.clock.ms += 56 * 60_000;
    world.http.routes.set(`POST ${TOKEN_URL}`, () => refreshReply(world));
    const late = await world.service.renewed('main');
    expect(late).toMatchObject({ ok: true, token: CANARY.access2 });
  });

  test('refuses a signed-out login with a sentence and no token', async () => {
    const world = await signedIn();
    world.http.routes.set(`POST ${TOKEN_URL}`, () => jsonReply(400, { error: 'invalid_grant' }));
    world.clock.ms += 56 * 60_000;
    const result = await world.service.renewed('main');
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).not.toContain(CANARY.access);
  });
});

describe('sign-out', () => {
  test('revokes the refresh token at the discovered endpoint, then clears everything but the client id', async () => {
    const world = await signedIn();
    world.http.routes.set('POST https://auth.openai.com/api/accounts/oauth/revoke', () => ({ status: 200, text: '' }));
    const result = await world.service.signOut('main');
    expect(result?.revoked).toBe(true);
    const sent = world.http.seen.find(seen => seen.url.endsWith('/revoke'));
    expect(sent?.form).toEqual({ token: CANARY.refresh, token_type_hint: 'refresh_token', client_id: CLIENT });
    expect(world.sealed.values.has(idSealName('main'))).toBe(false);
    expect(world.vault.values.size).toBe(0);
    expect(world.accounts.file.logins.main).toMatchObject({ status: 'signed-out', clientId: CLIENT });
  });

  test('retries a 5xx, and says plainly when revocation was not confirmed', async () => {
    const world = await signedIn();
    let calls = 0;
    world.http.routes.set('POST https://auth.openai.com/api/accounts/oauth/revoke', () => {
      calls += 1;
      return { status: 503, text: '' };
    });
    const result = await world.service.signOut('main');
    expect(calls).toBe(3);
    expect(result?.revoked).toBe(false);
    expect(result?.sentence).toContain('did not confirm');
    expect(world.sealed.values.size).toBe(0);
  });

  test('a revocation endpoint on another host is never used', async () => {
    const world = await signedIn();
    world.http.routes.set('GET https://auth.openai.com/.well-known/openid-configuration', () =>
      jsonReply(200, { revocation_endpoint: 'https://evil.example/revoke' }),
    );
    const result = await world.service.signOut('main');
    expect(result?.revoked).toBe(false);
    expect(world.http.seen.some(seen => seen.url.includes('evil.example'))).toBe(false);
  });
});

describe('what is never shown', () => {
  test('no token appears in any status, flow state, renewal refusal, log line or audit entry', async () => {
    const world = await signedIn();
    world.http.routes.set(`POST ${TOKEN_URL}`, () => refreshReply(world));
    world.clock.ms += 56 * 60_000;
    await world.service.refresh('main');
    const shown =
      JSON.stringify([
        await world.service.status('main'),
        await world.service.status('nobody'),
        world.service.flow('x'),
      ]) + world.output();
    for (const secret of Object.values(CANARY)) expect(shown).not.toContain(secret);
    expect(shown).not.toContain('the-code');
  });
});
