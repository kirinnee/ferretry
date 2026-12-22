/**
 * WHETHER CLAUDE'S OWN NEW CONVERSATION IS THE ONE THIS FERRET GOES ON IN: the judgment, over the first records of the
 * reported conversation's file. Pure: the part (`../../harness/parts/followed.ts`) reads the file; nothing here touches a disk.
 *
 * Claude goes on in ANOTHER conversation by itself in two ways, both measured (Claude Code 2.1.353, 2026-12-22):
 *
 * - "This session belongs to another account" > Copy and continue: a new `<new id>.jsonl` in the SAME project folder, every
 *   record's `sessionId` the new id, and every CARRIED record marked `forkedFrom: {sessionId: <old id>, messageUuid}`. The
 *   first lines (`session-owner`, `api-request-route`) are not carried, so the mark is looked for in the whole window, never
 *   on line 1.
 * - `/clear`: a new file in the same folder, with no such mark. What proves it is the ferret's own launch: the file's first
 *   dated record is not older than the moment Ferrets first heard from the launch that is running (`launchedAt`).
 *
 * Everything else is "no": a mark that names ANOTHER conversation (a third one), a record of another `sessionId`, a line that
 * does not parse, a file with nothing dated in it. A `/resume` onto an older conversation inside Claude matches neither and
 * is not followed (nothing proves it was this ferret's).
 */

/** Why a file was not taken: one plain sentence, journalled once per id. */
export type FollowJudgement = { readonly proved: true } | { readonly proved: false; readonly why: string };

const no = (why: string): FollowJudgement => ({ proved: false, why });

/** The records of a window's complete lines. `undefined`: a complete line that is not a JSON object (any doubt is a no). */
export function windowRecords(bytes: Uint8Array): readonly Record<string, unknown>[] | undefined {
  const lines = new TextDecoder().decode(bytes).split('\n');
  // The last piece of a cut window is the front of a record that goes on past it; an uncut file's last piece is the (maybe
  // empty) rest after its final newline, and a record still being written is not read either.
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

/**
 * Judges the window of `reported`'s file. `bound` is the conversation Ferretry holds for the ferret, `launchedAt` the instant
 * of the launch that is running, as Ferrets first heard it (absent: the `/clear` proof is not available), `cut` whether the window does not reach the end of
 * the file.
 */
export function judgeFollowed(input: {
  readonly records: readonly Record<string, unknown>[];
  readonly cut: boolean;
  readonly reported: string;
  readonly bound: string;
  readonly launchedAt: string | undefined;
}): FollowJudgement {
  const { records, cut, reported, bound, launchedAt } = input;
  if (records.length === 0) return no('the conversation file holds no record to read yet');
  let namesBound = false;
  let firstDated: number | undefined;
  for (const record of records) {
    // A record of another conversation inside this file is a shape no copy or new conversation has.
    if ('sessionId' in record && record.sessionId !== reported)
      return no('a record of the file names another conversation');
    const from = forkedFromOf(record);
    if (from === undefined) return no('a record of the file carries a mark that cannot be read');
    if (from === bound) namesBound = true;
    else if (from !== null) return no('the file was carried from a conversation that is not this ferret’s');
    if (firstDated === undefined && typeof record.timestamp === 'string') {
      const at = Date.parse(record.timestamp);
      if (Number.isFinite(at)) firstDated = at;
    }
  }
  if (namesBound) return { proved: true };
  // No mark at all: a new conversation. A window that does not reach the end cannot say there is none further on.
  if (cut) return no('the file is too long to prove it carries nothing of another conversation');
  const launched = launchedAt === undefined ? Number.NaN : Date.parse(launchedAt);
  if (!Number.isFinite(launched)) return no('the time of this ferret’s launch is not known');
  if (firstDated === undefined) return no('the file has no dated record');
  return firstDated >= launched
    ? { proved: true }
    : no('the file is older than this ferret’s launch and is not a copy of its conversation');
}
