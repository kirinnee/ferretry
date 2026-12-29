import { FERRET_NOTICE_SENTENCES } from '../../../contract/ferret-notice.ts';
import type { AskDb } from '../store/rows.ts';

/**
 * What a FERRET caller may read of an ask on a board (the rule of today's `ferret-reads.ts`, now over the store's rows).
 *
 * A Warden ask keeps an investigator's reason, context and remedy, words nobody can prove are about the reader. So the owner and a
 * paired device read it whole; a ferret reads it as three fixed sentences when it is the ferret the ask is about (or its lead),
 * and does not read it at all otherwise: the ask, its versions and its conversation answer exactly as an id that was never
 * raised. An ask the Warden did not raise is read as it is by everyone.
 *
 * DENY BY DEFAULT: a projected ask is BUILT from the fields named here, never the ask with some taken away.
 */

/** Who is in whose lineage, and who the Warden started: read from Ferrets at each call, never from the request. */
export interface FerretReach {
  /** Whether `caller` is `target` or one of its leads: the same rule every ferret-facing route holds. */
  mayTouch(caller: string, target: string): Promise<boolean>;
  /** Whether the ferret is one the Warden started (an investigator). */
  startedByWarden(ferret: string): Promise<boolean>;
}

/** What a ferret caller may read of one ask. */
export type Cover = 'plain' | 'project' | 'omit';

/**
 * Whether the ask is on `ferret`'s board: its own, about it, or about a task and in its chat. The ONLY asks a per-ferret route touches. It is for SEEING it
 * there; who may answer goes by who it is from.
 */
export const onBoard = (
  row: Pick<AskDb, 'from_ferret' | 'about_kind' | 'about_ref' | 'chat'>,
  ferret: string,
): boolean =>
  row.from_ferret === ferret || (row.about_kind === 'ferret' && row.about_ref === ferret) || row.chat === ferret;

/** The Warden's by raiser, or an investigator's by who started the raiser. A reach that cannot answer counts as the Warden's. */
export async function isWardenAsk(
  reach: FerretReach | undefined,
  row: Pick<AskDb, 'raiser' | 'raised_by' | 'from_ferret'>,
): Promise<boolean> {
  if (row.raiser === 'warden') return true;
  if (row.raised_by !== 'agent' || row.from_ferret === null) return false;
  if (reach === undefined) return true;
  return await reach.startedByWarden(row.from_ferret).catch(() => true);
}

/**
 * What `caller` may read of `row` on `board`'s agenda. `caller` is the calling ferret, or `undefined` for the owner and a device
 * (who read everything). Without a `reach` a Warden ask is `omit`: a lineage that cannot be read is no lineage.
 */
export async function coverOf(
  reach: FerretReach | undefined,
  caller: string | undefined,
  board: string,
  row: Pick<AskDb, 'raiser' | 'raised_by' | 'from_ferret' | 'about_kind' | 'about_ref'>,
): Promise<Cover> {
  if (caller === undefined) return 'plain';
  if (!(await isWardenAsk(reach, row))) return 'plain';
  if (reach === undefined) return 'omit';
  // A notice names the ferret it is about; one that names none is about the board it stands on.
  const target = row.about_kind === 'ferret' && row.about_ref !== null ? row.about_ref : board;
  return (await reach.mayTouch(caller, target).catch(() => false)) ? 'project' : 'omit';
}

/** The fixed words a ferret reads in place of a Warden ask's own: every other field is left off the row. */
export const projectedRow = (row: AskDb): AskDb => ({
  ...row,
  kind: 'notice',
  title: FERRET_NOTICE_SENTENCES.subject,
  why: FERRET_NOTICE_SENTENCES.why,
  how_to_resolve: FERRET_NOTICE_SENTENCES.howToResolve,
  recommendation: null,
  context: null,
  options_json: null,
  fields_json: null,
  raise_key: null,
  answer_json: null,
  summary: '',
});
