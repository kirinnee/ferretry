import type { AttemptResult, TailDelivery, TailDeliveryRequest } from '@ferretry/core-ferrets/contract';

export type ExecutionClaim = { readonly kind: 'start' } | { readonly kind: 'answer'; readonly result: AttemptResult };

export interface ExecutionStore {
  claimExecution(request: TailDeliveryRequest): Promise<ExecutionClaim>;
  finishExecution(request: TailDeliveryRequest, result: AttemptResult): Promise<void>;
}

const UNKNOWN = 'the attempt has no durable permission to execute again';

/** The physical executor never treats a lost host cache or a missing ledger entry as permission to send. */
export function ledgerDelivery(deps: {
  readonly open: (ferret: string) => Promise<ExecutionStore>;
  readonly owns: (request: TailDeliveryRequest) => Promise<boolean>;
  readonly delivery: TailDelivery;
}): TailDelivery {
  return {
    deliver: async request => {
      try {
        if (!(await deps.owns(request))) return { result: 'unknown', reason: UNKNOWN };
        const store = await deps.open(request.ferretId);
        const claim = await store.claimExecution(request);
        if (claim.kind === 'answer') return claim.result;
        let result: AttemptResult;
        try {
          result = await deps.delivery.deliver(request);
        } catch {
          result = { result: 'unknown', reason: 'the physical executor did not answer' };
        }
        try {
          await store.finishExecution(request, result);
        } catch {
          return {
            result: 'unknown',
            reason: 'the execution answer could not be kept',
            ...('key' in result && result.key !== undefined ? { key: result.key } : {}),
          };
        }
        return result;
      } catch {
        return { result: 'unknown', reason: UNKNOWN };
      }
    },
  };
}
