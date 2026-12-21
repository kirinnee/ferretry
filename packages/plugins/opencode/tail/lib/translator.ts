import {
  TRANSLATOR_CURSOR_MAX,
  type RegisterOp,
  type SendProof,
  type TailGap,
  type Translator,
  type TranslatorOutput,
  type UnifiedRecord,
  type UsageValue,
} from '@ferretry/core-ferrets/contract';
import { instantFromEpochMs } from '@ferretry/std';
import { assistantOf, isIgnoredPart, partRecords, userRecords, type Assistant } from './entry.ts';
import {
  decodeCursor,
  EMPTY_CURSOR,
  encodeCursor,
  MAX_DONE,
  MAX_NAME,
  MAX_OPEN,
  MAX_SEEN,
  type RowsCursor,
} from './cursor.ts';
import type { MessageRow, OpenCodeRow, PartRow, SessionRow } from './rows.ts';

const OPENCODE_HARNESS = 'opencode';

/** The row's identity for the "already read at the newest time" list. */
const keyOf = (row: OpenCodeRow): string =>
  row.table === 'message' ? `m|${row.id}` : row.table === 'part' ? `p|${row.messageId}|${row.ordinal}` : 's';

/** A group of rows of one message: the row itself (when it came) and its parts by ordinal. */
interface Group {
  readonly id: string;
  row?: MessageRow;
  readonly parts: Map<number, PartRow>;
}

/** The newest row per key: a row seen twice in one batch is one row, the later `time_updated` wins (a tie, the later in the batch). */
function newest<T extends OpenCodeRow>(rows: readonly T[]): readonly T[] {
  const latest = new Map<string, T>();
  for (const row of rows) {
    const held = latest.get(keyOf(row));
    if (held === undefined || row.timeUpdated >= held.timeUpdated) latest.set(keyOf(row), row);
  }
  return [...latest.values()];
}

/** The turn from the session row: at work from `time_busy` until a `time_idle` that is not older than it. */
function turnOf(
  row: SessionRow,
): { readonly state: 'working' | 'idle'; readonly key: 'i' | number; readonly since: number } | undefined {
  if (row.timeBusy === null) return undefined;
  const over = row.timeIdle !== null && row.timeIdle >= row.timeBusy;
  return over
    ? { state: 'idle', key: 'i', since: row.timeIdle as number }
    : { state: 'working', key: row.timeBusy, since: row.timeBusy };
}

/**
 * The cursor within what the runtime keeps ({@link TRANSLATOR_CURSOR_MAX}), measured on the string that is returned. Ids can be long
 * (400 characters each, and JSON escapes weigh up to six times that), so the lists, not a count, bound it. Detail goes in the order it
 * costs least: the oldest record ids of `done` (their time is kept in `floor`, and a record id is idempotent in the log), then the
 * oldest of `seen` (the rows of the newest millisecond come again and are written again under their own ids), and only last the oldest
 * OPEN messages, which cannot be read again by key: that is the one loss, and `openLost` says how many so the caller says it once.
 * The position (`mark`, the registers' times, the turn) is never dropped, so the scan always goes on.
 */
function bounded(cursor: RowsCursor): { readonly cursor: string; readonly openLost: number } {
  // An id the decoder would refuse is never written: a cursor that cannot be read back restarts the reader from nothing, for ever.
  const fits = (id: string): boolean => id.length <= MAX_NAME;
  const readable = cursor.done.filter(([id]) => fits(id));
  let held: RowsCursor = {
    ...cursor,
    seen: cursor.seen.filter(([id]) => fits(id)),
    open: cursor.open.filter(fits),
    done: readable,
    floor: cursor.done.filter(([id]) => !fits(id)).reduce((top, [, at]) => Math.max(top, at), cursor.floor),
  };
  let openLost = cursor.open.length - held.open.length;
  let text = encodeCursor(held);
  while (text.length > TRANSLATOR_CURSOR_MAX) {
    if (held.done.length > 0) {
      const [[, at]] = held.done as [readonly [string, number]];
      held = { ...held, done: held.done.slice(1), floor: Math.max(held.floor, at) };
    } else if (held.seen.length > 0) held = { ...held, seen: held.seen.slice(1) };
    else if (held.open.length > 0) {
      held = { ...held, open: held.open.slice(1) };
      openLost += 1;
    } else break;
    text = encodeCursor(held);
  }
  return { cursor: text, openLost };
}

