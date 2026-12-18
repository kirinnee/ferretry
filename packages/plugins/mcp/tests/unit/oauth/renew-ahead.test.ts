import { describe, expect, test } from 'bun:test';
import type { SecretName } from '@ferretry/core-vault/contract';
import { mcpOAuthSecretNames } from '../../../contract/index.ts';
import { PWA_REDIRECT, world } from './support.ts';

/**
 * A wrapper asks for a new token at 80% of its life and after a 401 (docs/mcp-oauth.md › One wrapper per server): the sign-in
 * is renewed NOW, whatever its expiry says, which `refreshForLaunch`'s one-minute margin would not do. Real service, fake
 * provider, fake tokens.
 */
const SERVER = 'http://127.0.0.1:4100/mcp';
const NAMES = mcpOAuthSecretNames('linear', SERVER);

async function signedIn(expiresIn = 3600) {
  const w = world({ expiresIn });
  const flow = await w.service.start('linear', { redirectUri: PWA_REDIRECT });
  await w.service.complete(flow.flowId, { callback: await w.provider.approve(flow.authorizeUrl) });
  return w;
}

describe('renewing a sign-in ahead of its expiry', () => {
  test('a token with an hour left is renewed now, and the store holds the new one', async () => {
    const w = await signedIn();
    const before = w.secrets.entries.get(NAMES.access);
    await w.service.refreshForLaunch([NAMES.access]);
    expect(w.provider.tokenRequests).toHaveLength(1);
    await w.service.renewAhead(NAMES.access);
    expect(w.provider.tokenRequests).toHaveLength(2);
    expect(w.provider.tokenRequests[1]?.get('grant_type')).toBe('refresh_token');
    expect(w.secrets.entries.get(NAMES.access)).not.toBe(before);
    expect(await w.service.accessExpiry(NAMES.access)).toBe(w.clock.at + 3_600_000);
  });

  test('two asks at once spend the refresh token once', async () => {
    const w = await signedIn();
    await Promise.all([w.service.renewAhead(NAMES.access), w.service.renewAhead(NAMES.access)]);
    expect(w.provider.tokenRequests).toHaveLength(2);
  });

  test('a wrapper’s early renewal that joins a launch’s refresh which found nothing due still renews, through the same map', async () => {
    const w = await signedIn();
    // The launch's refresh is in flight and decides the hour-old-token is not due (`skipped`); the wrapper's ask joins it,
    // then renews itself rather than being answered by that skip, and the two never run side by side.
    await Promise.all([w.service.refreshForLaunch([NAMES.access]), w.service.renewAhead(NAMES.access)]);
    expect(w.provider.tokenRequests).toHaveLength(2);
    expect(w.provider.tokenRequests[1]?.get('grant_type')).toBe('refresh_token');
  });

  test('a name no sign-in filed starts nothing', async () => {
    const w = await signedIn();
    await w.service.renewAhead('SOMETHING_ELSE' as SecretName);
    expect(w.provider.tokenRequests).toHaveLength(1);
  });

  test('a sign-in the provider rejected is marked, and never asked again', async () => {
    const w = await signedIn();
    w.provider.refreshError = 'invalid_grant';
    await w.service.renewAhead(NAMES.access);
    await w.service.renewAhead(NAMES.access);
    expect(w.provider.tokenRequests).toHaveLength(2);
    expect(await w.service.signInRequired(NAMES.access)).toBe('linear');
    // Rejected refreshes still carry their expiry for the bedtime prompt; listing opens no token.
    const requests = w.provider.tokenRequests.length;
    const listed = await w.service.connections();
    expect(listed.find(row => row.component === 'linear')).toMatchObject({
      state: 'needs-sign-in',
      renewable: false,
      expiresAt: new Date(w.clock.at + 3_600_000).toISOString(),
    });
    expect(w.provider.tokenRequests).toHaveLength(requests);
  });

  test('a refresh that fails for any other reason leaves the old token and does not throw', async () => {
    const w = await signedIn();
    const before = w.secrets.entries.get(NAMES.access);
    w.provider.refreshError = 'temporarily_unavailable';
    await w.service.renewAhead(NAMES.access);
    expect(w.secrets.entries.get(NAMES.access)).toBe(before);
  });

  test('a store that cannot be read is not an error for the wrapper', async () => {
    const w = await signedIn();
    w.state.failure = new Error('unreadable');
    await expect(w.service.renewAhead(NAMES.access)).resolves.toBeUndefined();
    await expect(w.service.accessExpiry(NAMES.access)).resolves.toBeUndefined();
  });
});

describe('telling a running wrapper about a new token', () => {
  async function signedInWatched(expiresIn = 3600) {
    const told: string[] = [];
    const w = world({ expiresIn }, undefined, component => told.push(component));
    const flow = await w.service.start('linear', { redirectUri: PWA_REDIRECT });
    await w.service.complete(flow.flowId, { callback: await w.provider.approve(flow.authorizeUrl) });
    return { w, told };
  }

  test('an early renewal and a launch’s refresh both name the sign-in once the new token is filed', async () => {
    const { w, told } = await signedInWatched();
    await w.service.renewAhead(NAMES.access);
    expect(told).toEqual(['linear']);
    w.clock.at += 3_600_000;
    await w.service.refreshForLaunch([NAMES.access]);
    expect(told).toEqual(['linear', 'linear']);
  });

  test('a refresh that filed nothing names nobody', async () => {
    const { w, told } = await signedInWatched();
    w.provider.refreshError = 'temporarily_unavailable';
    await w.service.renewAhead(NAMES.access);
    expect(told).toEqual([]);
  });
});

describe('when the access token stops working', () => {
  test('is the expiry the provider gave, in epoch milliseconds', async () => {
    const w = await signedIn(1800);
    expect(await w.service.accessExpiry(NAMES.access)).toBe(w.clock.at + 1_800_000);
  });

  test('is nothing for a provider that gave none, or a name no sign-in filed', async () => {
    const w = world();
    const flow = await w.service.start('linear', { redirectUri: PWA_REDIRECT });
    await w.service.complete(flow.flowId, { callback: await w.provider.approve(flow.authorizeUrl) });
    expect(await w.service.accessExpiry(NAMES.access)).toBeUndefined();
    expect(await w.service.accessExpiry('SOMETHING_ELSE' as SecretName)).toBeUndefined();
  });
});
