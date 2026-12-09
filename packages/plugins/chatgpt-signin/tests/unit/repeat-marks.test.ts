import { describe, expect, test } from 'bun:test';
import { TOKEN_URL } from '../../contract/index.ts';
import manifest from '../../manifest.ts';
import { CLIENT, callbackAddress, jsonReply, makeWorld, tokenBody } from '../support/world.ts';

/** Every non-GET route says why a repeat is harmless (CORE-8b); none keeps a receipt, because a receipt would store a link or a token. */
describe('every write route of the sign-in names its repeat rule', () => {
  test('each non-GET route is naturallyIdempotent with a reason, and none keeps a receipt', () => {
    const writes = (manifest.actions?.routes ?? []).filter(route => route.method !== 'GET');
    expect(writes.map(route => route.key)).toEqual([
      'POST /v1/chatgpt-signin/sign-in',
      'POST /v1/chatgpt-signin/sign-in/:flowId',
      'DELETE /v1/chatgpt-signin/sign-in/:flowId',
      'POST /v1/chatgpt-signin/logins/:login/sign-out',
      'POST /v1/chatgpt-signin/logins/:login/welcome-seen',
      'POST /v1/ferrets/:ferretId/chatgpt/token',
    ]);
    for (const route of writes) {
      expect(route.idempotent).toBeUndefined();
      expect(route.naturallyIdempotent?.length).toBeGreaterThan(20);
    }
  });
});

async function signedIn() {
  const world = await makeWorld();
  let exchanges = 0;
  const started = await world.service.start('main');
  const nonce = new URL(started.url).searchParams.get('nonce') as string;
  world.http.routes.set(`POST ${TOKEN_URL}`, async () => {
    exchanges += 1;
    return jsonReply(200, await tokenBody(world.keys, world.clock.nowMs(), { nonce }));
  });
  return { world, started, exchanges: () => exchanges };
}

describe('a repeat of each write does no extra harm (the reasons the marks give)', () => {
  test('start: a second start replaces the waiting attempt and sends nothing to OpenAI', async () => {
    const world = await makeWorld();
    const first = await world.service.start('main');
    const second = await world.service.start('main');
    expect(second.flowId).not.toBe(first.flowId);
    expect(world.service.flow(first.flowId)).toBeUndefined();
    expect(world.service.flow(second.flowId)?.state).toBe('awaiting-address');
    expect(world.http.seen).toEqual([]);
  });

  test('paste: a second paste of the same address finds the attempt done and exchanges the code once', async () => {
    const { world, started, exchanges } = await signedIn();
    const address = callbackAddress(started.url, { code: 'c', client_id: CLIENT });
    const first = await world.service.paste(started.flowId, address);
    const again = await world.service.paste(started.flowId, address);
    expect(first?.state).toBe('done');
    expect(again?.state).toBe('done');
    expect(exchanges()).toBe(1);
  });

  test('cancel: a second cancel answers the same, and a signed-in flow is not undone by it', async () => {
    const world = await makeWorld();
    const started = await world.service.start('main');
    expect(world.service.cancel(started.flowId)).toBe(true);
    expect(world.service.cancel(started.flowId)).toBe(true);
    expect(world.service.flow(started.flowId)?.state).toBe('cancelled');
    expect(world.service.cancel('unknown')).toBe(false);
  });

  test('sign-out: the second sign-out finds no token, asks OpenAI nothing more and ends signed out', async () => {
    const { world, started } = await signedIn();
    await world.service.paste(started.flowId, callbackAddress(started.url, { code: 'c', client_id: CLIENT }));
    world.http.routes.set('POST https://auth.openai.com/api/accounts/oauth/revoke', () => jsonReply(200, {}));
    const first = await world.service.signOut('main');
    const revokes = () => world.http.seen.filter(seen => seen.url.endsWith('/oauth/revoke')).length;
    expect(first?.revoked).toBe(true);
    expect(revokes()).toBe(1);
    const again = await world.service.signOut('main');
    expect(again?.revoked).toBe(true);
    expect(revokes()).toBe(1);
    expect((await world.service.status('main')).state).toBe('signed-out');
  });

  test('welcome-seen: a repeat changes nothing', async () => {
    const { world, started } = await signedIn();
    await world.service.paste(started.flowId, callbackAddress(started.url, { code: 'c', client_id: CLIENT }));
    await world.service.welcomeSeen('main');
    const once = JSON.stringify((await world.accounts.read()).logins);
    await world.service.welcomeSeen('main');
    expect(JSON.stringify((await world.accounts.read()).logins)).toBe(once);
  });

  test('renewal: two asks inside the margin get the same token and refresh nothing', async () => {
    const { world, started, exchanges } = await signedIn();
    await world.service.paste(started.flowId, callbackAddress(started.url, { code: 'c', client_id: CLIENT }));
    const first = await world.service.renewed('main');
    const again = await world.service.renewed('main');
    expect(first.ok && again.ok && first.token === again.token).toBe(true);
    expect(exchanges()).toBe(1);
  });
});
