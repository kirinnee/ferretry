/**
 * WHY A TASK STANDS (docs/board.md "Why a task stands"): is somebody on it, or does it wait for something? The ONE place this is
 * decided. The activity state asks it, and so, through the state, does everybody who would tell somebody that nothing happens. A task
 * with a reason is never `stale` and never `orphaned`, and its card says the reason in one plain line, with no id in it.
 *
 * The first reason that is true is the answer; none is what "stuck" means.
 *
 * Pure: the task, the board, the ferrets, the open asks and what a lead was told arrive through the arguments.
 */
import { idInWords } from '@ferretry/core-asks/contract/v2';
import { displayCallsign, waitsInLine } from '@ferretry/core-ferrets/contract';
import {
  heldByWorld,
  isTake,
  isOwnerBlock,
  openNonCardBlocks,
  SNOOZED_KIND,
  type StandsFor,
  type StandsWhy,
  type Task,
} from '../../../contract/index.ts';
import { livePrs } from '../../../contract/pr-selection.ts';
import { personMovedSince } from '../work/intent.ts';
import { waitsForRoom, waitsForSlot } from '../work/slot-wait.ts';
import type { FerretLiveness, FerretWord } from './activity.ts';
import { blockedBy, danglingBy } from './graph.ts';
import { dayIsOver, type TakeNow, type Taker, takeThatHolds } from './have-it.ts';
import type { ActivityInputs, LeadToldReader } from './ports.ts';

/** How long a ferret keeps a task silent by its own word, or by its work on something else, and a lead by its time: a forgotten one is not silent for ever. */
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
  /** Any ferret by its id, as the one that said it has the task. */
  readonly takerOf: (ferret: string) => Taker;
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

/** Its start was refused and nobody has moved it since: no place that comes free starts it, somebody has to do something. */
const startIsRefused = (task: Task): boolean => {
  const outcome = task.work.intent?.outcome;
  return outcome?.kind === 'refused' && !personMovedSince(task, outcome.after);
};

/** The project has no free place: the task goes on by itself when there is one. */
const waitsForProject = ({ task }: StandsQuestion): StandsFor | undefined =>
  waitsForSlot(task) && !startIsRefused(task)
    ? reason('project-full', 'Waits for a free place in its project')
    : undefined;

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

/** A question about it is open: with the owner, put off by them, or resting with a lead. */
const waitsForAnswer = ({ task, inputs }: StandsQuestion): StandsFor | undefined =>
  inputs.asks.get(task.id) === undefined ? undefined : reason('answer', 'Waits for an answer');

/** Somebody lives who can ask, or notice that what it waits for has come; and a day at most after the last touch, for one may forget it. */
const isLookedAfter = ({ nobodyLives, nowMs, touchedAtMs }: StandsQuestion): boolean =>
  !nobodyLives && nowMs - touchedAtMs < BUSY_LIMIT_MS;

/** It only says that it waits for the owner, and no question is open: nobody has asked yet. */
const waitsForOwner = (question: StandsQuestion): StandsFor | undefined =>
  isLookedAfter(question) && openNonCardBlocks(question.task).some(isOwnerBlock)
    ? reason('owner', 'Waits for an answer')
    : undefined;

/** It was put off, for as long as that says, or waits for something outside. A time that has come holds nothing. */
const waitsForWorld = (question: StandsQuestion): StandsFor | undefined => {
  const { task, nowMs, nobodyLives } = question;
  if (!heldByWorld(task, nowMs)) return undefined;
  const blocks = openNonCardBlocks(task);
  const putOff = blocks.filter(
    block => block.kind === SNOOZED_KIND && (block.nudgeAt === undefined || ms(block.nudgeAt) > nowMs),
  );
  if (blocks.length > 0 && blocks.every(block => block.kind === SNOOZED_KIND))
    return reason('date', 'Put off until a date');
  return isLookedAfter(question) || (!nobodyLives && putOff.length > 0)
    ? reason('world', 'Waits for something outside the board')
    : undefined;
};

