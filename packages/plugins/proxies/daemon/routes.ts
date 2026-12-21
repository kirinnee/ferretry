import type { AuditActor, AuditDraft } from '@ferretry/core-gate/contract';
import { ApiError, type CallContext, jsonResponse, parseBody } from '@ferretry/kernel/contract';
import {
  PROXY_AUDIT,
  PROXY_NAME,
  type ProxiesApi,
  type ProxiesStatus,
  ProxySignInBodySchema,
} from '../contract/index.ts';
import type { ProxySignIns } from './lib/sign-ins.ts';

/** Who did it, as admission proved it: never read from a header, a query or a body. */
function actorOf(call: CallContext): AuditActor {
  const credential = (call as { credential?: { tokenClass: string; principal?: { holder: string } } }).credential;
  if (credential?.tokenClass === 'device' && credential.principal !== undefined)
    return { kind: 'device', deviceId: credential.principal.holder };
  return credential === undefined ? { kind: 'anonymous' } : { kind: 'host' };
}

/**
 * `GET /v1/proxies`: the pool and the switch as the owner sees them (reads the port, so it can say nothing the port does not), and
 * `POST /v1/proxies/:name/sign-in`: files one proxy's username and password, only once that proxy is in effect.
 */
export function proxiesRoutes(
  proxies: Pick<ProxiesApi, 'machine' | 'pool'>,
  signIns: Pick<ProxySignIns, 'file'>,
  audit: (draft: AuditDraft) => Promise<void>,
  workers?: () => Promise<NonNullable<ProxiesStatus['workers']>>,
  approvalProblem?: () => string | undefined,
) {
  return {
    'GET /v1/proxies': async () => {
      const pool = (await proxies.pool()).map((found): ProxiesStatus['pool'][number] =>
        found.ok
          ? {
              name: found.proxy.name,
              url: found.proxy.url,
              scheme: found.proxy.scheme,
              signsIn: found.proxy.credentials !== undefined,
              usable: true,
            }
          : {
              name: found.unusable.name,
              url: found.unusable.url,
              scheme: found.unusable.scheme,
              signsIn: true,
              usable: false,
              problem: `the secret ${found.unusable.secret} is ${found.unusable.why === 'not_configured' ? 'not named by proxies.yaml' : 'not stored (fy secret set)'}`,
            },
      );
      return jsonResponse({
        machine: proxies.machine(),
        pool,
        ...(workers === undefined ? {} : { workers: await workers() }),
        ...(approvalProblem?.() === undefined ? {} : { approvalProblem: approvalProblem?.() }),
      } satisfies ProxiesStatus);
    },
    'POST /v1/proxies/:name/sign-in': async (call: CallContext) => {
      const name = call.params.get('name') ?? '';
      if (!PROXY_NAME.test(name)) throw new ApiError(404, 'That is not a proxy name.', 'not_in_effect');
      const { username, password } = await parseBody(call.request, ProxySignInBodySchema, { maxBytes: 4096 });
      const outcome = await signIns.file(name, username, password);
      if (outcome.kind === 'refused') throw new ApiError(outcome.status, outcome.sentence, outcome.code);
      await audit({ event: PROXY_AUDIT.signInFiled, actor: actorOf(call), subject: name, outcome: 'succeeded' });
      return jsonResponse({ filed: true });
    },
  };
}
