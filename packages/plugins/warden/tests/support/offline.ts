import { Connectivity } from '../../daemon/lib/connectivity.ts';
import type { Outage } from '../../contract/outages.ts';

export const NETWORKS = ['refused', 'one-answer', 'timeouts'] as const;
export function offlineGate(network: (typeof NETWORKS)[number]): () => Promise<boolean> {
  let rows: readonly Outage[] = [];
  const test = new Connectivity({
    hosts: ['anthropic', 'openai'],
    probe: async host =>
      network === 'refused' ? 'failed' : network === 'timeouts' ? 'unclear' : host === 'openai' ? 'answered' : 'failed',
    nowMs: () => 1_000,
    after: () => () => undefined,
    store: { read: async () => rows, update: async change => (rows = change(rows)) },
    journal: () => undefined,
    armed: () => true,
  });
  return async () => await test.offlineNow();
}

export function providerNetwork(network: (typeof NETWORKS)[number]): import('@ferretry/kernel/contract').FetchPort {
  return {
    request: async url => {
      if (network === 'one-answer' && new URL(String(url)).host === 'api.openai.com')
        return new Response('', { status: 401 });
      throw Object.assign(new Error(network === 'timeouts' ? 'connection timed out' : 'connection refused'), {
        code: network === 'timeouts' ? 'ETIMEDOUT' : 'ConnectionRefused',
      });
    },
  };
}
