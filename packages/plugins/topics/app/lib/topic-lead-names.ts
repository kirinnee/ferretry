/** The names of the ferrets that lead topics: the fleet's one list, read once a card needs a name (never before), kept by Ferrets' own store. */
import { type FleetClient, type FleetPorts, fleetOf } from '@ferretry/core-ferrets/contract';
import { heldRead } from '@ferretry/kernel/manifest';
import { useEffect, useSyncExternalStore } from 'react';

const fleetPortsOf = (client: object): FleetPorts => ({
  read: route => heldRead(client as Parameters<typeof heldRead>[0], route, { quiet: true }),
  now: () => Date.now(),
});

/**
 * The callsign of a leading ferret by id, once the list is read. `wanted` false reads nothing. An id the list does not know has NO name here:
 * a card then says no name and never the raw id.
 */
export function useLeadNames(client: object, wanted: boolean): (id: string) => string | undefined {
  const names = fleetOf(client as FleetClient, fleetPortsOf(client));
  useEffect(() => {
    if (wanted) void names.ensure();
  }, [names, wanted]);
  const fleet = useSyncExternalStore(names.subscribe, names.getSnapshot, names.getSnapshot);
  return id => fleet.get(id)?.callsign;
}
