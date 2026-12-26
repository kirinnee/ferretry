/** The ferrets' names by id (`GET /v1/ferrets`, the list the asks view already reads): the one fact the "who asks" line needs besides the row. */
import type { PluginClient } from '@ferretry/kernel/manifest';
import { z } from 'zod';
import { FERRETS_ROUTE } from '../asks/asks-api.ts';

const FerretsSchema = z.array(z.looseObject({ id: z.string().min(1), name: z.string().optional() }));

export async function readFerretNames(client: Pick<PluginClient, 'call'>): Promise<ReadonlyMap<string, string>> {
  const ferrets = FerretsSchema.parse(await client.call(FERRETS_ROUTE, { quiet: true }));
  return new Map(
    ferrets.flatMap(ferret => (ferret.name === undefined || ferret.name === '' ? [] : [[ferret.id, ferret.name]])),
  );
}
