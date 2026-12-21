import {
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
  digestOf,
  EMPTY_CURSOR,
  encodeCursor,
  isPlainId,
  MAX_DONE,
  MAX_LOST,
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

function fromRows(rows: readonly OpenCodeRow[], cursor: string | undefined): TranslatorOutput {
  const held: RowsCursor = decodeCursor(cursor) ?? EMPTY_CURSOR;
  /** What a row is remembered by: its key AND its time, so a row rewritten later is another row. */
  const rowDigest = (row: OpenCodeRow): string => digestOf(`${keyOf(row)}\0${row.timeUpdated}`);
  const seen = new Set(held.seen);
  const open = new Set(held.open);
  /** The digests of the record ids written, in order. */
  const doneOrder: string[] = [...held.done];
  const done = new Set(doneOrder);
  /** The digests of the open messages given up, in order: a row read again never reopens one, and never says it twice. */
  const lostOrder: string[] = [...held.lost];
  const lost = new Set(lostOrder);
  let skipped = held.skipped;

  // A row already read at the newest time is dropped, unless its message is open: those are read again whole, because a part can
  // become final through its message's row without its own `time_updated` moving.
  const belongsToOpen = (row: OpenCodeRow): boolean =>
    row.table === 'message' ? open.has(row.id) : row.table === 'part' ? open.has(row.messageId) : false;
  const isNew = (row: OpenCodeRow): boolean => !seen.has(rowDigest(row)) && row.timeUpdated >= held.mark;
  const fresh = rows.filter(row => belongsToOpen(row) || !seen.has(rowDigest(row)));

  const mark = rows.reduce((top, row) => Math.max(top, row.timeUpdated), held.mark);
  const atMark: string[] = [
    ...(mark === held.mark ? held.seen : []),
    ...rows.filter(row => row.timeUpdated === mark).map(rowDigest),
  ];
  const nextSeen = [...new Set(atMark)].slice(-MAX_SEEN);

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
  /** Open messages seen this look that are still open, with the time each was created (oldest first, by (created, id)). */
  const stillOpen: { readonly id: string; readonly created: number }[] = [];
  let usage: UsageValue | undefined;
  let usageAt = held.usageAt;
  /** True when this look wrote the record (it was not in `done`). */
  const write = (record: UnifiedRecord): boolean => {
    const key = digestOf(record.recordId);
    if (done.has(key)) return false;
    done.add(key);
    doneOrder.push(key);
    records.push(record);
    return true;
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
      // Every user record written gets its proof. A row read again is written again under its own id and the log answers `duplicate`,
      // and the runtime tells the proof only for a record the log appended: the log knows the answer, this cursor does not.
      if (write(read.record)) proofs.push({ key: row.id, recordId: row.id, via: 'transcript' });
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
    // A message given up is not followed any more: only its ENDED row is read (its parts are final then). Its parts alone say nothing
    // of whether it ended, and a row that has not ended does not reopen it and says nothing (the gap was said when it was given up).
    if (lost.has(digestOf(group.id)) && !(row !== undefined && ended)) continue;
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
      for (const record of made) write(record);
    }
    if (!ended) stillOpen.push({ id: group.id, created: created(group) });
    else if (assistant?.tokens !== undefined && row !== undefined) {
      const usageKey = digestOf(`${group.id}:usage`);
      if (!done.has(usageKey)) {
        done.add(usageKey);
        doneOrder.push(usageKey);
        const finished = assistant.completed ?? assistant.created;
        // The usage register never moves back: a finished message older than the one it last told is not news.
        if (finished >= usageAt) {
          usageAt = finished;
          usage = {
            inputTokens: assistant.tokens.input,
            outputTokens: assistant.tokens.output,
            at: instantFromEpochMs(finished),
          };
        }
      }
    }
  }
  nextOpen.push(
    ...stillOpen
      .sort((a, b) => a.created - b.created || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
      .map(message => message.id),
  );

  // THE OPEN LIST IS FIXED IN SIZE: at most {@link MAX_OPEN} messages, each by a plain id. A message that cannot be kept (its id is not
  // plain, or it is the oldest of more than {@link MAX_OPEN}) is given up, and that is ONE gap, said with this batch only: its digest is
  // kept, so reading its row again neither reopens it nor says it again.
  let gaveUp = false;
  const giveUp = (id: string): void => {
    const key = digestOf(id);
    if (!lost.has(key)) {
      lost.add(key);
      lostOrder.push(key);
    }
    gaveUp = true;
  };
  const kept = nextOpen.filter(id => {
    if (isPlainId(id)) return true;
    giveUp(id);
    return false;
  });
  for (const id of kept.splice(0, Math.max(0, kept.length - MAX_OPEN))) giveUp(id);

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

  const next: RowsCursor = {
    mark,
    seen: nextSeen,
    open: kept,
    done: doneOrder.slice(-MAX_DONE),
    lost: lostOrder.slice(-MAX_LOST),
    usageAt,
    sessionAt: newer === undefined ? held.sessionAt : newer.timeUpdated,
    ...(turn === undefined ? {} : { turn }),
    skipped,
  };
  const gaps: readonly TailGap[] = gaveUp ? [{ reason: 'too-large' }] : [];
  return { records, registers, proofs, gaps, cursor: encodeCursor(next), consumed: rows.length };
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
