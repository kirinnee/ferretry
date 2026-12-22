import { describe, expect, test } from 'bun:test';
import { ApiError, type CallContext } from '@ferretry/kernel/contract';
import { PROXY_AUDIT } from '../../../contract/index.ts';
import { proxiesRoutes } from '../../../daemon/routes.ts';
import type { SignInOutcome } from '../../../daemon/lib/sign-ins.ts';
import { fakeProxies } from '../../../contract/testing/index.ts';
import manifest from '../../../manifest.ts';

const POST = 'POST /v1/proxies/:name/sign-in';
const BINDING = {
  revision: 'approved',
  entry: { url: 'http://proxy.example:8080' },
  request: '00000000-0000-4000-8000-000000000001',
};
const BODY = { username: 'carol', password: 'p1', ...BINDING };
function route(outcome: SignInOutcome) {
  const filed: unknown[][] = [];
  const handlers = proxiesRoutes(fakeProxies([]), {
    file: async (...args) => {
      filed.push(args);
      return outcome;
    },
  });
  const call = (name: string, body: unknown): CallContext =>
    ({ params: new Map([['name', name]]), request: { text: async () => JSON.stringify(body) } }) as never;
  return { handler: handlers[POST], filed, call };
}

describe(POST, () => {
  test('hands values and approved identity to filing, answers one word, and declares Gate as its single audit path', async () => {
    // Arrange
    const w = route({ kind: 'filed' });
    // Act
    const answer = await w.handler(w.call('us1', BODY));
    // Assert
    expect(JSON.parse((answer as { body: string }).body)).toEqual({ filed: true });
    expect(w.filed).toEqual([['us1', 'carol', 'p1', BINDING]]);
    expect(manifest.actions.routes.find(one => one.key === POST)?.audit).toEqual({ record: PROXY_AUDIT.signInFiled });
    expect(manifest.needs).not.toHaveProperty('gate');
  });
  test('refusal carries its status; bad names and bodies without approval identity never reach filing', async () => {
    // Arrange
    const w = route({ kind: 'refused', status: 409, code: 'secret_exists', sentence: 'Already held.' });
    // Act + Assert
    const error = await w.handler(w.call('us1', BODY)).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ApiError);
    expect([(error as ApiError).status, (error as ApiError).code]).toEqual([409, 'secret_exists']);
    expect((await w.handler(w.call('Not A Name', BODY)).catch((caught: ApiError) => caught)).status).toBe(404);
    await expect(w.handler(w.call('us1', { username: 'carol', password: 'p1' }))).rejects.toBeDefined();
    expect(w.filed).toHaveLength(1);
  });
});
