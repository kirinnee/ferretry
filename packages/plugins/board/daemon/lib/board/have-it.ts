/**
 * WHETHER A FERRET STILL HAS THE TASK IT SAID IT HAS (docs/board.md "A ferret has it"). The word is its own and always has an end: the
 * ferret ends, rests for two hours, or a day is over in which nothing happened on the task. Time in which the computer slept does not
 * count. Pure.
 */
import {
  awakeMs,
  type Asleep,
  isTake,
  standingTake,
  standingTakes,
  type Take,
  takesOf,
  type Task,
  type TaskActor,
  workLaneCategory,
  workLaneOfTask,
} from '../../../contract/index.ts';

const HOUR_MS = 60 * 60_000;
/** How long the word holds after the last sign of work of the ferret that said it. */
const TAKE_HOLDS_MS = 2 * HOUR_MS;
/** How long ferrets may have a task, however many of them say it in turn, while nothing happens on it. */
const TAKE_DAY_MS = 24 * HOUR_MS;
/** A ferret that ended may be on its way back (a restart, a move to another login). */
const BACK_WITHIN_MS = 60_000;

/** Said again this soon it is the same word. */
const SAME_WORD_MS = 10 * 60_000;

/** Whether the word of a ferret that it has the task adds nothing to the story: it said so just now, or the task is over. */
export const addsNothing = (task: Task, actor: TaskActor, nowMs: number): boolean => {
  if (actor.kind !== 'ferret') return false;
  if (task.dropped !== null || workLaneCategory(workLaneOfTask(task)) === 'closed') return true;
  const last = standingTake(task.history);
  return last?.by === actor.ferret && nowMs - Date.parse(last.at) < SAME_WORD_MS;
};

/** The ferret that said it, as it is now. */
export interface Taker {
  /** `unknown`: it could not be read, which is never taken for its end. */
  readonly presence: 'alive' | 'dead' | 'unknown';
  readonly works: boolean;
  /** Its last sign of work; of one that ended, when it did. */
  readonly signalAt?: string;
  /** It waits, or works for long, by its own word: until then, or with no end. */
  readonly word?: { readonly until?: string };
  /** When its own lead was told that it rests or hangs. */
  readonly leadToldAt?: string;
}

export interface TakeNow {
  readonly task: Pick<Task, 'history'>;
  readonly takerOf: (ferret: string) => Taker;
  /** When something last happened on the task itself, of what is not in its story: its ferret was at work on it. */
  readonly workedAtMs: number;
  /** The lead of the task that was told last, and when. */
  readonly told?: { readonly to: string; readonly at: string };
  readonly asleep: readonly Asleep[];
  readonly nowMs: number;
}

const ms = (at: string | undefined): number => (at === undefined ? Number.NEGATIVE_INFINITY : Date.parse(at));

/**
 * From when the day of the task counts: when something last happened on it while a ferret had it, else the first take after that. A take and a hand-over are nothing that
 * happened, or five ferrets in turn would have it for five days. Once the day is over and a lead was told, a take of THAT lead begins a new
 * one. Said again by anybody else it changes nothing, or a ferret that never works on the task would keep it from every lead further up.
 */
const dayFromMs = ({ task, workedAtMs, told, asleep }: TakeNow): number => {
  const happened = Math.max(
    workedAtMs,
    ...task.history.filter(event => !isTake(event) && event.type !== 'assigned').map(event => ms(event.at)),
  );
  const takes = takesOf(task.history);
  const hadThen = standingTake(task.history.filter(event => ms(event.at) <= happened)) !== undefined;
  const first = hadThen ? happened : Math.min(...takes.map(take => ms(take.at)).filter(at => at > happened));
  if (told === undefined || awakeMs(first, ms(told.at), asleep) < TAKE_DAY_MS) return first;
  const anew = takes.filter(take => take.by === told.to && ms(take.at) > ms(told.at)).map(take => ms(take.at));
  return anew.length > 0 ? Math.min(...anew) : first;
};

/** Ferrets had it for a day in all, and nothing happened on it: then none of them keeps it silent any longer, whatever it works on. */
export const dayIsOver = (now: TakeNow): boolean => awakeMs(dayFromMs(now), now.nowMs, now.asleep) >= TAKE_DAY_MS;

/** Whether the ferret that said it still has it: it has not ended, rests no two hours, and its lead has not heard of it since. */
const holds = ({ asleep, nowMs, takerOf }: TakeNow, take: Take): boolean => {
  const { presence, works, signalAt, word, leadToldAt } = takerOf(take.by);
  if (presence === 'dead' && !(nowMs - ms(signalAt) < BACK_WITHIN_MS)) return false;
  if (ms(leadToldAt) > ms(take.at)) return false;
  const waits = word !== undefined && (word.until === undefined || nowMs < ms(word.until));
  const restsFrom = Math.max(ms(take.at), ms(signalAt));
  return presence !== 'alive' || works || waits || awakeMs(restsFrom, nowMs, asleep) < TAKE_HOLDS_MS;
};

/** The last take that holds now: a helper that says it too and then rests takes nothing from its lead. `undefined`: nobody has the task. */
export const takeThatHolds = (now: TakeNow): Take | undefined =>
  dayIsOver(now) ? undefined : standingTakes(now.task.history).findLast(take => holds(now, take));
