/**
 * Format 1 to 2 of `ledger.json`. Pure (imports only `zod`).
 */
import { z } from 'zod';

const FormatOne = z.looseObject({
  asks: z.array(z.looseObject({ worker: z.looseObject({}) })),
  grants: z.array(z.looseObject({})),
});

/** Before there was a list a yes was for commands and nothing else, so that is what each one kept here covers, and never more. */
export const ledgerWithAllows = (old: unknown): unknown => {
  const { asks, grants, ...rest } = FormatOne.parse(old);
  return {
    ...rest,
    asks: asks.map(ask => ({ ...ask, worker: { ...ask.worker, can: ['run'] } })),
    grants: grants.map(grant => ({ ...grant, allows: ['run'], others: {} })),
  };
};
