/**
 * The helpers (Claude's Agent tool) a conversation ran, and what a copy of the conversation carries of them. Pure: no disk, no clock.
 *
 * Claude Code keeps each helper's own transcript beside the conversation: `<conversation>/subagents/agent-<id>.jsonl` and
 * `agent-<id>.meta.json` (measured on 2.1.337 and 2.1.353). A helper's file holds NO `session-owner` record; its lines carry the
 * PARENT conversation's `sessionId`, the helper's `agentId` and `isSidechain`. A copy resumed without them goes on and answers; they are
 * carried so a setup that can talk to a finished helper again finds it. Only files of exactly these two shapes are ever copied.
 */

type Json = Record<string, unknown>;

/** The name of one helper file Ferretry copies: `agent-<id>.jsonl` or `agent-<id>.meta.json`, any plain id. */
const HELPER_FILE = /^agent-[A-Za-z0-9_-]+\.(?:jsonl|meta\.json)$/u;
/** The most helper files one conversation may carry into a copy: more is a folder that is not Claude's. */
export const MAX_HELPER_FILES = 2000;

export const isHelperFile = (name: string): boolean => HELPER_FILE.test(name);
export const isHelperTranscript = (name: string): boolean => name.endsWith('.jsonl');

const TASK_ID = /<task-id>([A-Za-z0-9_-]+)<\/task-id>/gu;

const asObject = (value: unknown): Json | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Json) : undefined;

/** The helpers a transcript's lines started in the BACKGROUND (a launch answered `async_launched`): they run beyond the turn that started them. */
function backgroundLaunched(records: readonly (Json | undefined)[]): ReadonlySet<string> {
  const launched = new Set<string>();
  for (const record of records) {
    const result = asObject(record?.toolUseResult);
    if (
      result !== undefined &&
      typeof result.agentId === 'string' &&
      (result.isAsync === true || result.status === 'async_launched')
    )
      launched.add(result.agentId);
  }
  return launched;
}

/** The helpers a transcript holds a finished notice for: the harness writes `<task-notification><task-id>ID</task-id>…` when one ends (or is stopped). */
function notified(records: readonly (Json | undefined)[]): ReadonlySet<string> {
  const ended = new Set<string>();
  for (const record of records) {
    if (record === undefined) continue;
    for (const match of JSON.stringify(record).matchAll(TASK_ID)) if (match[1] !== undefined) ended.add(match[1]);
  }
  return ended;
}

/** The background helpers started in these records and not ended in any of them: a helper that still runs (or was cut off). Sorted. */
export function runningHelpers(records: readonly (Json | undefined)[]): readonly string[] {
  const ended = notified(records);
  return [...backgroundLaunched(records)].filter(id => !ended.has(id)).sort();
}
