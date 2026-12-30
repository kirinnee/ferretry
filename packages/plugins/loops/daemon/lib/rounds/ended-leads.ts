/**
 * B7: a lead that has ENDED (its record is there, stopped) is never reached by what the rounds owe it: a message from Loops does not
 * start a stopped ferret. This names what is owed to a lead in that state, one for each task, for the Board's road (`items/words.ts`), and says what
 * it could NOT read: a record that is not loaded yet, a ledger that is down. "Not readable" is never "gone" and never "running again".
 */
import type { FerretId, FerretsApi } from '@ferretry/core-ferrets/contract';
import { leadStandingOf } from '../lead-standing.ts';
import type { Ledger } from './ledger.ts';

/** The outbox kind of the line that says which helpers stopped with a run (`RoundRunner.helpersLine`). */
export const HELPERS_LINE = 'helpers';

export interface OwedResult {
  readonly task: string;
  /** The ferret's id as the run stores it. */
  readonly lead: string;
  readonly name: string;
  /** The first line that is owed: a lead that is started for it and ends again without it is not started for it a second time. */
  readonly seq: number;
  /** Since when it is owed, in milliseconds. */
  readonly sinceMs: number;
}

export interface EndedLeadsDeps {
  readonly ledger: Pick<Ledger, 'pending'>;
  readonly ferrets: Pick<FerretsApi, 'get' | 'rosterComplete'>;
}

/** Where a lead stands now. */
type LeadNow =
  | { readonly state: 'running' }
  | { readonly state: 'gone' }
  | { readonly state: 'unknown' }
  | { readonly state: 'stopped' };

async function leadNow(ferrets: EndedLeadsDeps['ferrets'], lead: string): Promise<LeadNow> {
  const standing = await leadStandingOf(ferrets, lead);
  if (standing === 'gone') return { state: 'gone' };
  if (standing === 'unknown') return { state: 'unknown' };
  const record = await ferrets.get(lead as FerretId).catch(() => undefined);
  if (record === undefined) return { state: 'unknown' };
  return { state: record.state === 'stopped' ? 'stopped' : 'running' };
}

/**
 * What is owed NOW to a lead that has ended, and was already tried once. `complete: false` says some lead or the ledger could not be
 * read: what is named is still true, but nothing may be concluded from a lead that is NOT named. Never throws.
 */
export async function endedLeads(
  deps: EndedLeadsDeps,
): Promise<{ readonly owed: readonly OwedResult[]; readonly complete: boolean }> {
  let entries: Awaited<ReturnType<Ledger['pending']>>;
  try {
    entries = await deps.ledger.pending();
  } catch {
    return { owed: [], complete: false };
  }
  const first = new Map<string, (typeof entries)[number]>();
  for (const entry of entries) {
    // Told to the lead (a reviewer is another wait), and tried at least once without being delivered.
    // Which helpers stopped with a run asks nobody for anything: alone it is never worth a word.
    if (entry.recipient !== entry.lead || entry.tries < 1 || entry.sent || entry.kind === HELPERS_LINE) continue;
    const key = `${entry.task} ${entry.lead}`;
    if ((first.get(key)?.seq ?? Number.POSITIVE_INFINITY) > entry.seq) first.set(key, entry);
  }
  const owed: OwedResult[] = [];
  let complete = true;
  for (const { lead, task, seq, createdAt } of first.values()) {
    const now = await leadNow(deps.ferrets, lead);
    if (now.state === 'unknown') complete = false;
    if (now.state !== 'stopped') continue;
    const record = await deps.ferrets.get(lead as FerretId).catch(() => undefined);
    owed.push({ lead, task, name: record?.name ?? lead, seq, sinceMs: createdAt });
  }
  return { owed, complete };
}
