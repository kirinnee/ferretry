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

/**
 * The helpers a record STARTS to run: a launch answered `async_launched` (it runs beyond the turn that started it), and a finished
 * helper spoken to AGAIN (the result of the message that wakes it holds `resumedAgentId`, or `revivedAgentId`: measured, the same id runs a
 * second time and writes its finished notice again at its end).
 */
function started(record: Json | undefined): readonly string[] {
  const result = asObject(record?.toolUseResult);
  if (result === undefined) return [];
  const ids: string[] = [];
  if (typeof result.agentId === 'string' && (result.isAsync === true || result.status === 'async_launched'))
    ids.push(result.agentId);
  for (const key of ['resumedAgentId', 'revivedAgentId'] as const) {
    const id = result[key];
    if (typeof id === 'string') ids.push(id);
  }
  return ids;
}

/** The helpers a record holds a finished notice for: the harness writes `<task-notification><task-id>ID</task-id>…` when one ends (or is stopped). */
function ended(record: Json | undefined): readonly string[] {
  if (record === undefined) return [];
  return [...JSON.stringify(record).matchAll(TASK_ID)].flatMap(match => (match[1] === undefined ? [] : [match[1]]));
}

/**
 * The helpers that run now, or were cut off without a notice. The records are read IN ORDER and each id keeps its LAST word: a start
 * (launch or spoken to again) makes it run, a finished notice ends it, so a helper finished once and spoken to again runs until its
 * second notice. A notice is read after the starts of the same record. Sorted.
 */
export function runningHelpers(records: readonly (Json | undefined)[]): readonly string[] {
  const running = new Set<string>();
  for (const record of records) {
    for (const id of started(record)) running.add(id);
    for (const id of ended(record)) running.delete(id);
  }
  return [...running].sort();
}
