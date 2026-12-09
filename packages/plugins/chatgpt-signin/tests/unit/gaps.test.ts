import { describe, expect, test } from 'bun:test';
import { ApiError, type ApiRequest } from '@ferretry/kernel/contract';
import { z } from 'zod';
import { ISSUER, TOKEN_URL, accessSecretName, idSealName, refreshSealName } from '../../contract/index.ts';
import { parseBody } from '../../daemon/lib/body.ts';
import { readCallback } from '../../daemon/lib/callback.ts';
import { verifyIdToken } from '../../daemon/lib/id-token.ts';
import { parseTokenResponse } from '../../daemon/lib/tokens.ts';
import { base64Url } from '../../daemon/lib/pkce.ts';
import { CANARY, CLIENT, callbackAddress, jsonReply, makeKeys, makeWorld, tokenBody } from '../support/world.ts';

const query = (url: string) => new URL(url).searchParams;
const REVOKE = 'https://auth.openai.com/api/accounts/oauth/revoke';

async function started(world: Awaited<ReturnType<typeof makeWorld>>, login = 'main') {
  const flow = await world.service.start(login);
  return {
    flow,
    nonce: query(flow.url).get('nonce') as string,
    address: callbackAddress(flow.url, { code: 'c', client_id: CLIENT }),
  };
}

async function signedIn(extra: Parameters<typeof makeWorld>[0] = {}) {
  const world = await makeWorld(extra);
  const { flow, nonce, address } = await started(world);
  world.http.routes.set(`POST ${TOKEN_URL}`, async () =>
    jsonReply(200, await tokenBody(world.keys, world.clock.nowMs(), { nonce })),
  );
  await world.service.paste(flow.flowId, address);
  world.http.seen.length = 0;
  return world;
}

describe('the code exchange: every refusal says one sentence and saves nothing', () => {
  test('an unreachable token endpoint', async () => {
    const world = await makeWorld();
    const { flow, address } = await started(world);
    world.http.routes.set(`POST ${TOKEN_URL}`, () => 'unreachable');
    const result = await world.service.paste(flow.flowId, address);
    expect(result?.state).toBe('failed');
    expect(result?.sentence).toContain('Nothing was saved');
    expect(world.sealed.values.size).toBe(0);
  });

  test('a code-less refusal from OpenAI names only the status', async () => {
    const world = await makeWorld();
    const { flow, address } = await started(world);
    world.http.routes.set(`POST ${TOKEN_URL}`, () => jsonReply(500, {}));
    const result = await world.service.paste(flow.flowId, address);
    expect(result?.sentence).toContain('HTTP 500');
  });

  test('an answer without an identity token, and one whose signing keys cannot be fetched', async () => {
    const world = await makeWorld();
    const first = await started(world);
    world.http.routes.set(`POST ${TOKEN_URL}`, async () => {
      const body = (await tokenBody(world.keys, world.clock.nowMs(), { nonce: first.nonce })) as Record<
        string,
        unknown
      >;
      delete body.id_token;
      return jsonReply(200, body);
    });
    expect((await world.service.paste(first.flow.flowId, first.address))?.sentence).toContain('identity token');
    const second = await started(world);
    world.http.routes.set(`POST ${TOKEN_URL}`, async () =>
      jsonReply(200, await tokenBody(world.keys, world.clock.nowMs(), { nonce: second.nonce })),
    );
    for (const reply of ['bad-json', 'not-ok', 'no-keys'] as const) {
      world.http.routes.set('GET https://auth.openai.com/.well-known/jwks.json', () =>
        reply === 'not-ok'
          ? jsonReply(503, {})
          : reply === 'no-keys'
            ? jsonReply(200, { keys: 'x' })
            : { status: 200, text: '{' },
      );
      const again = await started(world);
      world.http.routes.set(`POST ${TOKEN_URL}`, async () =>
        jsonReply(200, await tokenBody(world.keys, world.clock.nowMs(), { nonce: again.nonce })),
      );
      const result = await world.service.paste(again.flow.flowId, again.address);
      expect(result?.sentence).toContain('signing keys could not be fetched');
    }
    expect(world.sealed.values.size).toBe(0);
  });

  test('an audit sink that throws never blocks the sign-in', async () => {
    const world = await signedIn({
      audit: {
        record: async () => {
          throw new Error('disk full');
        },
      },
    });
    expect(world.accounts.file.logins.main?.status).toBe('signed-in');
  });

  test('welcome-seen clears the first-sign-in mark once, and is a no-op for an unknown or already-seen login', async () => {
    const world = await signedIn();
    expect(world.accounts.file.logins.main?.firstSignIn).toBe(true);
    await world.service.welcomeSeen('main');
    expect(world.accounts.file.logins.main?.firstSignIn).toBeUndefined();
    await world.service.welcomeSeen('main');
    await world.service.welcomeSeen('nobody');
    expect(world.accounts.file.logins.nobody).toBeUndefined();
  });
});

