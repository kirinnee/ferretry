/**
 * B7: a lead that has ENDED (its record is there, stopped) is never reached by what the rounds owe it: a message from Loops does not
 * start a stopped ferret, so a pass, a stop or a held item waits in the outbox for a day and is struck out. This names the leads in
 * that state, with the tasks that wait on them, so the owner gets ONE item for each lead (not one for each run and not one for each
 * message). A lead that is gone (no record) or whose record cannot be read is NOT here: that is another wait.
 */
import type { FerretId, FerretsApi } from '@ferretry/core-ferrets/contract';
import type { Ledger } from './ledger.ts';

export interface EndedLead {
  /** The ferret's id as the run stores it. */
  readonly lead: string;
  readonly name: string;
  /** The tasks whose rounds have something owed to this lead, in the order they were first owed. */
  readonly tasks: readonly string[];
}

export interface EndedLeadsDeps {
  readonly ledger: Pick<Ledger, 'pending'>;
  readonly ferrets: Pick<FerretsApi, 'get'>;
}

/** The ended leads that something is owed to NOW and was already tried once. Never throws: a store that is down names nobody. */
export async function endedLeads(deps: EndedLeadsDeps): Promise<readonly EndedLead[]> {
  let entries: Awaited<ReturnType<Ledger['pending']>>;
  try {
    entries = await deps.ledger.pending();
  } catch {
    return [];
  }
  const tasks = new Map<string, string[]>();
  for (const entry of entries) {
    // Told to the lead (a reviewer is another wait), and tried at least once without being delivered.
    if (entry.recipient !== entry.lead || entry.tries < 1 || entry.sent) continue;
    tasks.set(entry.lead, [...new Set([...(tasks.get(entry.lead) ?? []), entry.task])]);
  }
  const ended: EndedLead[] = [];
  for (const [lead, owed] of tasks) {
    const record = await deps.ferrets.get(lead as FerretId).catch(() => undefined);
    if (record?.state === 'stopped') ended.push({ lead, name: record.name, tasks: owed });
  }
  return ended;
}
