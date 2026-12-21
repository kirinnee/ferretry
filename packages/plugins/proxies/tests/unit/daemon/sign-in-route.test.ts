import { describe, expect, test } from 'bun:test';
import type { AuditDraft } from '@ferretry/core-gate/contract';
import { ApiError, type CallContext } from '@ferretry/kernel/contract';
import { PROXY_AUDIT } from '../../../contract/index.ts';
import { proxiesRoutes } from '../../../daemon/routes.ts';
import type { SignInOutcome } from '../../../daemon/lib/sign-ins.ts';
import { fakeProxies } from '../../../contract/testing/index.ts';

const POST = 'POST /v1/proxies/:name/sign-in';

function route(outcome: SignInOutcome) {
  const audited: AuditDraft[] = [];
  const filed: string[][] = [];
  const handlers = proxiesRoutes(
    fakeProxies([]),
    {
      file: async (name, username, password) => {
        filed.push([name, username, password]);
        return outcome;
      },
    },
    async draft => void audited.push(draft),
  );
  const call = (name: string, body: unknown, credential?: object): CallContext =>
    ({
      params: new Map([['name', name]]),
      request: { text: async () => JSON.stringify(body) },
      ...(credential === undefined ? {} : { credential }),
    }) as never;
  return { handler: handlers[POST], audited, filed, call };
}

const BODY = { username: 'carol', password: 'p1' };

describe('POST /v1/proxies/:name/sign-in', () => {
  test('hands the values to the filing, answers one word, and audits the proxy name as the admitted device', async () => {
    const { handler, audited, filed, call } = route({ kind: 'filed' });
    const answer = await handler(call('us1', BODY, { tokenClass: 'device', principal: { holder: 'fy_device_x' } }));
    expect(JSON.parse((answer as { body: string }).body)).toEqual({ filed: true });
    expect(filed).toEqual([['us1', 'carol', 'p1']]);
    expect(audited).toEqual([
      {
        event: PROXY_AUDIT.signInFiled,
        actor: { kind: 'device', deviceId: 'fy_device_x' },
        subject: 'us1',
        outcome: 'succeeded',
      },
    ]);
    expect(JSON.stringify(audited)).not.toContain('p1');
  });

  test('the host and a call with no credential are told apart in the audit', async () => {
    const host = route({ kind: 'filed' });
    await host.handler(host.call('us1', BODY, { tokenClass: 'admin' }));
    expect(host.audited[0]?.actor).toEqual({ kind: 'host' });
    const none = route({ kind: 'filed' });
    await none.handler(none.call('us1', BODY));
    expect(none.audited[0]?.actor).toEqual({ kind: 'anonymous' });
  });

  test('a refusal is its status, code and sentence, and is not audited; a bad name never reaches the filing', async () => {
    const refused = route({
      kind: 'refused',
      status: 409,
      code: 'secret_exists',
      sentence: 'A secret named X is held.',
    });
    const error = await refused.handler(refused.call('us1', BODY)).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ApiError);
    expect([(error as ApiError).status, (error as ApiError).code]).toEqual([409, 'secret_exists']);
    expect(refused.audited).toEqual([]);
    const bad = await refused.handler(refused.call('Not A Name', BODY)).catch((caught: unknown) => caught);
    expect((bad as ApiError).status).toBe(404);
    expect(refused.filed).toHaveLength(1);
  });
});
