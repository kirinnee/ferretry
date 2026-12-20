import type { TranscriptEvent } from './types.ts';

/**
 * The turn a Codex record belongs to, as far as the rollout itself proves it.
 *
 * Codex writes no turn id on its calls and messages: it writes a `task_started` and a `turn_context` record that NAME a turn,
 * and everything after them up to the turn's end belongs to it. `turnId` is that carried-forward id; `turnEnded` retains a
 * LATER end or start/context boundary in the same read. A call before that boundary cannot still be proved pending, even
 * when an interrupted turn has no end record or the newer boundary names no turn. A thread-settings checkpoint is no boundary at
 * all: it keeps the turn in progress. The tail view drops the markers themselves.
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
    } else if (event.kind === 'settings' && event.checkpoint === true) {
      // A thread-settings checkpoint (Codex writes one right after the turn's own context while compacting, then keeps sampling
      // in the same turn) states settings and names no turn: it neither ends nor replaces the turn in progress.
      turns.push(current);
      ends.push(undefined);
    } else if (event.kind === 'settings') {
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