describe('refresh edge cases', () => {
  test('a login that is not signed in cannot be refreshed or renewed', async () => {
    const world = await makeWorld();
    const out = await world.service.refresh('ghost');
    expect(out).toMatchObject({ ok: false, signedOut: true });
    expect((await world.service.renewed('ghost')).ok).toBe(false);
  });

  test('a signed-in login whose sealed refresh token is gone is signed out with a sentence', async () => {
    const world = await signedIn();
    world.sealed.values.delete(refreshSealName('main'));
    const out = await world.service.refresh('main');
    expect(out).toMatchObject({ ok: false, signedOut: true });
    expect(world.accounts.file.logins.main?.status).not.toBe('signed-in');
  });

  test('a refresh that loses plan usage removes the access secret', async () => {
    const world = await signedIn();
    world.clock.ms += 56 * 60_000;
    world.http.routes.set(`POST ${TOKEN_URL}`, () =>
      jsonReply(200, {
        access_token: CANARY.access2,
        refresh_token: CANARY.refresh2,
        expires_in: 3600,
        scope: 'openid profile email offline_access',
      }),
    );
    const out = await world.service.refresh('main');
    expect(out.ok).toBe(true);
    expect(world.vault.values.has(accessSecretName('main'))).toBe(false);
  });

  test('a renewal whose access secret is missing or blank says to try again', async () => {
    const world = await signedIn();
    world.vault.values.set(accessSecretName('main'), '   ');
    const out = await world.service.renewed('main');
    expect(out.ok).toBe(false);
    world.vault.values.delete(accessSecretName('main'));
    expect((await world.service.renewed('main')).ok).toBe(false);
  });
});

describe('sign-out edge cases', () => {
  test('a network failure on the revocation call is retried, then said plainly', async () => {
    const world = await signedIn();
    world.http.routes.set(`POST ${REVOKE}`, () => 'unreachable');
    const out = await world.service.signOut('main');
    expect(out?.revoked).toBe(false);
    expect(world.sealed.values.has(refreshSealName('main'))).toBe(false);
    expect(world.sealed.values.has(idSealName('main'))).toBe(false);
  });

  test('a discovery document that cannot be used means no revocation call is made', async () => {
    for (const reply of [
      () => jsonReply(200, {}),
      () => jsonReply(200, 'text'),
      () => jsonReply(500, {}),
      () => ({ status: 200, text: '{' }),
    ]) {
      const world = await signedIn();
      world.http.routes.set('GET https://auth.openai.com/.well-known/openid-configuration', reply);
      const out = await world.service.signOut('main');
      expect(out?.revoked).toBe(false);
      expect(world.http.seen.some(seen => seen.url === REVOKE)).toBe(false);
    }
  });
});

