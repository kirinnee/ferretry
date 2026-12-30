/**
 * THE TABLE'S ROWS AND ITS THREE CHOICES (whose, which type, which status). The owner, 28 Dec 2026: "we can just look at all the current task the
 * intent converts into ... that should all be of its own line". So a line is one task that goes on, what waits for the owner first. Pure, but for
 * the choices: SOLE OWNER of the `fy-board-table-v1` browser-storage key, this device's own and kept until they are changed.
 */
import {
  type CardStage,
  type TaskView,
  UNBUILT_ENDS,
  WORK_KINDS,
  type WorkKind,
  type WorkLaneId,
  workLaneName,
} from '../../contract/index.ts';
import { taskAsker } from './board-human.ts';
import { browserStorage, type FoldStorage } from './board-list-folds.ts';
import type { BoardModel } from './board-model.ts';
import { type BoardListRow, listRows } from './board-view.ts';
import { categoryOfWorkLane, STAGE_LABEL } from './board-work-lanes.ts';
import { designStillWaits, goesOnWords } from './discovery-links.ts';

export const NEEDS_YOU = 'Needs you';
export const DONE = workLaneName('done');

/** The lanes from what is furthest at work to what lies; the order of the lines after what needs the owner. */
const ORDER: readonly WorkLaneId[] = [
  'doing',
  'discovery',
  'spec',
  'ready',
  'new',
  'proving',
  'built',
  'parked',
  'done',
];

/** Every status a line can be filtered by: all of them, always, so that a choice is never missing because nothing of it was read. */
export const TABLE_STATUSES: readonly string[] = [NEEDS_YOU, ...ORDER.map(workLaneName)];

/** What a line says of a task beside its name. */
export interface TaskSaid {
  readonly kind: WorkKind;
  /** What the Status filter compares. */
  readonly status: string;
  /** What stands on the line: the status, but among the finished ones where the work goes on, and one that ended without being built. */
  readonly words: string;
}

export interface TableRow extends TaskSaid {
  readonly row: BoardListRow;
}

/**
 * What a person asked for: a task of its own, not a step a ferret made under one. A daemon that does not say who asked hides nothing.
 */
const askedByMe = (task: TaskView): boolean => task.parent === null && taskAsker(task) !== 'agent';

/**
 * An open question on it waits for the owner (the daemon's own badge). A task in Proving asks nobody for anything: its proof is a watch or a stage
 * run that goes by itself.
 */
const needsYou = (task: TaskView): boolean =>
  task.dropped === null && categoryOfWorkLane(task.lane) !== 'closed' && task.badges.includes('needs-you');

/** A Discovery that is looked at says Doing: its lane has the name of its type. */
const laneOf = (task: TaskView): WorkLaneId =>
  task.lane === 'discovery' && task.work.kind === 'find-out' ? 'doing' : task.lane;

/** "Failed", "Superseded": how a task ended that was not built, written as the other statuses are. */
const ended = (stage: CardStage): string => STAGE_LABEL[stage].replace(/^./u, first => first.toUpperCase());

/** THE ONE RULE for the type and the status of a task on a line: the Table's, and a task's line anywhere else. */
export const taskSaid = (task: TaskView): TaskSaid => {
  const { kind, stage } = task.work;
  if (needsYou(task)) return { kind, status: NEEDS_YOU, words: NEEDS_YOU };
  const status = workLaneName(laneOf(task));
  return { kind, status, words: UNBUILT_ENDS.has(stage) ? ended(stage) : (goesOnWords(task) ?? status) };
};

const tableRow = (row: BoardListRow): TableRow => ({ row, ...taskSaid(row.card.task) });

export interface TableChoices {
  /** "Asked by me", or all. */
  readonly mine: boolean;
  readonly kind: WorkKind | null;
  readonly status: string | null;
}
const NO_CHOICES: TableChoices = { mine: true, kind: null, status: null };

const rank = (task: TaskView): number =>
  needsYou(task) || designStillWaits(task) ? -1 : ORDER.indexOf(laneOf(task));

const touchedAt = (task: TaskView): string => task.lastTouchedAt ?? task.createdAt;

/** THE ONE ORDER of the lines: what needs the owner, then by status, the newest touched first. */
export const inTableOrder = (one: TaskView, other: TaskView): number =>
  rank(one) - rank(other) || touchedAt(other).localeCompare(touchedAt(one));

/**
 * The lines, each task once, in the one order. "Asked by me" keeps whatever waits for the owner, a
 * ferret's own step too: a question to them is never hidden.
 */
export const tableRows = (models: readonly BoardModel[], choices: TableChoices): readonly TableRow[] => {
  const once = new Map(models.flatMap(listRows).map(row => [row.card.key, tableRow(row)] as const));
  return [...once.values()]
    .filter(
      each =>
        (!choices.mine || each.status === NEEDS_YOU || askedByMe(each.row.card.task)) &&
        (choices.kind === null || each.kind === choices.kind) &&
        (choices.status === null || each.status === choices.status),
    )
    .sort((one, other) => inTableOrder(one.row.card.task, other.row.card.task));
};

/** How many that need the owner the type and the status chosen leave out: a choice that is kept must not hide a new question. */
export const needsYouLeftOut = (models: readonly BoardModel[], choices: TableChoices): number => {
  const all = tableRows(models, { ...NO_CHOICES, status: NEEDS_YOU }).length;
  return all - tableRows(models, choices).filter(each => each.status === NEEDS_YOU).length;
};

export const TABLE_CHOICES_KEY = 'fy-board-table-v1';

/** Whatever is not one of the known words is not chosen. */
const parse = (raw: string | null | undefined): TableChoices => {
  if (raw === null || raw === undefined) return NO_CHOICES;
  try {
    const read = JSON.parse(raw) as Partial<Record<keyof TableChoices, unknown>> | null;
    return {
      mine: read?.mine !== false,
      kind: WORK_KINDS.find(kind => kind === read?.kind) ?? null,
      status: TABLE_STATUSES.find(status => status === read?.status) ?? null,
    };
  } catch {
    return NO_CHOICES;
  }
};

/** What this device chose last. */
export const readTableChoices = (storage: FoldStorage | undefined = browserStorage()): TableChoices => {
  try {
    return parse(storage?.getItem(TABLE_CHOICES_KEY));
  } catch {
    return NO_CHOICES;
  }
};

export const keepTableChoices = (choices: TableChoices, storage: FoldStorage | undefined = browserStorage()): void => {
  try {
    storage?.setItem(TABLE_CHOICES_KEY, JSON.stringify(choices));
  } catch {
    // Storage denied (private mode, quota): the choice still holds while the page stands.
  }
};
