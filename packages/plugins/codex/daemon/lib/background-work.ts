import type { BackgroundFact } from '@ferretry/core-ferrets/contract';

/**
 * WHAT RUNS IN THE BACKGROUND OF A CODEX HELPER (`Harness.backgroundWork`), read from what Codex itself shows and writes:
 *
 * - its pane footer names background terminals ("2 background terminals running") = `some`;
 * - its rollout names sub-agents it started (the `spawn_agent` answer and `receiver_thread_ids` of a collab event); each has a
 *   rollout of its own whose LAST of `task_started` / `task_complete` / `turn_aborted` says whether it still works: started
 *   last = `some`, ended last = over (and its own sub-agents are asked the same, to a fixed depth);
 * - anything that cannot be read (the screen, a rollout, a sub-agent's file, an id, a rollout over the size cap, a depth past
 *   the limit, a tool that opens a thread by a means this does not follow) = `unknown`.
 *
 * `some` beats `unknown` beats `none`: only a positive `none` lets a helper be asked. A sub-agent killed without writing its
 * end reads as still running (a declared limit). Pure: the rollouts arrive as text through {@link RolloutReader}.
 */

/** How many levels of sub-agents under the helper are followed; one deeper is `unknown`. */
export const MAX_SUBAGENT_DEPTH = 3;

/** How a rollout's text is fetched: the helper's own, and one sub-agent's by its id (`undefined`: not found, odd, or too large). */
export interface RolloutReader {
  main(): Promise<string | undefined>;
  child(id: string): Promise<string | undefined>;
}

/** The count of background terminals Codex's footer names; 0 when it names none. */
export function footerTerminals(screen: string): number {
  const match = screen.toLowerCase().match(/(\d+)\s+background\s+terminals?\s+running/);
  return match === null ? 0 : Number(match[1]);
}

type Row = Record<string, unknown> & { type: string; payload: Record<string, unknown> };

const object = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;

/** The records of a rollout; a line that is not a record (a half-written last line included) is left out. */
export function rolloutRows(text: string): readonly Row[] {
  const rows: Row[] = [];
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue;
    try {
      const record = object(JSON.parse(line));
      const payload = object(record?.payload);
      if (record !== undefined && typeof record.type === 'string' && payload !== undefined)
        rows.push({ ...record, type: record.type, payload });
    } catch {
      // Not a record: a line being written, or none of ours.
    }
  }
  return rows;
}

const SPAWN = 'spawn_agent';
/** Tools that open a conversation by a means this does not follow to an end: the helper's background is not known. */
const OPENS_THREAD = ['create_thread', 'fork_thread'];

const toolName = (payload: Record<string, unknown>): string | undefined =>
  typeof payload.name === 'string' ? payload.name.split(/[.:]|__/u).at(-1) : undefined;

/** The id a `spawn_agent` answer names (`{"agent_id":"…"}`, as text or as an object), or `undefined`. */
function spawnedId(output: unknown): string | undefined {
  const parsed = typeof output === 'string' ? safeJson(output) : output;
  const holder = object(parsed);
  const inner = typeof holder?.output === 'string' ? object(safeJson(holder.output)) : object(holder?.output);
  const id = holder?.agent_id ?? inner?.agent_id;
  return typeof id === 'string' && id !== '' ? id : undefined;
}

const safeJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

/** The records a compaction carries inside `replacement_history`, as response items. */
const replaced = (row: Row): readonly Row[] =>
  row.type === 'compacted' && Array.isArray(row.payload.replacement_history)
    ? row.payload.replacement_history.flatMap(item => {
        const payload = object(item);
        return payload === undefined ? [] : [{ type: 'response_item', payload } as Row];
      })
    : [];

/** The sub-agents a rollout started, and whether any of what it did with sub-agents could not be read to an id. */
export function subagentsOf(rows: readonly Row[]): { readonly ids: ReadonlySet<string>; readonly unreadable: boolean } {
  const ids = new Set<string>();
  const spawns = new Set<string>();
  const answered = new Set<string>();
  let unreadable = false;
  const visit = (all: readonly Row[]): void => {
    for (const row of all) {
      const payload = row.payload;
      visit(replaced(row));
      if (row.type === 'event_msg' && String(payload.type).startsWith('collab_')) {
        for (const key of ['receiver_thread_ids', 'receiver_thread_id', 'new_thread_id'] as const) {
          const named = payload[key];
          for (const id of Array.isArray(named) ? named : [named]) if (typeof id === 'string' && id !== '') ids.add(id);
        }
      }
      if (row.type !== 'response_item') continue;
      const name = toolName(payload);
      const type = String(payload.type);
      if (name !== undefined && OPENS_THREAD.includes(name)) unreadable = true;
      if (type === 'function_call' && name === SPAWN && typeof payload.call_id === 'string')
        spawns.add(payload.call_id);
      if (type === 'function_call_output' && typeof payload.call_id === 'string' && spawns.has(payload.call_id)) {
        answered.add(payload.call_id);
        const id = spawnedId(payload.output);
        if (id === undefined) unreadable = true;
        else ids.add(id);
      }
    }
  };
  visit(rows);
  // A spawn with no answer yet is a sub-agent being started: its id cannot be known.
  for (const call of spawns) if (!answered.has(call)) unreadable = true;
  return { ids, unreadable };
}