/** An instant as the owner reads it: Pacific. */
const TIME = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Los_Angeles',
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  timeZoneName: 'short',
});

/** The most of a ferret's own words the line takes. */
const WORDS_LIMIT = 200;

/** What a ferret's own word says, in one line: until when, else for whom or what it waits. */
const wordLine = ({ does, until, forWhom, forWhat }: FerretWord): string => {
  if (until !== undefined) return `Its ferret ${does} until ${TIME.format(Date.parse(until))}`;
  if (forWhom !== undefined) return `Its ferret ${does} for ${displayCallsign(forWhom)}`;
  const what = (forWhat ?? '').replaceAll(/\s+/gu, ' ').trim();
  if (what === '' || idInWords(what) !== undefined) return `Its ferret ${does} on purpose`;
  return `Its ferret ${does} for: ${what.length > WORDS_LIMIT ? `${what.slice(0, WORDS_LIMIT - 1)}…` : what}`;
};

/**
 * Its ferret said that it waits, or that it works for long: until the hour it named, and a day at most. The day counts from the last touch
 * of the task too, for a word said again and again is a new word each time.
 */
const byItsWord = ({ ferret, nowMs, touchedAtMs }: StandsQuestion): StandsFor | undefined => {
  const word = ferret?.word;
  if (word === undefined) return undefined;
  const until = word.until === undefined ? Number.POSITIVE_INFINITY : ms(word.until);
  const day = Math.min(ms(word.since), touchedAtMs) + BUSY_LIMIT_MS;
  return nowMs < Math.min(until, day) ? reason('on-purpose', wordLine(word)) : undefined;
};

/**
 * Its lead was told, and nothing has happened on the task since. It ends with the time the lead has for it, which the teller knows. That
 * another ferret says it has the task takes nothing of that time away.
 */
const leadWasTold = ({ task, told, nowMs }: StandsQuestion): StandsFor | undefined => {
  const last = told?.of(task.id);
  if (last?.hasTime !== true) return undefined;
  const at = ms(last.at);
  const byAnother = (event: Task['history'][number]): boolean =>
    isTake(event) && event.actor.kind === 'ferret' && event.actor.ferret !== last.to;
  if (!(nowMs - at < BUSY_LIMIT_MS) || task.history.some(event => ms(event.at) > at && !byAnother(event)))
    return undefined;
  return reason('lead-told', 'Its lead was told');
};

/** What is asked of the word of a ferret that it has the task. */
const takeNow = ({ task, takerOf, focused, told, nowMs }: StandsQuestion): TakeNow => {
  const signals = focused.map(each => ms(each.lastActivityAt)).filter(Number.isFinite);
  const last = told?.of(task.id);
  return {
    task,
    takerOf,
    workedAtMs: Math.max(Number.NEGATIVE_INFINITY, ...signals),
    ...(last === undefined ? {} : { told: last }),
    asleep: told?.asleep?.() ?? [],
    nowMs,
  };
};

/** A ferret said that it has the task, and that still holds. */
const somebodyHasIt = (question: StandsQuestion): StandsFor | undefined => {
  const take = takeThatHolds(takeNow(question));
  return take === undefined ? undefined : reason('has-it', `${displayCallsign(take.name)} has it`);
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
  question.nowMs - dayFrom(question) < BUSY_LIMIT_MS &&
  !dayIsOver(takeNow(question));

/** Its ferret is at work on something else: this one waits its turn, at most for a day. */
const ferretIsBusy = (question: StandsQuestion): StandsFor | undefined =>
  question.atWork && withinTheDay(question) ? reason('busy', 'Its ferret works on something else first') : undefined;

/** Every reason, the one that says most first. */
const REASONS: readonly ((question: StandsQuestion) => StandsFor | undefined)[] = [
  somebodyHasIt,
  waitsForProject,
  waitsForComputer,
  waitsForTask,
  waitsForTest,
  waitsForAnswer,
  waitsForOwner,
  waitsForWorld,
  byItsWord,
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
