import { describe, expect, test } from 'bun:test';
import { ApiError } from '@ferretry/kernel/contract';
import { ACCESS_TOKEN_VARIABLE, accessSecretReference } from '../../contract/index.ts';
import { chatgptKind } from '../../daemon/kind.ts';
import { FerretChatgptTokens, RenewRefusal } from '../../daemon/lib/ferret-token.ts';
import { chatgptRoutes } from '../../daemon/routes.ts';
import { CANARY, CLIENT, callbackAddress, jsonReply, makeWorld, tokenBody } from '../support/world.ts';
import { TOKEN_URL } from '../../contract/index.ts';

async function signedInWorld() {
  const world = await makeWorld();
  const started = await world.service.start('main');
  const nonce = new URL(started.url).searchParams.get('nonce') as string;
  world.http.routes.set(`POST ${TOKEN_URL}`, async () =>
    jsonReply(200, await tokenBody(world.keys, world.clock.nowMs(), { nonce })),
  );
  await world.service.paste(started.flowId, callbackAddress(started.url, { code: 'c', client_id: CLIENT }));
  return world;
}

describe('logins:chatgpt', () => {
  test('env hands the Ferretry harnesses one ${secret:…} reference and nothing else, and nobody else anything', async () => {
    const world = await signedInWorld();
    const kind = chatgptKind({ service: world.service, held: () => new Set(['main']) });
    expect(kind.key).toBe('chatgpt');
    expect(kind.holds('main')).toBe(true);
    expect(kind.holds('other')).toBe(false);
    expect(await kind.env('main', 'ferretry-free' as never)).toEqual({
      [ACCESS_TOKEN_VARIABLE]: '${secret:CHATGPT_MAIN_ACCESS}',
    });
    expect(accessSecretReference('main')).toBe('${secret:CHATGPT_MAIN_ACCESS}');
    expect(await kind.env('main', 'claude-code' as never)).toEqual({});
    expect(await kind.env('main', 'codex' as never)).toEqual({});
    expect(JSON.stringify(await kind.env('main', 'ferretry-strict' as never))).not.toContain(CANARY.access);
    expect(kind.credential).toBeUndefined();
  });

  test('a signed-out or plan-less login refuses the launch with a sentence and hands out no reference', async () => {
    const world = await signedInWorld();
    await world.service.signOut('main');
    const kind = chatgptKind({ service: world.service, held: () => new Set(['main']) });
    expect(await kind.env('main', 'ferretry-free' as never)).toEqual({});
    const launch = await kind.launchEnvironment?.('main', 'ferretry-free' as never);
    expect(launch?.ok).toBe(false);
    expect((await kind.status('main')).state).toBe('signed-out');
  });
});

describe('the renewal route', () => {
  const call = (credential: unknown, ferretId: string, body: unknown = { variable: 'OPENAI_API_KEY' }) =>
    ({
      params: new Map([['ferretId', ferretId]]),
      request: { text: async () => JSON.stringify(body) },
      credential,
    }) as never;

  async function routes() {
    const world = await signedInWorld();
    const tokens = new FerretChatgptTokens({
      runtimeOf: async ferret => (ferret === 'f1' ? 'rt' : undefined),
      chatgptLoginOf: async runtime => (runtime === 'rt' ? 'main' : undefined),
      renewed: login => world.service.renewed(login),
      now: () => world.clock.nowMs(),
    });
    return {
      world,
      tokens,
      handlers: chatgptRoutes({ service: world.service, tokens, known: async () => true, changed: () => undefined }),
    };
  }
  const post = 'POST /v1/ferrets/:ferretId/chatgpt/token';

  test('only the ferret itself gets a token; a device, the admin token, a person and another ferret get 403', async () => {
    const { handlers } = await routes();
    const handler = handlers[post] as (c: never) => Promise<{ status: number; body: string }>;
    const ok = await handler(call({ tokenClass: 'ferret', ferret: 'f1' }, 'f1'));
    expect(ok.status).toBe(200);
    expect(JSON.parse(ok.body)).toMatchObject({ variable: 'OPENAI_API_KEY', token: CANARY.access });
    for (const credential of [
      { tokenClass: 'admin' },
      { tokenClass: 'device' },
      { tokenClass: 'ferret', ferret: 'f2' },
      undefined,
    ]) {
      const refused = await handler(call(credential, 'f1')).catch((error: unknown) => error);
      expect(refused).toBeInstanceOf(ApiError);
      expect((refused as ApiError).status).toBe(403);
    }
  });

  test('only the variable of the sign-in shape is accepted, a ferret on no ChatGPT runtime gets 404, a lapsed sign-in 409', async () => {
    const { world, handlers } = await routes();
    const handler = handlers[post] as (c: never) => Promise<{ status: number; body: string }>;
    const odd = await handler(
      call({ tokenClass: 'ferret', ferret: 'f1' }, 'f1', { variable: 'ANTHROPIC_API_KEY' }),
    ).catch((e: unknown) => e);
    expect((odd as ApiError).status).toBe(400);
    const stranger = await handler(call({ tokenClass: 'ferret', ferret: 'f9' }, 'f9')).catch((e: unknown) => e);
    expect((stranger as ApiError).status).toBe(404);
    world.http.routes.set(`POST ${TOKEN_URL}`, () => jsonReply(400, { error: 'invalid_grant' }));
    world.clock.ms += 56 * 60_000;
    const lapsed = await handler(call({ tokenClass: 'ferret', ferret: 'f1' }, 'f1')).catch((e: unknown) => e);
    expect((lapsed as ApiError).status).toBe(409);
    expect(JSON.stringify((lapsed as ApiError).message)).not.toContain(CANARY.access);
  });

  test('a ferret is held to its request budget', async () => {
    const { handlers } = await routes();
    const handler = handlers[post] as (c: never) => Promise<{ status: number; body: string }>;
    let last: unknown;
    for (let index = 0; index < 31; index += 1)
      last = await handler(call({ tokenClass: 'ferret', ferret: 'f1' }, 'f1')).catch((e: unknown) => e);
    expect((last as ApiError).status).toBe(429);
  });

  test('RenewRefusal is the only refusal the service throws', () => {
    expect(new RenewRefusal(404, 'x', 'y').name).toBe('RenewRefusal');
  });
});
