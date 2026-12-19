import type { AsksApiV2 } from '@ferretry/core-asks/contract/v2';

/** An Asks that has no ask on any board: the one read Ferrets makes of it (`find`, for a sitrep's blockers) is an empty page. */
export const NO_ASKS: Pick<AsksApiV2, 'find'> = {
  find: async () => ({ v: 1, entity: 'ask', rows: [], next: null, version: 0, indexedAt: '2026-12-09T00:00:00.000Z' }),
};
