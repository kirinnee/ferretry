import { z } from 'zod';
import type { VaultClient } from '../shell.tsx';

/** The ferrets of this machine, the one list the Requests modal and the asks view already read. */
const FERRETS_ROUTE = 'GET /v1/ferrets';
const FerretsSchema = z.array(z.looseObject({ id: z.string().min(1), name: z.string().optional() }));

/** A callsign as the app shows a name: `tal` is `Tal`, `ms-98` is `Ms-98`. */
export const nameWords = (raw: string): string =>
  raw
    .trim()
    .split('-')
    .map(part => (part === '' ? part : `${part[0]?.toUpperCase() ?? ''}${part.slice(1)}`))
    .join('-');

/**
 * The ferrets' names by id, for the card that stands in the Requests modal ("Tal never sees your code."). A list that cannot be
 * read is an empty one: the card then says "The ferret", never fails.
 */
export async function readFerretNames(client: VaultClient): Promise<ReadonlyMap<string, string>> {
  try {
    const ferrets = FerretsSchema.parse(await client.call(FERRETS_ROUTE, { quiet: true }));
    return new Map(
      ferrets.flatMap(ferret =>
        ferret.name === undefined || ferret.name === '' ? [] : [[ferret.id, nameWords(ferret.name)] as const],
      ),
    );
  } catch {
    return new Map();
  }
}
