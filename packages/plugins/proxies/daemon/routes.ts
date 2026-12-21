import { jsonResponse } from '@ferretry/kernel/contract';
import type { ProxiesApi, ProxiesStatus } from '../contract/index.ts';

/** `GET /v1/proxies`: the pool and the switch as the owner sees them. Reads the port, so it can say nothing the port does not. */
export function proxiesRoutes(
  proxies: Pick<ProxiesApi, 'machine' | 'pool'>,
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
  };
}
