/**
 * A task ⇄ its rows in `board.sqlite` (PLAN §2.2). Pure: no database, no clock. The task splits into the `tasks` row
 * (the columns a read filters or orders by, plus `body`: everything but the history as JSON), one `card_events` row per
 * history entry, and the `card_links` rows other cards are looked up by. Joining them again goes through `CardSchema`,
 * so a row that no longer parses is reported (quarantined) and never half-read.
 */
import { type LaneCategory, CardSchema, type Task, type TaskEvent } from '../../../contract/index.ts';
import { taskVisibility } from '../../lib/board/visibility.ts';

/** The most bytes of an event's text kept in its `text` column (the exact event is in `data`). */
const EVENT_TEXT_BYTES = 4096;
/** The most bytes of a card's summary column. */
const SUMMARY_BYTES = 512;
/** `order` of an unordered card: the largest value, so the lane index sorts it last. */
export const UNORDERED = 2_147_483_647;

/** Clips text to at most `bytes` UTF-8 bytes without cutting a character in half. */
export function clipBytes(text: string, bytes: number): string {
  if (Buffer.byteLength(text, 'utf8') <= bytes) return text;
  let end = Math.min(text.length, bytes);
  while (end > 0 && Buffer.byteLength(text.slice(0, end), 'utf8') > bytes) end -= 1;
  // Never end on half of a surrogate pair.
  const last = text.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  return text.slice(0, end);
}

/** The id padded so that text order is board order: `F2` sorts before `F10`, kinds in letter order. */
export const idKey = (id: string): string => `${id.slice(0, 1)}${id.slice(1).padStart(9, '0')}`;

const instantOf = (task: Task): string => task.history.at(-1)?.at ?? task.createdAt;

/** One `tasks` row (the columns, in the order `CARD_COLUMNS` names them). */
export interface CardRow {
  readonly id: string;
  readonly idk: string;
  readonly project: string;
  readonly category: LaneCategory | null;
  readonly lane: string;
  readonly ord_key: number;
  readonly visibility: 'public' | 'private';
  readonly owner: string;
  readonly assignee: string | null;
  /** The ferret doing it: `assignee ?? owner`. A step is archived with it. */
  readonly ferret: string;
  readonly parent: string | null;
  readonly dropped: 0 | 1;
  readonly title: string;
  readonly summary: string;
  readonly created_at: string;
  readonly updated_at: string;
  /** When the card entered a closed lane or was dropped; `null` while it is open. */
  readonly closed_at: string | null;
  readonly body: string;
}

export const CARD_COLUMNS = [
  'id',
  'idk',
  'project',
  'category',
  'lane',
  'ord_key',
  'visibility',
  'owner',
  'assignee',
  'ferret',
  'parent',
  'dropped',
  'title',
  'summary',
  'created_at',
  'updated_at',
  'closed_at',
  'body',
] as const satisfies readonly (keyof CardRow)[];

/** What `localParent` needs to tell a parent on this machine from one on another. */
export type Locality = (machineId: string | undefined) => boolean;

/** Whether a card is out of play: dropped, or in a closed lane. */
const isClosed = (task: Task, category: LaneCategory | undefined): boolean =>
  task.dropped !== null || category === 'closed';

/**
 * The `tasks` row. `closedAt` is the instant the card was first seen closed (the caller keeps it across later writes
 * while the card stays closed); this function stamps the card's last event when it has none yet.
 */
export function cardRow(
  task: Task,
  category: LaneCategory | undefined,
  local: Locality,
  closedBefore: string | null = null,
): CardRow {
  const { history: _history, ...rest } = task;
  return {
    id: task.id,
    idk: idKey(task.id),
    project: task.projectId,
    category: category ?? null,
    lane: task.laneId,
    ord_key: task.order ?? UNORDERED,
    visibility: taskVisibility(task),
    owner: task.owner,
    assignee: task.assignee,
    ferret: task.assignee ?? task.owner,
    parent: task.parent !== null && local(task.parent.machineId) ? task.parent.id : null,
    dropped: task.dropped === null ? 0 : 1,
    title: task.title,
    summary: clipBytes(task.summary, SUMMARY_BYTES),
    created_at: task.createdAt,
    updated_at: instantOf(task),
    closed_at: isClosed(task, category) ? (closedBefore ?? task.dropped?.at ?? instantOf(task)) : null,
    body: JSON.stringify(rest),
  };
}

export const cardParams = (row: CardRow): readonly unknown[] => CARD_COLUMNS.map(column => row[column]);

const whoOf = (event: TaskEvent): string => (event.actor.kind === 'ferret' ? event.actor.ferret : event.actor.kind);

const textOf = (event: TaskEvent): string => {
  const said = 'text' in event ? event.text : 'reason' in event && typeof event.reason === 'string' ? event.reason : '';
  return clipBytes(said, EVENT_TEXT_BYTES);
};

/**
 * Event kinds that carry free text and can pile up by the thousand on one card. A list or snapshot read takes a card's
 * other events and only its newest few of these (`card_events.bulk`).
 */
const BULK_KINDS: ReadonlySet<string> = new Set(['note', 'clarified']);
const isBulk = (event: TaskEvent): boolean => BULK_KINDS.has(event.type);

/** One `card_events` row's parameters: `(card_id, seq, at, who, kind, bulk, text, data)`. */
export const eventParams = (id: string, event: TaskEvent): readonly unknown[] => [
  id,
  event.seq,
  event.at,
  whoOf(event),
  event.type,
  isBulk(event) ? 1 : 0,
  textOf(event),
  JSON.stringify(event),
];

/** One `card_links` row: `(card_id, kind, ref, state, state_at)`. */
export type LinkRow = readonly [string, string, string, string | null, string | null];

/** Every row other cards are looked up by: PRs (with their state), branch, commits, docs, dependencies, file claims. */
export function linkRows(task: Task, local: Locality): readonly LinkRow[] {
  const rows: LinkRow[] = [];
  for (const pr of task.links.prs) rows.push([task.id, 'pr', pr.url, pr.state, pr.polledAt]);
  if (task.links.branch !== null) rows.push([task.id, 'branch', task.links.branch, null, null]);
  for (const commit of task.links.commits) rows.push([task.id, 'commit', commit, null, null]);
  for (const doc of task.links.docs) rows.push([task.id, 'doc', doc, null, null]);
  for (const dependency of task.dependsOn)
    if (local(dependency.task.machineId)) rows.push([task.id, 'depends', dependency.task.id, null, null]);
  for (const path of task.files) rows.push([task.id, 'file', path, null, null]);
  return rows;
}

/**
 * Joins a `tasks` body with the events read for it (a WINDOW of the history: its structural events and its newest few,
 * in `seq` order; never the pile) into the task, or says why it cannot.
 */
export function joinTask(
  id: string,
  body: string,
  events: readonly string[],
): { readonly ok: true; readonly task: Task } | { readonly ok: false; readonly reason: string } {
  let parsed: unknown;
  try {
    parsed = { ...(JSON.parse(body) as object), history: events.map(data => JSON.parse(data) as unknown) };
  } catch {
    return { ok: false, reason: 'the stored task is not valid JSON' };
  }
  const task = CardSchema.safeParse(parsed);
  if (!task.success)
    return { ok: false, reason: clipBytes(task.error.issues[0]?.message ?? 'the task does not parse', 240) };
  if (task.data.id !== id) return { ok: false, reason: 'the stored task names another task' };
  return { ok: true, task: task.data };
}
