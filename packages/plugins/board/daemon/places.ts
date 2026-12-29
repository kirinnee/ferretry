import type { PlacesApi } from '@ferretry/core-asks/contract';

export type BoardPlaces = Pick<PlacesApi, 'says' | 'planLines' | 'border'>;

/** The general places as the Board asks them, resolved at each call: where nobody provides them (a world with no Asks behind it), nobody adds. */
export const boardPlaces = (current: () => PlacesApi | undefined): BoardPlaces => ({
  says: async said => (await current()?.says(said)) ?? [],
  planLines: async plan => (await current()?.planLines(plan)) ?? [],
  border: async (thing, reader) => await current()?.border(thing, reader),
});
