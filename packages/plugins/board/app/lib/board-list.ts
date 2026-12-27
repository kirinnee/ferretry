/**
 * THE LIST'S GROUPS: every task the page read, once, under the stage it stands in. Pure values in, pure values out.
 *
 * What waits for the owner (the lane the owner tests in) is the first group and never folded by itself. Every other stage
 * follows in the board's own order and an empty one is not drawn. A stage this build does not know stands under "Other",
 * so a task is never dropped for being unfamiliar: the tasks read are the tasks drawn or folded.
 */

import { type LaneCategory, WORK_LANES } from '../../contract/index.ts';
import type { BoardModel } from './board-model.ts';
import { type BoardGroupOf, type BoardListRow, listRows } from './board-view.ts';

/** Whether a lane of this category is one where the OWNER acts (tries it): the verify lane. */
export const isActionCategory = (category: LaneCategory | null): boolean => category === 'verify';

export const WAITS_FOR_YOU = 'waits';
export const OTHER_STAGE = 'other';
/** Stages whose group starts folded: what is finished is a count, not a page of rows. */
const FOLDED_AT_START: ReadonlySet<string> = new Set(['done']);

/** A lane that has more tasks than were read: "Show more" reads the next page of it. */
export interface ListMore {
  readonly group: BoardGroupOf;
  readonly laneId: string;
}

export interface ListGroup {
  readonly id: string;
  readonly title: string;
  /** The group of what waits for the owner: the stage tag is drawn on its rows, and only there. */
  readonly waits: boolean;
  readonly foldedAtStart: boolean;
  readonly rows: readonly BoardListRow[];
  readonly more: readonly ListMore[];
}

const touchedAt = (row: BoardListRow): string => row.card.task.lastTouchedAt ?? row.card.task.createdAt;

const newestFirst = (left: BoardListRow, right: BoardListRow): number =>
  touchedAt(right).localeCompare(touchedAt(left));

const KNOWN_LANE = new Set(WORK_LANES.map(lane => lane.id as string));

/** The group a row stands in: waits for the owner, its own stage, or "Other". */
const groupIdOf = (row: BoardListRow): string =>
  isActionCategory(row.category) ? WAITS_FOR_YOU : KNOWN_LANE.has(row.laneId) ? row.laneId : OTHER_STAGE;

const titleOf = (id: string, rows: readonly BoardListRow[]): string =>
  id === WAITS_FOR_YOU ? 'Waits for you' : id === OTHER_STAGE ? 'Other' : (rows[0]?.laneName ?? id);

/** Every model's tasks grouped by stage, a task in more than one model drawn once. */
export const listGroups = (models: readonly BoardModel[]): readonly ListGroup[] => {
  const seen = new Set<string>();
  const rows: BoardListRow[] = [];
  const mores = new Map<string, ListMore[]>();
  for (const model of models) {
    for (const row of listRows(model)) {
      if (seen.has(row.card.key)) continue;
      seen.add(row.card.key);
      rows.push(row);
    }
    for (const group of model.groups)
      for (const lane of group.lanes) {
        if (!lane.more) continue;
        const id = isActionCategory(lane.category) ? WAITS_FOR_YOU : KNOWN_LANE.has(lane.id) ? lane.id : OTHER_STAGE;
        mores.set(id, [...(mores.get(id) ?? []), { group, laneId: lane.id }]);
      }
  }
  const byGroup = new Map<string, BoardListRow[]>();
  for (const row of rows) {
    const id = groupIdOf(row);
    byGroup.set(id, [...(byGroup.get(id) ?? []), row]);
  }
  const stageOrder = WORK_LANES.filter(lane => !isActionCategory(lane.category)).map(lane => lane.id as string);
  const order = [WAITS_FOR_YOU, ...stageOrder, OTHER_STAGE];
  return order.flatMap(id => {
    const own = byGroup.get(id);
    if (own === undefined) return [];
    const sorted = [...own].sort(newestFirst);
    return [
      {
        id,
        title: titleOf(id, sorted),
        waits: id === WAITS_FOR_YOU,
        foldedAtStart: FOLDED_AT_START.has(id),
        rows: sorted,
        more: mores.get(id) ?? [],
      },
    ];
  });
};
