import type { TranscriptEvent } from './types.ts';

/**
 * The turn a Codex record belongs to, as far as the rollout itself proves it.
 *
 * Codex writes no turn id on its calls and messages: it writes a `task_started` and a `turn_context` record that NAME a turn,
 * and everything after them up to the turn's end belongs to it. `turnId` is that carried-forward id; `turnEnded` says the
 * turn's own `task_complete` or `turn_aborted` record sits LATER in the same read (a call it made and never got an output for
 * was cancelled with the turn).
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
      current = event.turnId;
      turns.push(current);
      ends.push(undefined);
    } else if (event.kind === 'turn') {
      const turn = event.turnId ?? current;
      turns.push(turn);
      ends.push(turn);
      current = undefined;
    } else if (event.kind === 'settings' && event.turnId !== undefined) {
      current = event.turnId;
      turns.push(current);
      ends.push(undefined);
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
