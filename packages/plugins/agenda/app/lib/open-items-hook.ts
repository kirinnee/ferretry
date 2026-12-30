/**
 * `ferrets.open-items`, PROVIDED: how many open agenda items one ferret has, and closing them all as not needed, for the window in which a person stops
 * it (Ferrets' `stop-ferret.tsx`). The machine counts and closes (`POST /v1/agenda/clear-agents` for this one ferret), so the number asked about
 * is the number closed, whatever this device has read of its lists. What it has read leaves the page at the press (`put-aside.ts`).
 */

import type { FerretsOpenItems } from '@ferretry/core-ferrets/contract';
import { AgendaClearAgentsResultSchema } from '../../contract/wire.ts';
import { type AgendaCall, agendaCall, requestIdHeaders } from './agenda-call.ts';
import { AGENDA_CLEAR_AGENTS } from './agenda-wire.ts';

export const createOpenItems = (
  client: AgendaCall,
  putAside: FerretsOpenItems['putAside'],
): FerretsOpenItems => {
  const ask = async (ferret: string, dryRun: boolean): Promise<number> =>
    AgendaClearAgentsResultSchema.parse(
      await agendaCall(client, AGENDA_CLEAR_AGENTS, {
        body: dryRun ? { ferret, dryRun: true } : { ferret },
        headers: requestIdHeaders(),
      }),
    ).cleared;
  return {
    count: ferret => ask(ferret, true),
    closeAll: ferret => ask(ferret, false),
    ...(putAside === undefined ? {} : { putAside }),
  };
};

const SHARED = new WeakMap<object, FerretsOpenItems>();

/** One machine's value, made once per client, so the shell hands out the same one. */
export const openItemsOf = (client: AgendaCall, putAside: FerretsOpenItems['putAside']): FerretsOpenItems => {
  const known = SHARED.get(client);
  if (known !== undefined) return known;
  const made = createOpenItems(client, putAside);
  SHARED.set(client, made);
  return made;
};