function fromRows(rows: readonly OpenCodeRow[], cursor: string | undefined): TranslatorOutput {
  const held: RowsCursor = decodeCursor(cursor) ?? EMPTY_CURSOR;
  const seen = new Map(held.seen);
  const open = new Set(held.open);
  /** The record ids written, in order, with the time of the row each came from. */
  const doneOrder: [string, number][] = held.done.map(([id, at]) => [id, at]);
  const done = new Set(doneOrder.map(([id]) => id));
  let skipped = held.skipped;

  // A row already read at the newest time is dropped, unless its message is open: those are read again whole, because a part can
  // become final through its message's row without its own `time_updated` moving.
  const belongsToOpen = (row: OpenCodeRow): boolean =>
    row.table === 'message' ? open.has(row.id) : row.table === 'part' ? open.has(row.messageId) : false;
  const isNew = (row: OpenCodeRow): boolean => seen.get(keyOf(row)) !== row.timeUpdated && row.timeUpdated >= held.mark;
  const fresh = rows.filter(row => belongsToOpen(row) || seen.get(keyOf(row)) !== row.timeUpdated);

  const mark = rows.reduce((top, row) => Math.max(top, row.timeUpdated), held.mark);
  const atMark: [string, number][] = [
    ...(mark === held.mark ? held.seen.map(([key, time]) => [key, time] as [string, number]) : []),
    ...rows.filter(row => row.timeUpdated === mark).map(row => [keyOf(row), row.timeUpdated] as [string, number]),
  ];
  const nextSeen = [...new Map(atMark).entries()].slice(-MAX_SEEN);

  const groups = new Map<string, Group>();
  const groupOf = (id: string): Group => {
    const found = groups.get(id);
    if (found !== undefined) return found;
    const made: Group = { id, parts: new Map() };
    groups.set(id, made);
    return made;
  };
  let session: SessionRow | undefined;
  for (const row of newest(fresh)) {
    if (row.table === 'session')
      session = session === undefined || row.timeUpdated >= session.timeUpdated ? row : session;
    else if (row.table === 'message') groupOf(row.id).row = row;
    else groupOf(row.messageId).parts.set(row.ordinal, row);
  }

  const records: UnifiedRecord[] = [];
  const proofs: SendProof[] = [];
  const nextOpen: string[] = held.open.filter(id => !groups.has(id));
  let usage: UsageValue | undefined;
  let usageAt = held.usageAt;
  const write = (record: UnifiedRecord, at: number): void => {
    if (done.has(record.recordId)) return;
    done.add(record.recordId);
    doneOrder.push([record.recordId, at]);
    records.push(record);
  };

  // Oldest first: a message by its own creation time, a part-only group (its row ended earlier) by its first part's time.
  const created = (group: Group): number => {
    if (group.row !== undefined) {
      const data = group.row.data as { time?: { created?: unknown } } | null;
      const at = data?.time?.created;
      if (typeof at === 'number') return at;
    }
    return Math.min(group.row?.timeUpdated ?? Infinity, ...[...group.parts.values()].map(part => part.timeUpdated));
  };
  for (const group of [...groups.values()].sort((a, b) => created(a) - created(b))) {
    const { row } = group;
    if (row?.type === 'user') {
      const read = userRecords(row.id, row.data);
      if (read === undefined) {
        if (isNew(row)) skipped += 1;
        continue;
      }
      // A proof is given once: by the id, and by the floor when the id has left `done` (an overlap read of a row long since proved).
      if (!done.has(read.record.recordId) && row.timeUpdated > held.floor)
        proofs.push({ key: row.id, recordId: row.id, via: 'transcript' });
      write(read.record, row.timeUpdated);
      continue;
    }
    // A turn's end (`idle`) carries the outcome the session row says too; an error has no record kind yet (a declared gap).
    if (row?.type === 'idle') continue;
    if (row !== undefined && row.type !== 'assistant') {
      if (isNew(row)) skipped += 1;
      continue;
    }
    let assistant: Assistant | undefined;
    if (row !== undefined) {
      assistant = assistantOf(row.data);
      if (assistant === undefined) {
        if (isNew(row)) skipped += 1;
        continue;
      }
    }
    // A message whose row did not come and is not open ended earlier: its parts are final.
    const ended = assistant === undefined ? true : assistant.ended;
    const at = instantFromEpochMs(
      assistant?.created ?? Math.min(...[...group.parts.values()].map(part => part.timeUpdated)),
    );
    const last = Math.max(-1, ...group.parts.keys());
    for (const part of [...group.parts.values()].sort((a, b) => a.ordinal - b.ordinal)) {
      if (isIgnoredPart(part.type)) continue;
      const made = partRecords(group.id, part, { ended, laterPart: part.ordinal < last, at });
      if (made === undefined) {
        if (isNew(part)) skipped += 1;
        continue;
      }
      for (const record of made) write(record, part.timeUpdated);
    }
    if (!ended) nextOpen.push(group.id);
    else if (assistant?.tokens !== undefined && !done.has(`${group.id}:usage`) && row !== undefined) {
      done.add(`${group.id}:usage`);
      doneOrder.push([`${group.id}:usage`, row.timeUpdated]);
      const finished = assistant.completed ?? assistant.created;
      // The usage register never moves back: a finished message older than the one it last told (or at or below the floor) is not news.
      if (row.timeUpdated > held.floor && finished >= usageAt) {
        usageAt = finished;
        usage = {
          inputTokens: assistant.tokens.input,
          outputTokens: assistant.tokens.output,
          at: instantFromEpochMs(finished),
        };
      }
    }
  }

  const registers: RegisterOp[] = [];
  let turn = held.turn;
  // The turn never goes back either: a session row older than the one last applied says nothing new.
  const newer = session !== undefined && session.timeUpdated >= held.sessionAt ? session : undefined;
  const now = newer === undefined ? undefined : turnOf(newer);
  if (now !== undefined && now.key !== held.turn) {
    turn = now.key;
    registers.push({
      register: 'turn',
      value: {
        state: now.state,
        ...(now.state === 'working' ? { turnId: String(now.key) } : {}),
        since: instantFromEpochMs(now.since),
      },
    });
  }
  if (usage !== undefined) registers.push({ register: 'usage', value: usage });

  // The ids that leave `done` leave a floor behind: the newest time of the rows they came from.
  const kept = doneOrder.slice(-MAX_DONE);
  const floor = doneOrder
    .slice(0, doneOrder.length - kept.length)
    .reduce((top, [, at]) => Math.max(top, at), held.floor);

  const fitted = bounded({
    mark,
    seen: nextSeen,
    open: nextOpen.slice(-MAX_OPEN),
    done: kept,
    floor,
    usageAt,
    sessionAt: newer === undefined ? held.sessionAt : newer.timeUpdated,
    ...(turn === undefined ? {} : { turn }),
    skipped,
  });
  // An open message that had to be forgotten is a message whose end will not be seen: ONE gap, said with the batch that forgot it.
  const gaps: readonly TailGap[] = fitted.openLost > 0 ? [{ reason: 'too-large' }] : [];
  return { records, registers, proofs, gaps, cursor: fitted.cursor, consumed: rows.length };
}

