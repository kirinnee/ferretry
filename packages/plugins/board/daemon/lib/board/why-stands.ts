/**
 * WHY A TASK STANDS (docs/board.md "Why a task stands"): is somebody on it, or does it wait for something? The ONE place this is
 * decided. The activity state asks it, and so, through the state, does everybody who would tell somebody that nothing happens. A task
 * with a reason is never `stale` and never `orphaned`, and its card says the reason in one plain line, with no id in it.
 *
 * The first reason that is true is the answer; none is what "stuck" means.
 *
 * Pure: the task, the board, the ferrets, the open asks and what a lead was told arrive through the arguments.
 */
import { waitsInLine } from '@ferretry/core-ferrets/contract';
import {
  heldByWorld,
  isOwnerBlock,
  openNonCardBlocks,
  SNOOZED_KIND,
  type StandsFor,
  type StandsWhy,
  type Task,
} from '../../../contract/index.ts';
import { livePrs } from '../../../contract/pr-selection.ts';
import { waitsForRoom, waitsForSlot } from '../work/slot-wait.ts';
import type { FerretLiveness } from './activity.ts';
import { blockedBy, danglingBy } from './graph.ts';
import type { ActivityInputs, LeadToldReader } from './ports.ts';

/** How long a ferret that works on something else keeps its other tasks silent: a forgotten one is not silent for ever. */
const BUSY_LIMIT_MS = 24 * 60 * 60_000;

/** What was last looked at longer ago than this says nothing about now: nobody looks at it any more. */
const LOOKED_AT_MS = 60 * 60_000;

/** What the question is asked with. */
export interface StandsQuestion {
  readonly task: Task;
  readonly inputs: Pick<ActivityInputs, 'index' | 'asks'>;
  /** The ferret it is for, when this machine can read it, and whether that one is at work now. */
  readonly ferret: FerretLiveness | undefined;
  readonly atWork: boolean;
  /** It is being worked, and no ferret of it lives, nor one above or below. */
  readonly nobodyLives: boolean;
  /** The ferrets whose focus this task is. */
  readonly focused: readonly FerretLiveness[];
  /** When the task was last touched, and how long it may rest (`null`: for ever). */
  readonly touchedAtMs: number;
  readonly staleAfterMs: number | null;
  readonly nowMs: number;
  /** What the lead of a task was told, by whoever told it. */
  readonly told?: LeadToldReader;
}

const reason = (why: StandsWhy, line: string): StandsFor => ({ why, line });

const ms = (at: string | undefined): number => (at === undefined ? Number.NaN : Date.parse(at));

/** The project has no free place: the task goes on by itself when there is one. */
const waitsForProject = ({ task }: StandsQuestion): StandsFor | undefined =>
  waitsForSlot(task) ? reason('project-full', 'Waits for a free place in its project') : undefined;

/** The computer has no room: its ferret stands in the line of starts, or the Board tries again every minute to start one. */
const waitsForComputer = ({ task, ferret, focused, nowMs }: StandsQuestion): StandsFor | undefined => {
  for (const each of ferret === undefined ? focused : [ferret, ...focused]) {
    const place = each.status === 'starting' ? waitsInLine(each.waitsFor) : undefined;
    if (place !== undefined) return reason('computer-full', `Waits for the computer, ${place}`);
  }
  const { intent } = task.work;
  return waitsForRoom(intent) && nowMs - ms(intent?.nextAt) <= LOOKED_AT_MS
    ? reason('computer-full', 'Waits for the computer, and starts by itself')
    : undefined;
};

/** Another task has to be finished first. One that can never be finished is no such wait. */
const waitsForTask = ({ task, inputs }: StandsQuestion): StandsFor | undefined => {
  const never = new Set(danglingBy(task, inputs.index).map(ref => ref.id));
  const open = blockedBy(task, inputs.index).filter(ref => !never.has(ref.id));
  if (open.length === 0) return undefined;
  return reason(
    'other-task',
    open.length === 1 ? 'Waits for another task' : `Waits for ${String(open.length)} other tasks`,
  );
};

