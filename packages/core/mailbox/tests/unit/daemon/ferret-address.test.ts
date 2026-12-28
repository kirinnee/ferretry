import { describe, expect, test } from 'bun:test';
import { ferretStanding, ownerStanding } from '@ferretry/core-gate/contract/testing';
import type { FerretAddress, FerretId, FerretSummary } from '@ferretry/core-ferrets/contract';
import type { CallContext } from '@ferretry/kernel/contract';
import { addressedByCallsign } from '../../../daemon/lib/ferret-address.ts';

const HELPER = 'the-helper' as FerretId;
const ALONE = 'the-lone-one' as FerretId;
const LEAD = 'the-lead' as FerretId;
const NAMED_LEAD = 'one-called-lead' as FerretId;

/** The helper was started by LEAD; another ferret is CALLED "lead"; one has the exact id `lead` only when `exact` says so. */
const reached = async (reference: string, standing: object, exact = false): Promise<string | undefined> => {
  let id: string | undefined;
  const handler = addressedByCallsign(
    {
      get: async ferret => (ferret === HELPER ? { id: HELPER, parent: LEAD } : { id: ferret }) as FerretSummary,
      resolve: async (name): Promise<FerretAddress> => {
        if (exact && name === 'lead') return { kind: 'ferret', id: 'lead' as FerretId };
        return name.replace(/^:/u, '').toLowerCase() === 'lead'
          ? { kind: 'ferret', id: NAMED_LEAD }
          : { kind: 'unknown' };
      },
    },
    async call => {
      id = call.params.get('ferretId');
      return new Response() as never;
    },
  );
  await handler({ params: new Map([['ferretId', reference]]), ...standing } as unknown as CallContext);
  return id;
};

describe('a message to "lead"', () => {
  test('from a helper goes to the ferret that started it, however it is spelled, never to one that is called so', async () => {
    for (const word of ['lead', 'Lead', encodeURIComponent(':lead')])
      expect(await reached(word, ferretStanding(HELPER))).toBe(LEAD);
  });

  test('from a ferret that nobody started is refused in words, and reaches nobody', async () => {
    await expect(reached('lead', ferretStanding(ALONE))).rejects.toThrow('you have no lead: no ferret started you');
  });

  test('from a person is a name like any other, and an exact id wins for everybody', async () => {
    expect(await reached('lead', ownerStanding())).toBe(NAMED_LEAD);
    expect(await reached('lead', ferretStanding(HELPER), true)).toBe('lead');
  });

  test('every other word stays with the one rule of names', async () => {
    expect(await reached('nobody', ferretStanding(HELPER))).toBe('nobody');
  });
});
