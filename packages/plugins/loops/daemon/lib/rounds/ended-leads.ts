/**
 * B7: a lead that has ENDED (its record is there, stopped) is never reached by what the rounds owe it: a message from Loops does not
 * start a stopped ferret. This names the leads in that state, with the tasks that wait on them, so the owner gets ONE item for each END of a
 * lead (not one for each run and not one for each message), and says what it could NOT read: a record that is not loaded yet, a ledger that
 * is down. "Not readable" is never "gone" and never "running again": nothing is closed on it.
 */
import type { FerretId, FerretsApi } from '@ferretry/core-ferrets/contract';
import { leadStandingOf } from '../lead-standing.ts';
import type { Ledger } from './ledger.ts';

/** The outbox kind of the line that says which helpers stopped with a run (`RebuildEngine.helpersLine`). */
export const HELPERS_LINE = 'helpers';

export interface EndedLead {
  /** The ferret's id as the run stores it. */
  readonly lead: string;
  readonly name: string;
  /** The tasks whose rounds have something owed to this lead, in the order they were first owed. */
  readonly tasks: readonly string[];
  /** Which end it is: the moment the record says it stopped. A lead that is resumed and ends again is a new end. */
  readonly stop: string;
}

export interface EndedLeadsDeps {
  readonly ledger: Pick<Ledger, 'pending'>;
  readonly ferrets: Pick<FerretsApi, 'get' | 'rosterComplete'>;
}

/** Where a lead stands now, for an item that is open: only a positive answer closes it. */
export type LeadNow =
  | { readonly state: 'running' }
  | { readonly state: 'gone' }
  | { readonly state: 'unknown' }
  | { readonly state: 'stopped'; readonly stop: string };

export async function leadNow(ferrets: EndedLeadsDeps['ferrets'], lead: string): Promise<LeadNow> {
  const standing = await leadStandingOf(ferrets, lead);
  if (standing === 'gone') return { state: 'gone' };
  if (standing === 'unknown') return { state: 'unknown' };
  const record = await ferrets.get(lead as FerretId).catch(() => undefined);
  if (record === undefined) return { state: 'unknown' };
  return record.state === 'stopped'
    ? { state: 'stopped', stop: String(Date.parse(record.stateAt)) }
    : { state: 'running' };
}

/**
 * The ended leads that something is owed to NOW and was already tried once. `complete: false` says some lead or the ledger could not be
 * read: what is named is still true, but nothing may be concluded from a lead that is NOT named. Never throws.
 */
export async function endedLeads(
  deps: EndedLeadsDeps,
): Promise<{ readonly leads: readonly EndedLead[]; readonly complete: boolean }> {
  let entries: Awaited<ReturnType<Ledger['pending']>>;
  try {
    entries = await deps.ledger.pending();
  } catch {
    return { leads: [], complete: false };
  }
  const tasks = new Map<string, string[]>();
  for (const entry of entries) {
    // Told to the lead (a reviewer is another wait), and tried at least once without being delivered.
    // Which helpers stopped with a run asks nobody for anything: alone it is never worth an item to the owner.
    if (entry.recipient !== entry.lead || entry.tries < 1 || entry.sent || entry.kind === HELPERS_LINE) continue;
    tasks.set(entry.lead, [...new Set([...(tasks.get(entry.lead) ?? []), entry.task])]);
  }
  const leads: EndedLead[] = [];
  let complete = true;
  for (const [lead, owed] of tasks) {
    const now = await leadNow(deps.ferrets, lead);
    if (now.state === 'unknown') complete = false;
    if (now.state !== 'stopped') continue;
    const record = await deps.ferrets.get(lead as FerretId).catch(() => undefined);
    leads.push({ lead, name: record?.name ?? lead, tasks: owed, stop: now.stop });
  }
  return { leads, complete };
}
