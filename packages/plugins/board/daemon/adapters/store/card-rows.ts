/**
 * A task ⇄ its rows in `board.sqlite` (PLAN §2.2). Pure: no database, no clock. The task splits into the `tasks` row
 * (the columns a read filters or orders by, plus `body`: everything but the history as JSON), one `card_events` row per
 * history entry, and the `card_links` rows other cards are looked up by. Joining them again goes through `CardSchema`,
 * so a row that no longer parses is reported (quarantined) and never half-read.
 */
import {
  type CardFacts,
  type LaneCategory,
  CardSchema,
  CLAIM_WAIT_STATE,
  factsOf,
  NO_FACTS,
  type Task,
  isTake,
  type TaskEvent,
  topicKey,
  TOPIC_NAMED_STATE,
  unreadOf,
  workLaneCategory,
  workLaneOfTask,
} from '../../../contract/index.ts';
import { taskVisibility } from '../../lib/board/visibility.ts';
import { storedWork } from './work-rows.ts';
import { livePrs, prHistory } from '../../../contract/pr-selection.ts';
import { type MergeFact, MergeFactSchema } from '../../../contract/work/merge-story.ts';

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
  /** A Work task's stage (the one fact its lane is derived from); `null` for a task with no `work` block. */
  readonly stage: string | null;
  /** The agenda item a TOP task belongs to (`<ferret>/<ask id>`); `null` for a child or a task with none. */
  readonly topic: string | null;
  /** 1 while the task holds an open dispatcher intent or a record of a helper the scheduler launched, else `null` (the reconciler's read, `tasks_intent`). */
  readonly intent: 1 | null;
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
  'stage',
  'topic',
  'intent',
] as const satisfies readonly (keyof CardRow)[];

/** What `localParent` needs to tell a parent on this machine from one on another. */
export type Locality = (machineId: string | undefined) => boolean;

/** Whether a card is out of play: dropped, or in a closed lane. */
const isClosed = (task: Task, category: LaneCategory): boolean => task.dropped !== null || category === 'closed';

/**
 * The `tasks` row. `closedAt` is the instant the card was first seen closed (the caller keeps it across later writes
 * while the card stays closed); this function stamps the card's last event when it has none yet.
 */
export function cardRow(task: Task, local: Locality, closedBefore: string | null = null, onRounds = false): CardRow {
  const { history: _history, facts, work: _work, ...rest } = task;
  const work = storedWork(task);
  const { unfiledOnPurpose } = facts ?? NO_FACTS;
  // A task's lane is derived from its stage and written with it, so the body and the index never disagree.
  const laneId = workLaneOfTask({ work: task.work, assignee: task.assignee, onRounds });
  const laneCategory = workLaneCategory(laneId);
  return {
    id: task.id,
    idk: idKey(task.id),
    project: task.projectId,
    category: laneCategory ?? null,
    lane: laneId,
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
    closed_at: isClosed(task, laneCategory) ? (closedBefore ?? task.dropped?.at ?? instantOf(task)) : null,
    // The facts the body keeps; the rest of them are `card_links` rows (`linkRows`).
    body: JSON.stringify({
      ...rest,
      ...(work === undefined ? {} : { work }),
      laneId,
      facts: { unfiledOnPurpose },
    }),
    stage: task.work?.stage ?? null,
    topic: task.parent === null && task.work?.topic !== undefined ? topicKey(task.work.topic) : null,
    intent:
      task.work !== undefined &&
      ((task.work.intent !== undefined && task.work.intent.outcome === undefined) ||
        (task.work.helpers?.length ?? 0) > 0)
        ? 1
        : null,
  };
}

export const cardParams = (row: CardRow): readonly unknown[] => CARD_COLUMNS.map(column => row[column]);

const whoOf = (event: TaskEvent): string => (event.actor.kind === 'ferret' ? event.actor.ferret : event.actor.kind);

const textOf = (event: TaskEvent): string => {
  const said = 'text' in event ? event.text : 'reason' in event && typeof event.reason === 'string' ? event.reason : '';
  return clipBytes(said, EVENT_TEXT_BYTES);
};

/**
 * Event kinds that can pile up by the thousand on one card: free text (`note`, `clarified`) and the one `field-edited`
 * event `fy task patch` writes per changed field. A list or snapshot read takes a card's other events and only its
 * newest few of these (`card_events.bulk`). No decision reads any of them (see `contract/facts.ts`) but the note by which a ferret
 * says that it has the task: that one is kept with the others, so every read finds it.
 */
const BULK_KINDS: ReadonlySet<string> = new Set(['note', 'clarified', 'field-edited']);
const isBulk = (event: TaskEvent): boolean => BULK_KINDS.has(event.type) && !isTake(event);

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

/** The row a task has while the owner has not read what stands on it: it is found by this, wherever its lane's pages have it. It is no fact, the task's own list is. */
export const UNREAD_LINK = 'unread';

/** One `card_links` row: `(card_id, kind, ref, state, state_at)`. */
export type LinkRow = readonly [string, string, string, string | null, string | null];

