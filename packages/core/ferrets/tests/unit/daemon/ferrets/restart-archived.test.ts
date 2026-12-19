import { describe, expect, test } from 'bun:test';
import { PERSON_ORIGIN, type FerretId } from '../../../../contract/index.ts';
import { FerretRestarts } from '../../../../daemon/lib/ferrets/restarts.ts';

/**
 * A restart that names an ARCHIVED helper brings it back first (CORE-21): the restart service only sees the ferrets in
 * memory, so without it the name would find no subject. Only a caller cleared by the lineage index may bring one back.
 */

const id = (value: string): FerretId => value as FerretId;

function world(touches: boolean) {
  const steps: string[] = [];
  const restarts = new FerretRestarts(
    {
      restart: async (request: { ids?: readonly string[] }) => {
        steps.push(`restart ${(request.ids ?? []).join(',')}`);
        return { restarted: [], queued: [], skipped: [] };
      },
    } as never,
    {
      resolve: reference => (reference === 'mika' || reference === 'kid-1' ? id('kid-1') : undefined),
      mayTouch: () => touches,
      revive: async ferret => void steps.push(`revive ${ferret}`),
    },
  );
  return { restarts, steps };
}

describe('a restart of an archived helper', () => {
  test('by name, from its lead: it is revived first, and the service is handed its id', async () => {
    const w = world(true);
    await w.restarts.restart({ scope: 'ids', ids: ['mika'] }, PERSON_ORIGIN, undefined, 'session:lead-1');
    expect(w.steps).toEqual(['revive kid-1', 'restart kid-1']);
  });

  test('a caller the lineage does not clear brings nothing back', async () => {
    const w = world(false);
    await expect(
      w.restarts.restart({ scope: 'ids', ids: ['mika'] }, PERSON_ORIGIN, undefined, 'session:stranger'),
    ).rejects.toThrow();
    expect(w.steps).toEqual([]);
  });

  test('a person naming it by name or id: revived first, a name nobody holds is left to the service', async () => {
    const w = world(true);
    await w.restarts.restart({ scope: 'ids', ids: ['mika', 'nobody'] }, PERSON_ORIGIN);
    expect(w.steps).toEqual(['revive kid-1', 'restart mika,nobody']);
  });

  test('a restart of everything revives nothing', async () => {
    const w = world(true);
    await w.restarts.restart({ scope: 'all' }, PERSON_ORIGIN);
    expect(w.steps).toEqual(['restart ']);
  });
});