describe('parseBody', () => {
  const request = (text: () => Promise<string>) => ({ text }) as unknown as ApiRequest;
  const schema = z.strictObject({ a: z.string().optional() });
  test('a body over the limit is 413 and any other read failure is rethrown', async () => {
    const tooBig = Object.assign(new Error('too big'), { name: 'BodyTooLargeError' });
    await expect(
      parseBody(
        request(async () => {
          throw tooBig;
        }),
        schema,
      ),
    ).rejects.toMatchObject({ status: 413 });
    await expect(
      parseBody(
        request(async () => {
          throw new Error('boom');
        }),
        schema,
      ),
    ).rejects.toThrow('boom');
    await expect(
      parseBody(
        request(async () => {
          throw 'plain';
        }),
        schema,
      ),
    ).rejects.toBe('plain');
  });
  test('an empty body is an empty object, bad JSON is 400, a wrong shape is 400', async () => {
    expect(
      await parseBody(
        request(async () => '  '),
        schema,
      ),
    ).toEqual({});
    await expect(
      parseBody(
        request(async () => '{'),
        schema,
      ),
    ).rejects.toBeInstanceOf(ApiError);
    await expect(
      parseBody(
        request(async () => '{"b":1}'),
        schema,
      ),
    ).rejects.toMatchObject({ status: 400 });
  });
});

describe('verifyIdToken: every malformed token is refused with a sentence', () => {
  const enc = new TextEncoder();
  const part = (value: unknown) => base64Url(enc.encode(typeof value === 'string' ? value : JSON.stringify(value)));
  const claims = (over: Record<string, unknown> = {}) => ({
    iss: ISSUER,
    aud: 'oaiapp_a',
    exp: Math.floor(Date.now() / 1000) + 600,
    nonce: 'N',
    sub: 's',
    ...over,
  });
  const run = async (token: string, keys: readonly JsonWebKey[], over: Record<string, unknown> = {}) =>
    await verifyIdToken(token, { keys: keys as never, clientId: 'oaiapp_a', nonce: 'N', nowMs: Date.now(), ...over });

  test('parts that are not JSON objects', async () => {
    const keys = await makeKeys();
    expect((await run(`${part('[]')}.${part({})}.x`, [keys.jwk])).ok).toBe(false);
    expect((await run(`${part({ alg: 'RS256' })}.${part('null')}.x`, [keys.jwk])).ok).toBe(false);
    expect((await run(`@@@.${part({})}.x`, [keys.jwk])).ok).toBe(false);
  });
  test('a key that cannot be imported is not the signer; wrong audience, expiry, nonce and subject are refused', async () => {
    const keys = await makeKeys();
    const good = await keys.sign(claims());
    expect((await run(good, [{ kty: 'RSA', kid: 'k1', n: '!', e: 'AQAB' } as JsonWebKey])).ok).toBe(false);
    expect((await run(await keys.sign(claims({ iss: 'https://evil.example' })), [keys.jwk])).ok).toBe(false);
    expect((await run(await keys.sign(claims({ aud: ['x'] })), [keys.jwk])).ok).toBe(false);
    expect((await run(await keys.sign(claims({ exp: 1 })), [keys.jwk])).ok).toBe(false);
    expect((await run(await keys.sign(claims({ exp: 'x' })), [keys.jwk])).ok).toBe(false);
    expect((await run(await keys.sign(claims({ nonce: 'other' })), [keys.jwk])).ok).toBe(false);
    expect((await run(await keys.sign(claims({ sub: '' })), [keys.jwk])).ok).toBe(false);
    expect((await run(await keys.sign(claims({ sub: 5 })), [keys.jwk])).ok).toBe(false);
    expect((await run(good, [{ kty: 'RSA', kid: 'k1' } as JsonWebKey])).ok).toBe(false);
    expect((await run(good, [keys.jwk])).ok).toBe(true);
  });
});

describe('the last small branches', () => {
  test('an error other than access_denied on the callback is a final refusal with its own sentence', () => {
    const outcome = readCallback('http://127.0.0.1:50000/auth/callback?state=S&error=server_error', {
      state: 'S',
      redirectUri: 'http://127.0.0.1:50000/auth/callback',
    });
    expect(outcome.ok).toBe(false);
    expect(outcome).toMatchObject({ final: true });
    expect((outcome as { sentence: string }).sentence).toContain('did not complete');
  });
  test('a token answer that is JSON but not an object is unreadable', () => {
    expect(parseTokenResponse('"text"').ok).toBe(false);
    expect(parseTokenResponse('null').ok).toBe(false);
  });
});
