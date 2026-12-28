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

/** The time of a record (its own `timestamp`), or nothing when it has none or cannot be read. */
function timeOf(record: Json | undefined): number | undefined {
  const stamp = record?.timestamp;
  if (typeof stamp !== 'string') return undefined;
  const ms = Date.parse(stamp);
  return Number.isNaN(ms) ? undefined : ms;
}

/** Where a start or a notice stands: its file, its place in that file, and its own time when it has one. */
interface Mark {
  readonly file: number;
  readonly place: number;
  readonly ms: number | undefined;
}

/**
 * Whether a notice ENDS a start. The record's own time decides when both have one and they differ. With the same time, or a time that is
 * missing or unreadable on one of them: inside ONE file the place decides (a notice in the same record or later ends it); across two
 * files the notice ends it, so a helper whose start stands in one file and its notice in another is never held for ever.
 */
const ends = (notice: Mark, start: Mark): boolean => {
  if (notice.ms !== undefined && start.ms !== undefined && notice.ms !== start.ms) return notice.ms > start.ms;
  return notice.file === start.file ? notice.place >= start.place : true;
};

/**
 * The helpers that run now, or were cut off without a notice. `files` is the main conversation's records and then each helper
 * transcript's, each in its own order. A start (a launch answered `async_launched`, or a finished helper spoken to again) runs until a
 * finished notice ENDS it (see `ends`): the newest word per helper counts, by the records' own times, never by which file was read first.
 * Sorted.
 */
export function runningHelpers(files: readonly (readonly (Json | undefined)[])[]): readonly string[] {
  const starts = new Map<string, Mark[]>();
  const notices = new Map<string, Mark[]>();
  const add = (into: Map<string, Mark[]>, id: string, mark: Mark): void => {
    into.set(id, [...(into.get(id) ?? []), mark]);
  };
  files.forEach((records, file) => {
    records.forEach((record, place) => {
      const mark: Mark = { file, place, ms: timeOf(record) };
      for (const id of started(record)) add(starts, id, mark);
      for (const id of ended(record)) add(notices, id, mark);
    });
  });
  return [...starts]
    .filter(([id, marks]) => marks.some(start => !(notices.get(id) ?? []).some(notice => ends(notice, start))))
    .map(([id]) => id)
    .sort();
}
