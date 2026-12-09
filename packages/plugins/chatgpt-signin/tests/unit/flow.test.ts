import { describe, expect, test } from 'bun:test';
import {
  AUTHORIZE_URL,
  CHATGPT_SIGNIN,
  DYNAMIC_CLIENT_ID,
  SCOPE,
  TOKEN_URL,
  accessSecretName,
  idSealName,
  refreshSealName,
} from '../../contract/index.ts';
import { CANARY, CLIENT, callbackAddress, jsonReply, makeWorld, tokenBody } from '../support/world.ts';

const query = (url: string) => new URL(url).searchParams;

async function signedIn() {
  const world = await makeWorld();
  const started = await world.service.start('main');
  const nonce = query(started.url).get('nonce') as string;
  world.http.routes.set(`POST ${TOKEN_URL}`, async () =>
    jsonReply(200, await tokenBody(world.keys, world.clock.nowMs(), { nonce })),
  );
  const done = await world.service.paste(
    started.flowId,
    callbackAddress(started.url, { code: 'the-code', client_id: CLIENT }),
  );
  return { world, started, done };
}

describe('the sign-in flow', () => {
  test('a first sign-in registers with dynamic_agent_client, the agent name and a persisted host id', async () => {
    const world = await makeWorld();
    const started = await world.service.start('main');
    const q = query(started.url);
    expect(started.url.startsWith(`${AUTHORIZE_URL}?`)).toBe(true);
    expect(q.get('client_id')).toBe(DYNAMIC_CLIENT_ID);
    expect(q.get('agent_name_hint')).toBe('Ferretry');
    expect(q.get('ext_agent_host_id')).toBe('urn:uuid:11111111-2222-4333-8444-555555555555');
    expect(q.get('scope')).toBe(SCOPE);
    expect(q.get('resource')).toBe('https://api.openai.com/v1');
    expect(q.get('code_challenge_method')).toBe('S256');
    expect(q.get('response_type')).toBe('code');
    expect(q.get('id_token_hint')).toBeNull();
    const redirect = new URL(q.get('redirect_uri') as string);
    expect(redirect.hostname).toBe('127.0.0.1');
    expect(redirect.pathname).toBe('/auth/callback');
    expect(redirect.port).not.toBe('1455');
    expect(started.host).toBe('auth.openai.com');
    // The host id was written before it was sent, and is reused.
    expect(world.accounts.file.hostId).toBe(q.get('ext_agent_host_id') ?? undefined);
    const again = await world.service.start('other');
    expect(query(again.url).get('ext_agent_host_id')).toBe(q.get('ext_agent_host_id'));
  });

  test('a finished sign-in stores tokens only in the sealed document and the Vault, and no secret in the facts', async () => {
    const { world, done } = await signedIn();
    expect(done?.state).toBe('done');
    expect(done?.planUsage).toBe(true);
    expect(world.sealed.values.get(refreshSealName('main'))).toBe(CANARY.refresh);
    expect(world.sealed.values.has(idSealName('main'))).toBe(true);
    expect(world.vault.values.get(accessSecretName('main'))).toBe(CANARY.access);
    expect(accessSecretName('main')).toBe('CHATGPT_MAIN_ACCESS');
    const facts = JSON.stringify(world.accounts.file);
    for (const secret of Object.values(CANARY)) expect(facts).not.toContain(secret);
    expect(world.accounts.file.logins.main).toMatchObject({
      clientId: CLIENT,
      subject: 'user-1',
      planUsage: true,
      status: 'signed-in',
      firstSignIn: true,
    });
    // The code exchange carried the verifier, the same redirect and the resource; no client secret.
    const exchange = world.http.seen.find(seen => seen.url === TOKEN_URL);
    expect(exchange?.form).toMatchObject({
      grant_type: 'authorization_code',
      client_id: CLIENT,
      code: 'the-code',
      resource: 'https://api.openai.com/v1',
    });
    expect(exchange?.form.code_verifier?.length).toBeGreaterThanOrEqual(43);
    expect(exchange?.form.client_secret).toBeUndefined();
  });

  test('a returning sign-in reuses the issued client id, drops agent_name_hint and sends the retained ID token as a hint', async () => {
    const { world } = await signedIn();
    const again = await world.service.start('main');
    const q = query(again.url);
    expect(q.get('client_id')).toBe(CLIENT);
    expect(q.get('agent_name_hint')).toBeNull();
    expect(q.get('id_token_hint')).toBe(world.sealed.values.get(idSealName('main')) ?? null);
    expect(q.get('login_hint')).toBe('person@example.com');
  });

  test('a wrong state or a foreign address consumes nothing; the right one still works', async () => {
    const world = await makeWorld();
    const started = await world.service.start('main');
    const nonce = query(started.url).get('nonce') as string;
    world.http.routes.set(`POST ${TOKEN_URL}`, async () =>
      jsonReply(200, await tokenBody(world.keys, world.clock.nowMs(), { nonce })),
    );
    const wrongState = await world.service.paste(
      started.flowId,
      `${query(started.url).get('redirect_uri')}?code=x&state=nope&client_id=${CLIENT}`,
    );
    expect(wrongState?.state).toBe('awaiting-address');
    expect(wrongState?.sentence).toContain('different sign-in attempt');
    const foreign = await world.service.paste(started.flowId, 'https://evil.example/auth/callback?code=x&state=y');
    expect(foreign?.state).toBe('awaiting-address');
    const notUrl = await world.service.paste(started.flowId, 'hello');
    expect(notUrl?.state).toBe('awaiting-address');
    expect(world.http.seen.filter(seen => seen.url === TOKEN_URL)).toHaveLength(0);
    const ok = await world.service.paste(
      started.flowId,
      callbackAddress(started.url, { code: 'c', client_id: CLIENT }),
    );
    expect(ok?.state).toBe('done');
  });

  test('a declined consent ends the attempt without exchanging a code', async () => {
    const world = await makeWorld();
    const started = await world.service.start('main');
    const declined = await world.service.paste(
      started.flowId,
      callbackAddress(started.url, { error: 'access_denied' }),
    );
    expect(declined?.state).toBe('failed');
    expect(declined?.sentence).toContain('declined');
    expect(world.http.seen.filter(seen => seen.url === TOKEN_URL)).toHaveLength(0);
    expect(world.accounts.file.logins.main).toBeUndefined();
  });

  test('a new registration whose callback has no issued client id, or the dynamic one, is incomplete', async () => {
    for (const fields of [{ code: 'c' }, { code: 'c', client_id: DYNAMIC_CLIENT_ID }] as Record<string, string>[]) {
      const world = await makeWorld();
      const started = await world.service.start('main');
      const result = await world.service.paste(started.flowId, callbackAddress(started.url, fields));
      expect(result?.state).toBe('failed');
      expect(result?.sentence).toContain('client id');
    }
  });

  test('a returning callback naming a different client id is refused and nothing is replaced', async () => {
    const { world } = await signedIn();
    const again = await world.service.start('main');
    const result = await world.service.paste(
      again.flowId,
      callbackAddress(again.url, { code: 'c', client_id: 'oaiapp_other' }),
    );
    expect(result?.state).toBe('failed');
    expect(world.accounts.file.logins.main?.clientId).toBe(CLIENT);
  });

  test('a returning sign-in as a different account is refused before anything is replaced', async () => {
    const { world } = await signedIn();
    const again = await world.service.start('main');
    const nonce = query(again.url).get('nonce') as string;
    world.http.routes.set(`POST ${TOKEN_URL}`, async () =>
      jsonReply(
        200,
        await tokenBody(world.keys, world.clock.nowMs(), {
          nonce,
          sub: 'someone-else',
          refresh: 'x-refresh-other',
          access: 'x-access-other',
        }),
      ),
    );
    const result = await world.service.paste(again.flowId, callbackAddress(again.url, { code: 'c' }));
    expect(result?.state).toBe('failed');
    expect(world.sealed.values.get(refreshSealName('main'))).toBe(CANARY.refresh);
    expect(world.vault.values.get(accessSecretName('main'))).toBe(CANARY.access);
  });

  test('a name another kind of login took while the person was at OpenAI is refused before anything is written', async () => {
    const world = await makeWorld({ claimable: async () => false });
    const started = await world.service.start('main');
    const nonce = query(started.url).get('nonce') as string;
    world.http.routes.set(`POST ${TOKEN_URL}`, async () =>
      jsonReply(200, await tokenBody(world.keys, world.clock.nowMs(), { nonce })),
    );
    const result = await world.service.paste(
      started.flowId,
      callbackAddress(started.url, { code: 'c', client_id: CLIENT }),
    );
    expect(result?.state).toBe('failed');
    expect(result?.sentence).toContain('another kind of login');
    expect(world.sealed.values.size).toBe(0);
    expect(world.vault.values.size).toBe(0);
    expect(world.accounts.file.logins.main).toBeUndefined();
    expect(world.audit.entries).toContainEqual(
      expect.objectContaining({ outcome: 'refused', detail: expect.objectContaining({ reason: 'name-taken' }) }),
    );
  });

  test('an ID token for another nonce or audience is refused and nothing is stored', async () => {
    for (const bad of [{ nonce: 'not-this-attempt' }, { clientId: 'oaiapp_someoneelse' }]) {
      const world = await makeWorld();
      const started = await world.service.start('main');
      const nonce = query(started.url).get('nonce') as string;
      world.http.routes.set(`POST ${TOKEN_URL}`, async () =>
        jsonReply(200, await tokenBody(world.keys, world.clock.nowMs(), { nonce, ...bad })),
      );
      const result = await world.service.paste(
        started.flowId,
        callbackAddress(started.url, { code: 'c', client_id: CLIENT }),
      );
      expect(result?.state).toBe('failed');
      expect(world.sealed.values.size).toBe(0);
      expect(world.vault.values.size).toBe(0);
      expect(world.accounts.file.logins.main).toBeUndefined();
    }
  });

  test('a sign-in without the plan scope is kept but spends nothing and puts no access token in the Vault', async () => {
    const world = await makeWorld();
    const started = await world.service.start('main');
    const nonce = query(started.url).get('nonce') as string;
    world.http.routes.set(`POST ${TOKEN_URL}`, async () =>
      jsonReply(
        200,
        await tokenBody(world.keys, world.clock.nowMs(), { nonce, scope: 'openid profile email offline_access' }),
      ),
    );
    const result = await world.service.paste(
      started.flowId,
      callbackAddress(started.url, { code: 'c', client_id: CLIENT }),
    );
    expect(result).toMatchObject({ state: 'done', planUsage: false });
    expect(world.vault.values.size).toBe(0);
    const usable = await world.service.usable('main');
    expect(usable.ok).toBe(false);
  });

  test('invalid_grant at the exchange says the code is no longer accepted', async () => {
    const world = await makeWorld();
    const started = await world.service.start('main');
    world.http.routes.set(`POST ${TOKEN_URL}`, () =>
      jsonReply(400, { error: 'invalid_grant', error_description: 'secret words' }),
    );
    const result = await world.service.paste(
      started.flowId,
      callbackAddress(started.url, { code: 'c', client_id: CLIENT }),
    );
    expect(result?.state).toBe('failed');
    expect(result?.sentence).not.toContain('secret words');
  });

  test('an attempt expires, can be cancelled, and a second start for the login replaces the first', async () => {
    const world = await makeWorld();
    const first = await world.service.start('main');
    const second = await world.service.start('main');
    expect(world.service.flow(first.flowId)).toBeUndefined();
    world.clock.ms += 11 * 60_000;
    expect(world.service.flow(second.flowId)?.state).toBe('expired');
    const third = await world.service.start('main');
    expect(world.service.cancel(third.flowId)).toBe(true);
    expect(world.service.flow(third.flowId)?.state).toBe('cancelled');
  });

  test('sign-in is audited by names only', async () => {
    const { world } = await signedIn();
    const text = JSON.stringify(world.audit.entries);
    expect(text).toContain('fleet.configured:chatgpt-sign-in');
    expect(text).toContain(CHATGPT_SIGNIN);
    for (const secret of ['the-code', ...Object.values(CANARY)]) expect(text).not.toContain(secret);
  });
});
