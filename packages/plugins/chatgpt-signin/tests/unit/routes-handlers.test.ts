import { describe, expect, test } from 'bun:test';
import { ApiError } from '@ferretry/kernel/contract';
import { TOKEN_URL } from '../../contract/index.ts';
import { auditByOf, chatgptRoutes } from '../../daemon/routes.ts';
import { CLIENT, callbackAddress, jsonReply, makeWorld, tokenBody } from '../support/world.ts';

type Handler = (call: never) => Promise<{ status: number; body: string }>;

const call = (params: Record<string, string>, body?: unknown, credential?: unknown) =>
  ({
    params: new Map(Object.entries(params)),
    request: { text: async () => JSON.stringify(body ?? {}) },
    credential,
  }) as never;

async function handlers(options: { readonly known?: (login: string) => boolean } = {}) {
  const world = await makeWorld();
  const changed: string[] = [];
  const routes = chatgptRoutes({
    service: world.service,
    tokens: { token: async () => ({ variable: 'OPENAI_API_KEY', token: 't', expiresAt: '2030-01-01T00:00:00.000Z' }) },
    known: async login => options.known?.(login) ?? true,
    changed: login => changed.push(login),
  });
  const at = (route: string): Handler => (routes as unknown as Record<string, Handler>)[route] as Handler;
  return { world, changed, at };
}

const refusal = async (run: Promise<unknown>): Promise<ApiError> => {
  const error = await run.catch((caught: unknown) => caught);
  expect(error).toBeInstanceOf(ApiError);
  return error as ApiError;
};

describe('who the audit log names (auditByOf)', () => {
  test('a device, the warden, a connector, a ferret, the admin token and nobody each get their own actor', () => {
    expect(auditByOf({ credential: { tokenClass: 'device', principal: { holder: 'phone' } } as never })).toEqual({
      kind: 'device',
      deviceId: 'phone',
    });
    expect(auditByOf({ credential: { tokenClass: 'warden' } as never })).toEqual({ kind: 'warden' });
    expect(auditByOf({ credential: { tokenClass: 'connector' } as never })).toEqual({ kind: 'connector' });
    expect(auditByOf({ credential: { tokenClass: 'ferret', ferret: 'f1' } as never })).toEqual({ kind: 'host' });
    expect(auditByOf({ credential: { tokenClass: 'admin' } as never })).toEqual({ kind: 'host' });
    expect(auditByOf({})).toEqual({ kind: 'anonymous' });
  });
});

describe('the sign-in routes', () => {
  test('start answers a flow, refuses a name another kind holds (409) and a flood (429)', async () => {
    const { at } = await handlers({ known: login => login !== 'key' });
    const start = at('POST /v1/chatgpt-signin/sign-in');
    expect(JSON.parse((await start(call({}, { login: 'main' }))).body)).toMatchObject({ flowId: expect.any(String) });
    const refused = await refusal(start(call({}, { login: 'key' })));
    expect([refused.status, refused.code]).toEqual([409, 'not_a_chatgpt_login']);
    let flooded: ApiError | undefined;
    for (let attempt = 0; attempt < 40 && flooded === undefined; attempt += 1) {
      const outcome = await start(call({}, { login: `login-${attempt}` })).catch((caught: unknown) => caught);
      if (outcome instanceof ApiError) flooded = outcome;
    }
    expect(flooded?.status).toBe(429);
  });

  test('a flow is read, pasted (done tells the kind to reload), cancelled, and an unknown one is 404 each way', async () => {
    const { world, changed, at } = await handlers();
    const started = JSON.parse((await at('POST /v1/chatgpt-signin/sign-in')(call({}, { login: 'main' }))).body) as {
      flowId: string;
      url: string;
    };
    const flow = { flowId: started.flowId };
    expect((await at('GET /v1/chatgpt-signin/sign-in/:flowId')(call(flow))).status).toBe(200);
    const nonce = new URL(started.url).searchParams.get('nonce') as string;
    world.http.routes.set(`POST ${TOKEN_URL}`, async () =>
      jsonReply(200, await tokenBody(world.keys, world.clock.nowMs(), { nonce })),
    );
    const done = await at('POST /v1/chatgpt-signin/sign-in/:flowId')(
      call(flow, { address: callbackAddress(started.url, { code: 'c', client_id: CLIENT }) }),
    );
    expect(JSON.parse(done.body)).toMatchObject({ state: 'done' });
    expect(changed).toEqual(['main']);
    await world.service.noteUsageError('main', 'subscription_sharing_usage_limit_exceeded');
    await world.service.noteUsageError('ghost', 'subscription_sharing_usage_limit_exceeded');
    expect((await world.service.status('main')).sentence).toContain('limit');
    const ghost = { flowId: 'nope' };
    for (const route of ['GET /v1/chatgpt-signin/sign-in/:flowId', 'DELETE /v1/chatgpt-signin/sign-in/:flowId'])
      expect((await refusal(at(route)(call(ghost)))).code).toBe('unknown_flow');
    expect(
      (await refusal(at('POST /v1/chatgpt-signin/sign-in/:flowId')(call(ghost, { address: 'http://127.0.0.1:1/x' }))))
        .code,
    ).toBe('unknown_flow');
    const second = JSON.parse((await at('POST /v1/chatgpt-signin/sign-in')(call({}, { login: 'main' }))).body) as {
      flowId: string;
    };
    expect(JSON.parse((await at('DELETE /v1/chatgpt-signin/sign-in/:flowId')(call(second))).body)).toEqual({
      cancelled: true,
    });
  });

  test('status, welcome-seen and sign-out answer for a login; a bad path or login name is 400; no sign-in is 404', async () => {
    const { at, changed } = await handlers();
    const status = await at('GET /v1/chatgpt-signin/logins/:login')(call({ login: 'main' }));
    expect(JSON.parse(status.body)).toMatchObject({ login: 'main', state: 'not-registered' });
    expect(
      JSON.parse((await at('POST /v1/chatgpt-signin/logins/:login/welcome-seen')(call({ login: 'main' }))).body),
    ).toEqual({
      seen: true,
    });
    const none = await refusal(at('POST /v1/chatgpt-signin/logins/:login/sign-out')(call({ login: 'main' })));
    expect(none.code).toBe('unknown_login');
    expect(changed).toEqual([]);
    expect((await refusal(at('GET /v1/chatgpt-signin/logins/:login')(call({ login: 'Bad Name!' })))).code).toBe(
      'invalid_login',
    );
    expect((await refusal(at('GET /v1/chatgpt-signin/logins/:login')(call({ login: '' })))).code).toBe('invalid_path');
  });
});
