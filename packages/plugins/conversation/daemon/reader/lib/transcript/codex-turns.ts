import type { TranscriptEvent } from './types.ts';

/**
 * THE INVARIANT: a pending call stays eligible only with POSITIVE proof that it belongs to the live turn; everything else
 * fails closed (the Warden gets `undefined`: no auto-decision, which is always safe). A stale call judged and approved is
 * not, so a record that cannot be proved to be inside the turn ENDS it.
 *
 * The turn a Codex record belongs to, as far as the rollout itself proves it.
 *
 * Codex writes no turn id on its calls and messages: it writes a `task_started` and a `turn_context` record that NAME a turn,
 * and everything after them up to the turn's end belongs to it. `turnId` is that carried-forward id; `turnEnded` retains a
 * LATER end or start/context boundary in the same read. A call before that boundary cannot still be proved pending, even
 * when an interrupted turn has no end record or the newer boundary names no turn.
 *
 * A thread-settings checkpoint (`thread_settings_applied`) names no turn, and Codex writes it in two situations that look the
 * same: inside a turn (the turn's own context, or its compaction, checkpoints the settings and keeps sampling) and on a cold
 * resume (before any new turn, with the old process's last call still unanswered). It keeps the turn ONLY when it directly
 * follows the live turn's own context, or its compaction record with no unanswered call before it; after any other record
 * it ends the turn. The tail view drops the markers themselves.
 */
export interface CodexTurnTag {
  readonly turnId?: string;
  readonly turnEnded?: true;
}

/**
 * One tag per event, in order. Pure: it reads the events of ONE read of the transcript and nothing else, so a record before
 * the read's first turn marker, or after a turn's end with no new start, is simply untagged — it is never guessed from a
 * neighbour outside what was read. It reads the turn markers by their kind, never the harness: only Codex's carry a turn id, so a
 * Claude read has no marker and every event of it is untagged.
 */
export function codexTurnTags(events: readonly TranscriptEvent[]): readonly CodexTurnTag[] {
  let current: string | undefined;
  // True while the records since the turn's last marker are exactly what proves a checkpoint is inside it: the turn's own
  // context, or its compaction (and the summary that follows it) with every call of the turn answered.
  let proved = false;
  let afterCompaction = false;
  const open = new Set<string>();
  const turns: (string | undefined)[] = [];
  const ends: (string | undefined)[] = [];
  for (const event of events) {
    const summary = afterCompaction && event.kind === 'message';
    afterCompaction = event.kind === 'compaction';
    if (event.kind === 'turn' && event.state === 'started') {
      const previous = current;
      current = event.turnId;
      proved = false;
      open.clear();
      turns.push(current);
      ends.push(previous);
    } else if (event.kind === 'turn') {
      const turn = event.turnId ?? current;
      turns.push(turn);
      ends.push(turn);
      current = undefined;
      proved = false;
    } else if (event.kind === 'settings' && event.checkpoint === true && proved && current !== undefined) {
      // Positive proof: this checkpoint directly follows the live turn's own context or compaction, so it is inside the turn
      // and neither ends nor replaces it.
      turns.push(current);
      ends.push(undefined);
    } else if (event.kind === 'settings') {
      // A turn context, or a checkpoint that cannot be proved to be inside the turn (a cold resume, or any checkpoint after
      // another record): it ends the turn in progress and names the turn it carries (a checkpoint names none).
      const previous = current;
      current = event.turnId;
      proved = current !== undefined;
      open.clear();
      turns.push(current);
      ends.push(previous);
    } else {
      if (event.kind === 'tool-call') open.add(event.call.id);
      else if (event.kind === 'tool-result') open.delete(event.result.callId);
      proved = current !== undefined && ((event.kind === 'compaction' && open.size === 0) || (summary && proved));
      turns.push(current);
      ends.push(undefined);
    }
  }
  const endedLater = new Set<string>();
  const tags: CodexTurnTag[] = [];
  for (let at = events.length - 1; at >= 0; at -= 1) {
    const turn = turns[at];
    const ended = turn !== undefined && endedLater.has(turn);
    tags[at] = { ...(turn === undefined ? {} : { turnId: turn }), ...(ended ? { turnEnded: true as const } : {}) };
    const end = ends[at];
    if (end !== undefined) endedLater.add(end);
  }
  return tags;
}