/**
 * The translator for OpenCode: the rows of its own session database that changed (`session_message`, `session_part`,
 * `session_v2`, named columns only; the Tail host's reader selects them). It yields the person's words (and the proof of the
 * send: the user row's own id), finished replies, tool calls and results, the `turn` register (from `time_busy` / `time_idle`) and
 * `usage`.
 *
 * A row is REWRITTEN in place and its `seq` never moves, and the text of a reply is written to the database ONCE, whole, at the end
 * of its stream. So each part is written as a record at the moment it is final, with its own id, and never changes after it:
 * a user row at once; a call when its input is parsed (`running`); a result when it is `completed` or `error`; a text when it is
 * non-empty and its row has ended or a later part exists. An assistant row that has not ended is kept OPEN in the cursor, and the
 * reader reads it and all its parts by key until it ends. Records are written once (their ids are remembered, bounded), and the Tail
 * log keeps the FIRST content of an id.
 *
 * What it does NOT do: no `partial` (the database holds no live text), no `approvals` (an interactive permission is not measured: a
 * headless run answers a refusal as a tool error), and no error record (there is no kind for it yet: a failed try, a failed turn
 * and a retry write nothing). The model's reasoning is never read.
 *
 * Pure and incremental: no I/O, no clock, no masking (the runtime masks once, after this). The cursor is a position and a count
 * only. It reads nothing from a transcript or a pane: the pane footer is not needed for the turn.
 */
export function createOpenCodeTranslator(): Translator<OpenCodeRow> {
  return {
    harness: OPENCODE_HARNESS,
    translate: ({ input, cursor }) => {
      switch (input.source) {
        case 'protocol':
          return fromRows(input.events, cursor);
        case 'transcript':
        case 'pane':
          return { records: [], registers: [], proofs: [], gaps: [], cursor: cursor ?? '', consumed: 0 };
      }
    },
  };
}
