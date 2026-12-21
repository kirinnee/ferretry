import type { RegisterOp } from '@ferretry/core-ferrets/contract';
import type { Instant } from '@ferretry/std';

/** How far up from the bottom of a look the live part of Codex's screen can sit. */
const LIVE_LINES = 40;

/** Codex's approval question: it always opens "Would you like to …" and ends with a question mark. */
const QUESTION = /^\s*Would you like to [^\n]*\?\s*$/u;

/** The first choice of the list Codex draws under the question, with or without its cursor. */
const FIRST_CHOICE = /^\s*(?:[›>]\s*)?1\.\s+Yes\b/u;

/** The line Codex draws under the choices of a dialog it is waiting on. */
const CONFIRM_HINT = /^\s*Press enter to confirm or esc to cancel\s*$/u;

/**
 * Codex's compaction status: a bullet, `Compacting`, then a parenthetical that names a clock or Esc
 * (`• Compacting (3s • Esc to interrupt)`). Prose that only says the word has no parenthetical, so it never matches.
 */
const COMPACTING = /^\s*[•◦]\s+Compacting\b[^\n(]{0,80}\s*\([^)\n]*(?:interrupt|\d+\s*[hms]\b)[^)\n]*\)?\s*$/iu;

/**
 * Whether the look shows Codex parked on an approval: the question, its first choice below it AND the confirm hint
 * below that. An agent that merely writes "Would you like to …?" in a reply has no choices and no hint under it.
 */
function parkedOnApproval(lines: readonly string[]): boolean {
  const question = lines.findLastIndex(line => QUESTION.test(line));
  if (question < 0) return false;
  const below = lines.slice(question + 1);
  const choice = below.findIndex(line => FIRST_CHOICE.test(line));
  return choice >= 0 && below.slice(choice + 1).some(line => CONFIRM_HINT.test(line));
}

/**
 * What an already-masked look at the pane says of the turn, for the two states a rollout cannot tell (Codex records
 * neither an approval nor a compaction while it is waiting or running): Codex is parked on an approval, or it is
 * compacting. Any other look says nothing: the rollout decides, and its next line replaces what a look set. Pure.
 */
const liveLines = (look: string): string[] => look.replaceAll('\r\n', '\n').split('\n').slice(-LIVE_LINES);

/** Whether an already-masked look shows Codex parked on an approval. */
export const paneAsking = (look: string): boolean => parkedOnApproval(liveLines(look));

export function paneRegisters(look: string, at: Instant, wasAsking = false): readonly RegisterOp[] {
  const lines = liveLines(look);
  if (parkedOnApproval(lines)) return [{ register: 'turn', value: { state: 'waiting_approval', since: at } }];
  if (lines.some(line => COMPACTING.test(line)))
    return [{ register: 'turn', value: { state: 'compacting', since: at } }];
  // A look that no longer shows the approval, after one that did, says the turn went on: the rollout stays silent for minutes after an approved long command.
  return wasAsking ? [{ register: 'turn', value: { state: 'working', since: at } }] : [];
}