/** What a rollout says of its newest turn: it began and nothing more, it ran to its end, or it was cut off. */
export type LastTurn = 'started' | 'completed' | 'aborted';

/** The last of `task_started` / `task_complete` / `turn_aborted` in these rows, or `undefined` when they hold none. */
export function lastTurnOf(rows: readonly Row[]): LastTurn | undefined {
  for (let at = rows.length - 1; at >= 0; at -= 1) {
    const row = rows[at];
    if (row?.type !== 'event_msg') continue;
    const type = row.payload.type;
    if (type === 'task_started') return 'started';
    if (type === 'task_complete') return 'completed';
    if (type === 'turn_aborted') return 'aborted';
  }
  return undefined;
}

/** What a piece of a rollout says last of a turn, where in the file that stands, and which turn it calls cut off last. */
export interface TurnWords {
  readonly last?: LastTurn;
  /** The byte the last word's line begins at. */
  readonly at: number;
  readonly cut?: string;
}

/** Reads {@link TurnWords} off the bytes of a rollout that begin at `start`; a line that is not a record says nothing. */
export function turnWords(bytes: Uint8Array, start: number): TurnWords {
  const decoder = new TextDecoder();
  let last: LastTurn | undefined;
  let at = start;
  let cut: string | undefined;
  for (let end = bytes.length; end > 0 && (last === undefined || cut === undefined); ) {
    const begin = bytes.lastIndexOf(NEWLINE, end - 1) + 1;
    const line = decoder.decode(bytes.subarray(begin, end));
    end = begin - 1;
    // Most lines are long and name no turn: only one that says the word is parsed.
    if (!TURN_WORD.test(line)) continue;
    const rows = rolloutRows(line);
    const word = lastTurnOf(rows);
    if (word === undefined) continue;
    if (last === undefined) {
      last = word;
      at = start + begin;
    }
    if (word === 'aborted') cut = `${String(rows[0]?.timestamp)} ${String(rows[0]?.payload.turn_id)}`;
  }
  return { ...(last === undefined ? {} : { last }), at, ...(cut === undefined ? {} : { cut }) };
}

const NEWLINE = 0x0a;
const TURN_WORD = /"(?:task_started|task_complete|turn_aborted)"/u;

/** Whether the newest turn of a rollout still runs: started, ended (either way), or `undefined` when it has none. */
export function lastTurnWord(rows: readonly Row[]): 'started' | 'ended' | undefined {
  const last = lastTurnOf(rows);
  return last === undefined || last === 'started' ? last : 'ended';
}

const worst = (a: BackgroundFact, b: BackgroundFact): BackgroundFact =>
  a === 'some' || b === 'some' ? 'some' : a === 'unknown' || b === 'unknown' ? 'unknown' : 'none';

async function walk(text: string, read: RolloutReader, depth: number): Promise<BackgroundFact> {
  const { ids, unreadable } = subagentsOf(rolloutRows(text));
  let fact: BackgroundFact = unreadable ? 'unknown' : 'none';
  for (const id of ids) {
    if (depth >= MAX_SUBAGENT_DEPTH) {
      fact = worst(fact, 'unknown');
      continue;
    }
    const child = await read.child(id).catch(() => undefined);
    if (child === undefined) {
      fact = worst(fact, 'unknown');
      continue;
    }
    const word = lastTurnWord(rolloutRows(child));
    if (word === undefined) fact = worst(fact, 'unknown');
    else if (word === 'started') fact = 'some';
    else fact = worst(fact, await walk(child, read, depth + 1));
    if (fact === 'some') return fact;
  }
  return fact;
}

/** The whole answer: the footer, then the helper's rollout and every sub-agent under it. */
export async function codexBackground(input: {
  readonly screen: string | undefined;
  readonly read: RolloutReader | undefined;
}): Promise<BackgroundFact> {
  if (input.screen === undefined) return 'unknown';
  if (footerTerminals(input.screen) > 0) return 'some';
  const main = input.read === undefined ? undefined : await input.read.main().catch(() => undefined);
  if (input.read === undefined || main === undefined) return 'unknown';
  return await walk(main, input.read, 0);
}
