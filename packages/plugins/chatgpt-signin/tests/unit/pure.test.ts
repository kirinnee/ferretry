import { describe, expect, test } from 'bun:test';
import { ProviderPlanSchema } from '@ferretry/plugin-ferretry-harness/contract';
import {
  ISSUER,
  PLAN_SCOPE,
  SCOPE,
  usageErrorAnswer,
  usageErrorSentence,
  chatgptProviderPlan,
  CHATGPT_REQUEST_RULES,
  chatgptRenewKey,
  USAGE_URL,
} from '../../contract/index.ts';
import { redirectPort, redirectUri } from '../../daemon/lib/authorize-url.ts';
import { readCallback } from '../../daemon/lib/callback.ts';
import { verifyIdToken } from '../../daemon/lib/id-token.ts';
import { errorCode, parseTokenResponse } from '../../daemon/lib/tokens.ts';
import { makeKeys } from '../support/world.ts';

describe('constants', () => {
  test('the scope string and plan scope are exactly OpenAI documents', () => {
    expect(SCOPE).toBe('openid profile email offline_access resource.invoke chatgpt.tokens.use.direct');
    expect(PLAN_SCOPE).toBe('chatgpt.tokens.use.direct');
  });
  test('the redirect is 127.0.0.1 with the fixed path, a high port, never localhost', () => {
    const port = redirectPort(12345);
    expect(port).toBeGreaterThanOrEqual(49152);
    expect(port).toBeLessThanOrEqual(65535);
    expect(redirectUri(port)).toBe(`http://127.0.0.1:${port}/auth/callback`);
  });
});

describe('readCallback', () => {
  const pending = { state: 'S', redirectUri: 'http://127.0.0.1:50000/auth/callback' };
  test('accepts the exact callback address', () => {
    expect(readCallback('http://127.0.0.1:50000/auth/callback?code=C&state=S&client_id=oaiapp_x', pending)).toEqual({
      ok: true,
      code: 'C',
      clientId: 'oaiapp_x',
    });
  });
  test.each([
    ['http://localhost:50000/auth/callback?code=C&state=S&client_id=o'],
    ['http://127.0.0.1:50001/auth/callback?code=C&state=S&client_id=o'],
    ['http://127.0.0.1:50000/callback?code=C&state=S&client_id=o'],
    ['https://127.0.0.1:50000/auth/callback?code=C&state=S&client_id=o'],
    ['http://user@127.0.0.1:50000/auth/callback?code=C&state=S&client_id=o'],
  ])('refuses a different address: %s', address => {
    expect(readCallback(address, pending).ok).toBe(false);
  });
  test('never quotes the pasted address (it carries a code)', () => {
    const outcome = readCallback('http://127.0.0.1:50000/auth/callback?code=SECRETCODE&state=WRONG', pending);
    expect(JSON.stringify(outcome)).not.toContain('SECRETCODE');
  });
});

describe('verifyIdToken', () => {
  const claims = (over: Record<string, unknown> = {}) => ({
    iss: ISSUER,
    aud: 'oaiapp_a',
    exp: Math.floor(Date.now() / 1000) + 600,
    nonce: 'N',
    sub: 's',
    ...over,
  });
  const check = (keys: Awaited<ReturnType<typeof makeKeys>>[]) => ({
    keys: keys.map(key => key.jwk),
    clientId: 'oaiapp_a',
    nonce: 'N',
    nowMs: Date.now(),
  });
  test('accepts a valid RS256 token and returns the validated subject', async () => {
    const keys = await makeKeys();
    const result = await verifyIdToken(await keys.sign(claims({ email: 'a@b.c' })), check([keys]));
    expect(result).toMatchObject({ ok: true, claims: { sub: 's', email: 'a@b.c' } });
  });
  test('refuses a token signed by another key, with another issuer, audience, nonce, an expired one, or alg none', async () => {
    const keys = await makeKeys();
    const other = await makeKeys();
    expect((await verifyIdToken(await other.sign(claims()), check([keys]))).ok).toBe(false);
    expect((await verifyIdToken(await keys.sign(claims({ iss: 'https://evil.example' })), check([keys]))).ok).toBe(
      false,
    );
    expect((await verifyIdToken(await keys.sign(claims({ aud: 'oaiapp_b' })), check([keys]))).ok).toBe(false);
    expect((await verifyIdToken(await keys.sign(claims({ nonce: 'M' })), check([keys]))).ok).toBe(false);
    expect((await verifyIdToken(await keys.sign(claims({ exp: 1 })), check([keys]))).ok).toBe(false);
    expect((await verifyIdToken(await keys.sign(claims(), { alg: 'none' }), check([keys]))).ok).toBe(false);
    expect((await verifyIdToken('a.b', check([keys]))).ok).toBe(false);
  });
  test('accepts an audience list that contains the client id', async () => {
    const keys = await makeKeys();
    expect((await verifyIdToken(await keys.sign(claims({ aud: ['x', 'oaiapp_a'] })), check([keys]))).ok).toBe(true);
  });
});