/** The checks of its pull request run at GitHub, and somebody still looks at them. */
const waitsForTest = ({ task, nowMs }: StandsQuestion): StandsFor | undefined =>
  livePrs(task).some(
    pr => pr.state === 'open' && pr.checks === 'pending' && nowMs - ms(pr.polledAt ?? undefined) <= LOOKED_AT_MS,
  )
    ? reason('test', 'Waits for the tests at GitHub')
    : undefined;

/**
 * A question about it is open: with the owner, put off by them, or resting with a lead. A task that only says it waits for the owner is
 * believed while a ferret lives that can ask: with none left the owner would never hear of it.
 */
const waitsForAnswer = ({ task, inputs, nobodyLives }: StandsQuestion): StandsFor | undefined =>
  inputs.asks.get(task.id) !== undefined || (!nobodyLives && openNonCardBlocks(task).some(isOwnerBlock))
    ? reason('answer', 'Waits for an answer')
    : undefined;

/** It was put off, or waits for something outside, which a ferret has to live for to notice. A time that has come holds nothing. */
const waitsForWorld = ({ task, nowMs, nobodyLives }: StandsQuestion): StandsFor | undefined => {
  if (!heldByWorld(task, nowMs)) return undefined;
  const blocks = openNonCardBlocks(task);
  if (blocks.length > 0 && blocks.every(block => block.kind === SNOOZED_KIND))
    return reason('date', 'Put off until a date');
  return nobodyLives ? undefined : reason('world', 'Waits for something outside the board');
};

/** Its lead was told, and nothing has happened on the task since. It ends with the time the lead has for it. */
const leadWasTold = ({ task, told, staleAfterMs, nowMs }: StandsQuestion): StandsFor | undefined => {
  const last = told?.of(task.id);
  if (last === undefined) return undefined;
  const at = ms(last.at);
  if (!Number.isFinite(at) || task.history.some(event => ms(event.at) > at)) return undefined;
  if (last.whileItLives !== true && (staleAfterMs === null || nowMs - at >= staleAfterMs)) return undefined;
  return reason('lead-told', 'Its lead was told');
};

/** From when the day of {@link BUSY_LIMIT_MS} counts: the last touch, or the word to its lead when that came later. */
const dayFrom = ({ task, told, touchedAtMs }: StandsQuestion): number => {
  const at = ms(told?.of(task.id)?.at);
  return Number.isFinite(at) ? Math.max(at, touchedAtMs) : touchedAtMs;
};

/** Whether what its ferret does elsewhere still keeps this task silent: only where a task may rest shorter than the limit, and only that long. */
const withinTheDay = (question: StandsQuestion): boolean =>
  question.staleAfterMs !== null &&
  question.staleAfterMs < BUSY_LIMIT_MS &&
  question.nowMs - dayFrom(question) < BUSY_LIMIT_MS;

/** Its ferret is at work on something else: this one waits its turn, at most for a day. */
const ferretIsBusy = (question: StandsQuestion): StandsFor | undefined =>
  question.atWork && withinTheDay(question) ? reason('busy', 'Its ferret works on something else first') : undefined;

/**
 * Every reason, the one that says most first. A ferret's own word that it has the task will stand before all of them: it is kept
 * nowhere yet.
 */
const REASONS: readonly ((question: StandsQuestion) => StandsFor | undefined)[] = [
  waitsForProject,
  waitsForComputer,
  waitsForTask,
  waitsForTest,
  waitsForAnswer,
  waitsForWorld,
  leadWasTold,
  ferretIsBusy,
];

/** Why nobody has to be told that this task stands, or `undefined`: nobody is on it and it waits for nothing. */
export const whyItStands = (question: StandsQuestion): StandsFor | undefined => {
  for (const ask of REASONS) {
    const found = ask(question);
    if (found !== undefined) return found;
  }
  return undefined;
};

/**
 * From when a task counts as resting: its last touch, or the end of its ferret's last turn where that came later (its other tasks
 * wait their turn, and one whose ferret waited for the computer begins when that ferret does), but for a day at most.
 */
export const restsSinceMs = (question: StandsQuestion, restedAt: string | undefined): number => {
  const rested = ms(restedAt);
  return Number.isFinite(rested) && withinTheDay(question)
    ? Math.max(question.touchedAtMs, rested)
    : question.touchedAtMs;
};
