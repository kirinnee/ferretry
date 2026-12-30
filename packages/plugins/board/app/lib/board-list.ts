/**
 * THE LIST'S GROUPS: every task the page read, once, under the stage it stands in. Pure values in, pure values out.
 *
 * What waits for the owner (the lane the owner tests in, or a task with an open question for the owner) is the first group and
 * never folded by itself. Every other stage follows in the board's own order and an empty one is not drawn. A stage's number is
 * what it HOLDS (read and still to read), so the tasks read are the tasks drawn or folded and none is left out for being unread.
 */

import { type LaneCategory, WORK_LANES, workLaneName } from '../../contract/index.ts';
import type { BoardModel } from './board-model.ts';
import { type BoardGroupOf, type BoardListRow, listRows } from './board-view.ts';
import { doneAndAsks } from './discovery-links.ts';

/** Whether a lane of this category is one where the OWNER acts (tries it): the verify lane. */
const isActionCategory = (category: LaneCategory | null): boolean => category === 'verify';

const WAITS_FOR_YOU = 'waits';
/** Stages whose group starts folded: what is finished is a count, not a page of rows. */
const FOLDED_AT_START: ReadonlySet<string> = new Set(['done']);

/** A lane that has more tasks than were read: "Show more" reads the next page of it. */
interface ListMore {
  readonly group: BoardGroupOf;
  readonly laneId: string;
}

export interface ListGroup {
  readonly id: string;
  readonly title: string;
  /** The group of what waits for the owner: the stage tag is drawn on its rows, and only there. */
  readonly waits: boolean;
  readonly foldedAtStart: boolean;
  /** Only the group that waits for the owner: an open stage still has a page to read, so a waiting task may be on it, and the number is not the whole. */
  readonly incomplete: boolean;
  /** How many tasks the stage holds: what was read AND what is still to read, under the same filters. The head says this number. */
  readonly total: number;
  /** The tasks read so far. */
  readonly rows: readonly BoardListRow[];
  readonly more: readonly ListMore[];
}

const touchedAt = (row: BoardListRow): string => row.card.task.lastTouchedAt ?? row.card.task.createdAt;

const newestFirst = (left: BoardListRow, right: BoardListRow): number =>
  touchedAt(right).localeCompare(touchedAt(left));

/**
 * Whether a task waits for the owner: it stands in the lane the owner tests in, or an open ask on it waits for the owner (the daemon's own
 * `needs-you` badge: the one rule, never a second). A finished task does only when it is done and its design or a question on it is still open.
 */
const waitsForOwner = (row: BoardListRow): boolean =>
  isActionCategory(row.category) ||
  doneAndAsks(row.card.task) ||
  (row.category !== 'closed' && row.card.task.badges.includes('needs-you') && row.card.task.dropped === null);

/** The group a row stands in: waits for the owner (once, not in its stage as well), or its own stage. (A stage this build does not know never gets here: the model holds such a task back and the page names it.) */
const groupIdOf = (row: BoardListRow): string => (waitsForOwner(row) ? WAITS_FOR_YOU : row.laneId);

const titleOf = (id: string): string => (id === WAITS_FOR_YOU ? 'Waits for you' : workLaneName(id));

/** Every model's tasks grouped by stage, a task in more than one model drawn once. */
export const listGroups = (models: readonly BoardModel[]): readonly ListGroup[] => {
  const seen = new Set<string>();
  const rows: BoardListRow[] = [];
  const mores = new Map<string, ListMore[]>();
  // A stage whose count the app does not know: its number is only what was read, so it is drawn "N+", never as a true number.
  const unknown = new Set<string>();
  // What each lane of each board holds, once: the open and the closed read are different lanes, but a lane read twice counts once.
  const laneTotals = new Map<string, { readonly id: string; readonly total: number }>();
  for (const model of models) {
    for (const row of listRows(model)) {
      if (seen.has(row.card.key)) continue;
      seen.add(row.card.key);
      rows.push(row);
    }
    for (const group of model.groups)
      for (const lane of group.lanes) {
        const id = isActionCategory(lane.category) ? WAITS_FOR_YOU : lane.id;
        const key = `${group.key}/${lane.id}`;
        const kept = laneTotals.get(key);
        laneTotals.set(key, { id, total: Math.max(kept?.total ?? 0, lane.total, lane.cards.length) });
        if (lane.more) mores.set(id, [...(mores.get(id) ?? []), { group, laneId: lane.id }]);
        if (lane.countUnknown === true) unknown.add(id);
      }
  }
  const byGroup = new Map<string, BoardListRow[]>();
  for (const row of rows) {
    const id = groupIdOf(row);
    byGroup.set(id, [...(byGroup.get(id) ?? []), row]);
  }
  const stageOrder = WORK_LANES.filter(lane => !isActionCategory(lane.category)).map(lane => lane.id as string);
  const totals = new Map<string, number>();
  for (const { id, total } of laneTotals.values()) totals.set(id, (totals.get(id) ?? 0) + total);
  // A task that waits for the owner stands once, in Waits for you: its stage's number is the lane's less the waiting ones that were read.
  // (One that waits and is not read yet still counts under its stage until a page reads it.)
  for (const row of rows) {
    if (!waitsForOwner(row) || isActionCategory(row.category)) continue;
    totals.set(WAITS_FOR_YOU, (totals.get(WAITS_FOR_YOU) ?? 0) + 1);
    totals.set(row.laneId, (totals.get(row.laneId) ?? 0) - 1);
  }
  // A finished task that waits is on the first page of its lane or asks in Asks, so only a further page of an open stage is said to hold one that is not here yet.
  const moreOpen = models.some(model =>
    model.groups.some(group => group.lanes.some(lane => lane.more && lane.category !== 'closed')),
  );
  const order = [WAITS_FOR_YOU, ...stageOrder];
  return order.flatMap(id => {
    const own = byGroup.get(id) ?? [];
    const total = Math.max(totals.get(id) ?? 0, own.length);
    // A stage that holds tasks is drawn even when none of them is read yet: the head says how many, and "Show more" reads them.
    if (total === 0) return [];
    const sorted = [...own].sort(newestFirst);
    return [
      {
        id,
        title: titleOf(id),
        waits: id === WAITS_FOR_YOU,
        foldedAtStart: FOLDED_AT_START.has(id),
        incomplete: (id === WAITS_FOR_YOU && moreOpen) || unknown.has(id),
        total,
        rows: sorted,
        more: mores.get(id) ?? [],
      },
    ];
  });
};
