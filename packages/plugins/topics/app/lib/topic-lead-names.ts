/** The names of the ferrets that lead topics: the fleet's one list, read once a card needs a name (never before), kept by Ferrets' own store. */
import { type FleetClient, type FleetPorts, fleetOf } from '@ferretry/core-ferrets/contract';
import { heldRead } from '@ferretry/kernel/manifest';
import { useEffect, useSyncExternalStore } from 'react';

const fleetPortsOf = (client: object): FleetPorts => ({
  read: route => heldRead(client as Parameters<typeof heldRead>[0], route, { quiet: true }),
  now: () => Date.now(),
});

/**
 * The callsign of a leading ferret by id, once the list is read. No ids = nothing is read. An id the list does not know has NO name here
 * (a card then says no name and never the raw id); a ferret that started after the list was read gets its name when the store asks again
 * (`noteUnknown`: at most one read a minute for the whole app, and only while some id is unknown).
 */
export function useLeadNames(client: object, ids: readonly string[]): (id: string) => string | undefined {
  const names = fleetOf(client as FleetClient, fleetPortsOf(client));
  const wanted = ids.length > 0;
  useEffect(() => {
    if (wanted) void names.ensure();
  }, [names, wanted]);
  const fleet = useSyncExternalStore(names.subscribe, names.getSnapshot, names.getSnapshot);
  const unknown = ids.some(id => !fleet.has(id));
  // After every draw, not only when the list changes: the store holds its own minute, so a draw inside it asks nothing.
  useEffect(() => {
    if (unknown) names.noteUnknown();
  });
  return id => fleet.get(id)?.callsign;
}
