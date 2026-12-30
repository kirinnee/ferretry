import type { FerretsApi } from '@ferretry/core-ferrets/contract';
import { stopOf } from '../lib/work/lead-stop.ts';
import { stoppedLead } from './stopped-lead.ts';

/** A restart and a move stop a ferret and start it again: a stop this young may be one of them. */
const SETTLED_MS = 10 * 60 * 1000;

/**
 * Whether the ferret ended and will not go on by itself, read from its record: it said it is done, or a person or a ferret stopped or closed it a
 * while ago. A crash, a sign-in that ended or a stop by a limit is only a pause; a ferret whose record is missing or cannot be read is taken for a
 * living one.
 */
export const endedForGood = async (
  ferrets: Pick<FerretsApi, 'list' | 'get' | 'causes' | 'rosterComplete'>,
  ferret: string,
  nowMs: number,
): Promise<boolean> => {
  const lead = await stoppedLead(ferrets, ferret).catch(() => 'running' as const);
  if (lead === 'running') return false;
  if (lead.ended === 'completed') return true;
  const since = Date.parse(lead.endedAt ?? '');
  if (!(nowMs - since >= SETTLED_MS)) return false;
  const stop = stopOf(lead);
  if (stop !== undefined) return stop.code === 'your-stop' || stop.code === 'closed';
  return lead.ended === 'stopped' && lead.causes.kind === 'read' && lead.causes.causes.at(-1)?.act === 'stop';
};