/**
 * Every row other cards are looked up by: PRs (with their state), branch, commits, docs, dependencies (`state` =
 * {@link CLAIM_WAIT_STATE} when the daemon wrote it as a claim landed), file claims (`state_at` = when it was claimed) and
 * the waits a ferret released on purpose (`undepended`), and five moments (`asked-at`, `topic-at`, `leave-at`, `merge-at`, `closed-at`: `state_at`, with no `ref`). All facts but one live in these rows.
 */
export function linkRows(task: Task, local: Locality): readonly LinkRow[] {
  const facts = factsOf(task);
  const waits = new Set(facts.claimWaits.filter(wait => local(wait.machineId)).map(wait => wait.id));
  const rows: LinkRow[] = [];
  // A PR kept across a revised spec is two rows of the task but one lookup row: the one under the spec that stands speaks.
  const indexed = new Set<string>();
  for (const pr of [...livePrs(task), ...prHistory(task)]) {
    if (indexed.has(pr.url)) continue;
    indexed.add(pr.url);
    rows.push([task.id, 'pr', pr.url, pr.state, pr.polledAt]);
  }
  if (task.links.branch !== null) rows.push([task.id, 'branch', task.links.branch, null, null]);
  for (const commit of task.links.commits) rows.push([task.id, 'commit', commit, null, null]);
  for (const doc of task.links.docs) rows.push([task.id, 'doc', doc, null, null]);
  for (const dependency of task.dependsOn)
    if (local(dependency.task.machineId))
      rows.push([
        task.id,
        'depends',
        dependency.task.id,
        waits.has(dependency.task.id) ? CLAIM_WAIT_STATE : null,
        null,
      ]);
  for (const path of task.files) rows.push([task.id, 'file', path, null, facts.claims[path] ?? null]);
  const released = new Set(facts.released.filter(ref => local(ref.machineId)).map(ref => ref.id));
  for (const id of released) rows.push([task.id, 'undepended', id, null, null]);
  if (facts.askedAt !== undefined) rows.push([task.id, 'asked-at', '', null, facts.askedAt]);
  if (facts.topicAt !== undefined)
    rows.push([task.id, 'topic-at', '', facts.topicNamed === true ? TOPIC_NAMED_STATE : null, facts.topicAt]);
  if (facts.leaveAt !== undefined) rows.push([task.id, 'leave-at', '', null, facts.leaveAt]);
  if (facts.merge !== undefined) {
    const { at, ...came } = facts.merge;
    rows.push([task.id, 'merge-at', '', JSON.stringify(came), at]);
  }
  if (facts.closedAt !== undefined) rows.push([task.id, 'closed-at', '', null, facts.closedAt]);
  const unread = unreadOf(task);
  if (unread !== undefined) rows.push([task.id, UNREAD_LINK, '', null, unread.since]);
  return rows;
}

/** The `card_links` rows that carry a fact: file claims, released waits, claim-time dependencies and the three moments. */
export interface FactLink {
  readonly kind: string;
  readonly ref: string;
  readonly state: string | null;
  readonly state_at: string | null;
}

/** What a merge came to, as its row holds it. This program alone writes the row. */
const mergeOf = (link: FactLink | undefined): MergeFact | undefined =>
  link === undefined
    ? undefined
    : MergeFactSchema.safeParse({ ...(JSON.parse(link.state ?? '{}') as object), at: link.state_at }).data;

/** The facts the links hold, over the ones the body keeps. */
const factsWith = (body: CardFacts | undefined, links: readonly FactLink[]): CardFacts => {
  const claims: Record<string, string> = {};
  for (const link of links) if (link.kind === 'file' && link.state_at !== null) claims[link.ref] = link.state_at;
  const momentOf = (kind: string): string | undefined => links.find(link => link.kind === kind)?.state_at ?? undefined;
  const askedAt = momentOf('asked-at');
  const topicAt = momentOf('topic-at');
  const leaveAt = momentOf('leave-at');
  const closedAt = momentOf('closed-at');
  const merge = mergeOf(links.find(link => link.kind === 'merge-at'));
  const topicNamed = links.some(link => link.kind === 'topic-at' && link.state === TOPIC_NAMED_STATE);
  return {
    ...(body ?? NO_FACTS),
    claims,
    released: links.filter(link => link.kind === 'undepended').map(link => ({ id: link.ref as Task['id'] })),
    claimWaits: links
      .filter(link => link.kind === 'depends' && link.state === CLAIM_WAIT_STATE)
      .map(link => ({ id: link.ref as Task['id'] })),
    ...(askedAt === undefined ? {} : { askedAt }),
    ...(topicAt === undefined ? {} : { topicAt }),
    ...(topicNamed ? { topicNamed: true as const } : {}),
    ...(leaveAt === undefined ? {} : { leaveAt }),
    ...(merge === undefined ? {} : { merge }),
    ...(closedAt === undefined ? {} : { closedAt }),
  };
};

/**
 * Joins a `tasks` body with the events read for it (a WINDOW of the history: its structural events and its newest few,
 * in `seq` order; never the pile) and the link rows that hold facts, into the task, or says why it cannot.
 */
export function joinTask(
  id: string,
  body: string,
  events: readonly string[],
  links: readonly FactLink[] = [],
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
  return { ok: true, task: { ...task.data, facts: factsWith(task.data.facts, links) } };
}