describe('token response', () => {
  test('needs the access token, refresh token and expiry together', () => {
    expect(
      parseTokenResponse(
        JSON.stringify({
          access_token: 'a',
          refresh_token: 'r',
          expires_in: 3600,
          scope: 'x chatgpt.tokens.use.direct',
        }),
      ),
    ).toMatchObject({ ok: true, tokens: { planUsage: true } });
    expect(parseTokenResponse(JSON.stringify({ access_token: 'a', expires_in: 3600 })).ok).toBe(false);
    expect(parseTokenResponse(JSON.stringify({ access_token: 'a', refresh_token: 'r' })).ok).toBe(false);
    expect(parseTokenResponse('not json').ok).toBe(false);
    expect(
      parseTokenResponse(JSON.stringify({ access_token: 'a', refresh_token: 'r', expires_in: 3600 }), [
        'chatgpt.tokens.use.direct',
      ]),
    ).toMatchObject({ ok: true, tokens: { planUsage: true } });
  });
  test('error codes are read from the three shapes and never text', () => {
    expect(errorCode('{"error":"invalid_grant"}')).toBe('invalid_grant');
    expect(errorCode('{"error":{"code":"refresh_token_reused"}}')).toBe('refresh_token_reused');
    expect(errorCode('{"code":"token_expired"}')).toBe('token_expired');
    expect(errorCode('{"error":"has spaces and secret words"}')).toBeUndefined();
    expect(errorCode('<html>')).toBeUndefined();
  });
});

describe('usage errors', () => {
  test('every documented code has one plain sentence and the limit points at the usage page', () => {
    for (const code of [
      'subscription_sharing_user_not_eligible',
      'subscription_sharing_usage_limit_exceeded',
      'subscription_sharing_usage_unavailable',
      'subscription_sharing_unsupported_capability',
      'subscription_sharing_route_not_supported',
      'subscription_sharing_invalid_user',
      'chatpass_v2_scope_not_authorized',
      'chatpass_v2_invalid_authorization_context',
      'subscription_sharing_user_unavailable',
    ])
      expect(usageErrorAnswer(code)?.sentence.length).toBeGreaterThan(20);
    expect(usageErrorSentence('subscription_sharing_usage_limit_exceeded')).toContain(USAGE_URL);
    expect(usageErrorAnswer('subscription_sharing_usage_limit_exceeded')?.action).toBe('pause');
    expect(usageErrorAnswer('subscription_sharing_usage_unavailable')?.action).toBe('retry-later');
    expect(usageErrorSentence('something_else')).not.toContain('something_else');
  });
});

describe('the provider plan and the renew client', () => {
  test('the plan names a variable and a base, never a value, and carries the route rules', () => {
    const plan = chatgptProviderPlan();
    expect(plan).toMatchObject({
      wire: 'openai-responses',
      baseUrl: 'https://api.openai.com/v1',
      keyVar: 'OPENAI_API_KEY',
    });
    // The shape is FH-0's: its strict schema must accept the plan (the `requires` rules travel beside it).
    const { requires, ...wirePlan } = plan;
    expect(ProviderPlanSchema.parse(wirePlan)).toEqual(wirePlan);
    expect(requires).toBe(CHATGPT_REQUEST_RULES);
    expect(plan.requires.store).toBe(false);
    expect(plan.requires.stream).toBe(true);
    expect(CHATGPT_REQUEST_RULES.omit).toContain('previous_response_id');
    expect(CHATGPT_REQUEST_RULES.omit).toContain('temperature');
  });
  test('the renew client posts to the ferret’s own path and maps refusals to sentences', async () => {
    const posted: string[] = [];
    const ok = chatgptRenewKey('f/1', {
      post: async path => {
        posted.push(path);
        return { status: 200, json: { variable: 'OPENAI_API_KEY', token: 't', expiresAt: 'x' } };
      },
    });
    expect(await ok()).toEqual({ ok: true, token: 't', expiresAt: 'x' });
    expect(posted).toEqual(['/v1/ferrets/f%2F1/chatgpt/token']);
    const needs = await chatgptRenewKey('f', { post: async () => ({ status: 409, json: {} }) })();
    expect(needs).toMatchObject({ ok: false, signInNeeded: true });
    const down = await chatgptRenewKey('f', {
      post: async () => {
        throw new Error('x');
      },
    })();
    expect(down).toMatchObject({ ok: false, signInNeeded: false });
  });
});
