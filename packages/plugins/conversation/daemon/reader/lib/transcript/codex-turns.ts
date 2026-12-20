import type { TranscriptEvent } from './types.ts';

/**
 * THE INVARIANT: this file only GROUPS records by turn; it never says a call is live. Liveness comes from the launch time
 * (`pendingToolUseIn`: a call is pending only if it was written after the daemon wrote the ferret's current launch record), because
 * a rollout alone cannot tell the live process's call from a dead one's (Codex can cold-resume with no boundary at all). What the
 * rollout does prove is the order inside ONE process: a later start or context boundary, or an end, supersedes the turn before it.
 * A record that cannot be placed in a turn (no marker read, or a boundary that names none) is untagged, and everything unproved
 * fails closed (the Warden gets `undefined`: no auto-decision, which is always safe).
 *
 * The turn a Codex record belongs to, as far as the rollout itself says it.
 *
 * Codex writes no turn id on its calls and messages: it writes a `task_started` and a `turn_context` record that NAME a turn,
 * and everything after them up to the turn's end belongs to it. `turnId` is that carried-forward id; `turnEnded` retains a
 * LATER end or start/context boundary in the same read.
 *
 * A thread-settings checkpoint (`thread_settings_applied`) names no turn and is never a boundary: it always carries the turn in
 * progress (compaction writes it mid-turn). A cold resume writes one too, with the dead process's last call still unanswered,
 * but that call is refused by its timestamp, not here. The tail view drops the markers themselves.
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
  const turns: (string | undefined)[] = [];
  const ends: (string | undefined)[] = [];
  for (const event of events) {
    if (event.kind === 'turn' && event.state === 'started') {
      const previous = current;
      current = event.turnId;
      turns.push(current);
      ends.push(previous);
    } else if (event.kind === 'turn') {
      const turn = event.turnId ?? current;
      turns.push(turn);
      ends.push(turn);
      current = undefined;
    } else if (event.kind === 'settings' && event.checkpoint === true && current !== undefined) {
      // A checkpoint is never a boundary: it is inside the turn in progress and neither ends nor replaces it.
      turns.push(current);
      ends.push(undefined);
    } else if (event.kind === 'settings') {
      // A turn context (or a checkpoint before any turn): it ends the turn in progress and names the turn it carries.
      const previous = current;
      current = event.turnId;
      turns.push(current);
      ends.push(previous);
    } else {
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
