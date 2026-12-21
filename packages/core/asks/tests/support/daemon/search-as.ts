import type { AsksApiV2 } from '../../../contract/v2/index.ts';
import type { AsksRig } from './asks-db-rig.ts';

/** The search one caller's view of the rig's service offers (the view's `search` is optional on the port; the real service always has it). */
export const searchAs = (rig: AsksRig, caller: string): NonNullable<AsksApiV2['search']> => {
  const { search } = rig.service().view(caller);
  if (search === undefined) throw new Error('the service has no search');
  return search;
};
