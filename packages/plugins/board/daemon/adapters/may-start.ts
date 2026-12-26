import type { FerretsApi } from '@ferretry/core-ferrets/contract';
import { stopOf } from '../lib/work/lead-stop.ts';
import { stoppedLead } from './stopped-lead.ts';

/** The sentence a note carries when the stop was a limit or a round: a message does not lift such a stop. */
const LIMIT_STOP = 'it was stopped by its limit or its round; not started again';
/** The sentence a note carries when somebody's stop stays, or nobody can say who stopped it. */
const STOP_STAYS = 'it was stopped on purpose, or its cause cannot be read, so it was not started again';

/** Whether the last stop of a ferret was the owner's own: only a record that says so counts. */
export const ownersStop = async (ferrets: Parameters<typeof stoppedLead>[0], ferret: string): Promise<boolean> => {
  const lead = await stoppedLead(ferrets, ferret);
  return lead !== 'running' && stopOf(lead)?.code === 'your-stop';
};

/**
 * Why the Board may NOT start this ferret again by itself, or `undefined` when it may. Two rules, one after the other:
 * florinda's `stopOf` (never after the owner's or the Warden's stop, never on a record that cannot be read), and the Board's
 * own, stricter one: never a ferret whose last stop was made by a plugin other than the Board itself (Loops for a round, Usage
 * for a money limit): a limit that a message could lift would be no limit. The owner may still overrule those; the Board may not.
 */
export const startRefusal = async (
  ferrets: Pick<FerretsApi, 'list' | 'get' | 'causes' | 'rosterComplete'>,
  ferret: string,
): Promise<string | undefined> => {
  const lead = await stoppedLead(ferrets, ferret);
  if (lead === 'running' || lead.ended === 'gone' || stopOf(lead) !== undefined) return STOP_STAYS;
  const stops = lead.causes.kind === 'read' ? lead.causes.causes.filter(cause => cause.act === 'stop') : [];
  const last = stops.at(-1);
  return last?.actor.kind === 'plugin' && last.actor.id !== 'board' ? LIMIT_STOP : undefined;
};
