// Written for Ferretry; the trigger follows microsoft/FreeHand@ca0f28cb7691ce4b66a9777f1a4c14bb0c9e1d72:src/freehand/runtime/agent.py (run_turn, `overflow_compacted`) — MIT, Copyright (c) Microsoft Corporation. Changes: the summary is a plain list, not a model call — strict mode (PR E) owns the real summarizer and this file does not import it.
import type { ModelMessage } from '../../../../contract/index.ts';
import { bashCallsOf, noteMessage, toolRefs } from './messages.ts';

const KEEP_RECENT_ITEMS = 12;
const SUMMARY_COMMANDS = 40;
const COMMAND_CHARS = 120;

export interface Compacted {
  readonly items: readonly ModelMessage[];
  /** How many items the note replaced. */
  readonly replaced: number;
}

/** Whether cutting the history in front of `at` leaves every tool call on the same side as its result. */
function cutIsSafe(items: readonly ModelMessage[], at: number): boolean {
  const callAt = new Map<string, number>();
  const resultAt = new Map<string, number>();
  items.forEach((item, i) => {
    const refs = toolRefs(item);
    for (const id of refs.calls) callAt.set(id, i);
    for (const id of refs.results) resultAt.set(id, i);
  });
  for (const [id, c] of callAt) {
    const r = resultAt.get(id);
    if (r !== undefined && c < at && at <= r) return false;
  }
  return true;
}

const oneLine = (s: string): string => {
  const flat = s.replace(/\s+/g, ' ').trim();
  const chars = Array.from(flat);
  return chars.length > COMMAND_CHARS ? `${chars.slice(0, COMMAND_CHARS).join('')}…` : flat;
};

/** The note that stands for the cut items: facts only, no judgement. */
export function summaryText(replaced: readonly ModelMessage[], outputsDir: string, backupPath: string): string {
  const commands = replaced.flatMap(item => bashCallsOf(item)).map(c => `- ${oneLine(c.description || c.command)}`);
  const shown = commands.slice(-SUMMARY_COMMANDS);
  const more = commands.length - shown.length;
  return [
    `[harness] emergency compaction: the context no longer fit the model's window, so ${replaced.length} earlier items were replaced by this note.`,
    shown.length > 0
      ? `Commands you ran in them${more > 0 ? ` (the last ${shown.length} of ${commands.length})` : ''}, oldest first:`
      : 'No bash commands were in them.',
    ...shown,
    `Every command's full output is still under ${outputsDir}. The whole transcript before this compaction is saved at ${backupPath}; read it with jq when you need a detail that is gone.`,
  ].join('\n');
}

/**
 * Replace the middle of a history that no longer fits with one note. The first message (it carries the person's request and
 * the context block) and the most recent items stay; no tool call is ever separated from its result. Null when there is
 * nothing that could be cut.
 */
export function emergencyCompact(
  items: readonly ModelMessage[],
  outputsDir: string,
  backupPath: string,
  keepRecent: number = KEEP_RECENT_ITEMS,
): Compacted | null {
  let at = Math.max(1, items.length - keepRecent);
  while (at > 1 && !cutIsSafe(items, at)) at -= 1;
  if (at <= 1) return null;
  const replaced = items.slice(1, at);
  const note = noteMessage(summaryText(replaced, outputsDir, backupPath));
  return { items: [items[0] as ModelMessage, note, ...items.slice(at)], replaced: replaced.length };
}
