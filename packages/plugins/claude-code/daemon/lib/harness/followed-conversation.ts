/**
 * WHETHER CLAUDE'S OWN NEW CONVERSATION IS THE ONE THIS FERRET GOES ON IN: the judgment, over the first records of the
 * reported conversation's file. Pure: the part (`../../harness/parts/followed.ts`) reads the file; nothing here touches a disk.
 *
 * Claude goes on in ANOTHER conversation by itself, and a real Claude (2.1.353, measured 2026-12-22) says where it came from
 * in a record near the top of the NEW file:
 *
 *   {"type":"derived-from","v":1,"sessionId":"<new>","sessions":[{"type":"claude_code_session","id":"<earlier>","via":"<how>"}, …]}
 *
 * oldest first: `/clear` (via `clear`), Copy and continue at "This session belongs to another account" (via `branch`; a later
 * record adds `fork`, and `compact` and `resume` entries repeat an id: a conversation that was compacted, or that a relaunch
 * resumed, names itself so) and `/fork` (via `background`: it runs OUTSIDE the pane, so it is
 * never this ferret's own conversation). The proof is that LINEAGE: the file says it is the reported conversation, the
 * conversation Ferrets holds is in the list, and every step from there to the end is one this ferret itself takes. The held id
 * may stand earlier in the list, so a `/clear` missed while the daemon was down is caught up.
 *
 * An older Claude writes no such record: its Copy and continue marks every carried record `forkedFrom: {sessionId}`, and that
 * naming the held conversation is the proof. Nothing proves a `/clear` on such a Claude (a new file with no mark at all), so
 * it is not followed. Everything else is "no": a mark naming ANOTHER conversation, a record of another `sessionId`, a line
 * that does not parse, an odd shape. A `/resume` BACK onto an earlier conversation of the ferret matches neither; the part then
 * asks this same judgment the other way round (the held conversation's file, and whether it came from the reported one).
 */

/** Why a file was not taken: one plain sentence, journalled once per id. */
export type FollowJudgement =
  | {
      readonly proved: true;
      /** A `/clear` stands between the held conversation and the new one: what was said before it is not in the new file. */
      readonly cleared: boolean;
    }
  | {
      readonly proved: false;
      readonly why: string;
      /** Nothing in the window says where the file came from YET: Claude may not have written its lineage line, so look again. */
      readonly pending?: true;
      /** The file is in good shape and only does not name the held conversation: it may be an EARLIER one (the way back). */
      readonly unnamed?: true;
    };

const no = (why: string): FollowJudgement => ({ proved: false, why });
const unnamed = (why: string): FollowJudgement => ({ proved: false, why, unnamed: true });

/**
 * The steps a ferret takes itself. `background` (a `/fork` outside its pane), anything unknown or an odd entry is no. `resume`
 * proves nothing alone: a `/resume` onto another conversation is refused because the held one is not in that file's list.
 */
const OWN_STEPS: ReadonlySet<string> = new Set(['clear', 'branch', 'fork', 'compact', 'resume']);

/** The records of a window's complete lines. `undefined`: a complete line that is not a JSON object (any doubt is a no). */
export function windowRecords(bytes: Uint8Array): readonly Record<string, unknown>[] | undefined {
  const lines = new TextDecoder().decode(bytes).split('\n');
  // The last piece is the front of a record that goes on past the window, or the (maybe empty) rest after the final newline.
  lines.pop();
  const records: Record<string, unknown>[] = [];
  for (const line of lines) {
    if (line === '') continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      return undefined;
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return undefined;
    records.push(parsed as Record<string, unknown>);
  }
  return records;
}

/** The conversation a record says it was carried from, `null` when it carries no mark, `undefined` when the mark is odd. */
function forkedFromOf(record: Record<string, unknown>): string | null | undefined {
  if (!('forkedFrom' in record)) return null;
  const mark = record.forkedFrom;
  if (typeof mark !== 'object' || mark === null) return undefined;
  const { sessionId } = mark as { sessionId?: unknown };
  return typeof sessionId === 'string' && sessionId !== '' ? sessionId : undefined;
}

/** The lineage a `derived-from` record proves, or `no`. */
function judgeLineage(record: Record<string, unknown>, reported: string, bound: string): FollowJudgement {
  const { v, sessionId, sessions } = record;
  if (v !== 1 || sessionId !== reported || !Array.isArray(sessions))
    return no('the file’s derived-from record is not one this ferret can read');
  const steps: { readonly id: unknown; readonly via: unknown }[] = [];
  for (const entry of sessions as unknown[]) {
    if (typeof entry !== 'object' || entry === null)
      return no('the file’s derived-from record has an entry that cannot be read');
    const { id, via } = entry as { id?: unknown; via?: unknown };
    steps.push({ id, via });
  }
  const from = steps.findIndex(step => step.id === bound);
  if (from < 0) {
    const why = 'the file was not derived from this ferret’s conversation';
    return steps.every(step => typeof step.id === 'string' && typeof step.via === 'string') ? unnamed(why) : no(why);
  }
  const taken = steps.slice(from);
  if (!taken.every(step => typeof step.via === 'string' && OWN_STEPS.has(step.via)))
    return no(
      'the file was made by a step this ferret does not take itself (a background copy, or one Ferretry does not know)',
    );
  return { proved: true, cleared: taken.some(step => step.via === 'clear') };
}

/**
 * Judges the window of `reported`'s file. `bound` is the conversation Ferretry holds for the ferret. The FIRST `derived-from`
 * record decides when there is one; with none, an older Claude's `forkedFrom` marks on the carried records do.
 */
export function judgeFollowed(input: {
  readonly records: readonly Record<string, unknown>[];
  readonly reported: string;
  readonly bound: string;
}): FollowJudgement {
  const { records, reported, bound } = input;
  if (records.length === 0) return no('the conversation file holds no record to read yet');
  // A record of another conversation inside this file is a shape no copy or new conversation has.
  for (const record of records)
    if ('sessionId' in record && record.sessionId !== reported)
      return no('a record of the file names another conversation');
  const derived = records.find(record => record.type === 'derived-from');
  if (derived !== undefined) return judgeLineage(derived, reported, bound);
  let namesBound = false;
  let namesOther = false;
  for (const record of records) {
    const from = forkedFromOf(record);
    if (from === undefined) return no('a record of the file carries a mark that cannot be read');
    if (from === bound) namesBound = true;
    else if (from !== null) namesOther = true;
  }
  if (namesOther) {
    const why = 'the file was carried from a conversation that is not this ferret’s';
    return namesBound ? no(why) : unnamed(why);
  }
  if (namesBound) return { proved: true, cleared: false };
  // Here no record carries a mark (one that names another conversation was refused above): complete records and no lineage line and no mark at all, so the file is still being started (the lineage line may come after
  // the first records), or an older Claude's /clear, which never says. The retry looks again; ten seconds later it is "no".
  return { proved: false, why: 'the file does not say where it came from yet', pending: true, unnamed: true };
}
