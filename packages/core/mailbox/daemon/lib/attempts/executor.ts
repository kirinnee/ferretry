import type { AttemptResult, TailDelivery, TailDeliveryRequest } from '@ferretry/core-ferrets/contract';

export interface ExecutionStore {
  claimExecution(request: TailDeliveryRequest): Promise<boolean>;
}

const UNKNOWN = 'the attempt has no durable permission to execute again';

/** The physical executor never treats a lost host cache or a missing ledger entry as permission to send. */
export function ledgerDelivery(deps: {
  readonly open: (ferret: string) => Promise<ExecutionStore>;
  readonly owns: (request: TailDeliveryRequest) => Promise<boolean>;
  readonly delivery: TailDelivery;
}): TailDelivery {
  const answers = new Map<string, AttemptResult>();
  return {
    deliver: async request => {
      try {
        if (!(await deps.owns(request))) return { result: 'unknown', reason: UNKNOWN };
        const key = JSON.stringify([request.ferretId, request.sendId, request.n, request.channel]);
        const kept = answers.get(key);
        if (kept !== undefined) return kept;
        const store = await deps.open(request.ferretId);
        if (!(await store.claimExecution(request))) return { result: 'unknown', reason: UNKNOWN };
        let result: AttemptResult;
        try {
          result = await deps.delivery.deliver(request);
        } catch {
          result = { result: 'unknown', reason: 'the physical executor did not answer' };
        }
        answers.set(key, result);
        if (answers.size > 1024) answers.delete(answers.keys().next().value as string);
        return result;
      } catch {
        return { result: 'unknown', reason: UNKNOWN };
      }
    },
  };
}
