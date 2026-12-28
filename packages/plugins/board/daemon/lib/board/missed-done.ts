/**
 * A DONE THE BOARD MISSED (docs/board.md "A done the Board missed"). A ferret's `signal done` is answered first, and the Board hears it a moment later, from
 * memory only: a daemon that stops in between, or a write that fails, loses it, and the task stands at work for good.
 *
 * - THE FINISH stands with Ferrets. A done the Board heard has a note of that ferret on the task, written in the same write: a finish with no such note is missed.
 * - A done an older Board only noted, for the task waited for a slot, is made up too ({@link isOnlyNoted}).
 * - In doubt the task stays as it is: whoever moved it since meant it, the daemon's own hand too.
 * - It STARTS NOBODY. It moves the task and leaves the word; an ended ferret reads it at its next turn.
 */
import {
  DONE_PREFIX,
  type Task,
  type TaskEvent,
  type TaskEventType,
  type TaskId,
  type TaskRef,
} from '../../../contract/index.ts';
import type { SerialRun } from '../projects/serial.ts';
import { isAskedLine } from '../work/outgrown.ts';
import { endsByWord } from '../work/quick-path.ts';
import { SLOT_WAIT_PREFIX, waitsForSlot } from '../work/slot-wait.ts';
import { effectiveAssignee } from './authority.ts';
import { isHeldReady } from './held-ready.ts';
import { DONE_WITHOUT_MESSAGE } from './signal-done.ts';

/** How far back a start looks, counted from the moment the daemon last ran. */
const MISSED_WINDOW_MS = 24 * 60 * 60 * 1000;
/** The pauses before each new try of a write that failed. */
export const TRY_AGAIN_MS: readonly number[] = [1_000, 5_000, 30_000];
/** The pauses before each new look at a ferret whose conversation could not be read yet. */
export const LOOK_AGAIN_MS: readonly number[] = [60_000, 300_000, 900_000];
/** How long the planner and the sweep wait for the first look, at most. */
const FIRST_LOOK_MS = 60_000;
/** A sweep this much older than a finish says nothing of the clock: the two did not run beside each other. */
const CLOCK_SLACK_MS = 120_000;

/** A ferret that ended on its own word, and when. */
export interface Finish {
  readonly ferret: string;
  readonly at: string;
}

/** The finish of a ferret as Ferrets knows it. A daemon that ended while the pane was being stopped wrote the cause and no `finishedAt`. */
export const finishOf = (ferret: {
  readonly id: string;
  readonly state: string;
  readonly stateAt: string;
  readonly finishedAt?: string | undefined;
  readonly cause?: { readonly kind: string } | undefined;
}): Finish | undefined => {
  if (ferret.state !== 'stopped') return undefined;
  const at = ferret.finishedAt ?? (ferret.cause?.kind === 'completed' ? ferret.stateAt : undefined);
  return at === undefined ? undefined : { ferret: ferret.id, at };
};

/** The oldest finish a start looks at. No sign, one nobody can read or one from the future: from now, so the first start with this moves nothing old. */
export const windowFrom = (lastRan: string | null, nowMs: number): number => {
  const ran = lastRan === null ? Number.NaN : Date.parse(lastRan);
  return (Number.isNaN(ran) || ran > nowMs ? nowMs : ran) - MISSED_WINDOW_MS;
};

const isDoneNote = (event: TaskEvent): boolean =>
  event.type === 'note' && (event.text.startsWith(DONE_PREFIX) || event.text === DONE_WITHOUT_MESSAGE);

const isOwn = (event: TaskEvent, ferret: string): boolean =>
  event.actor.kind === 'ferret' && event.actor.ferret === ferret;

/**
 * The done stands there as a note and moved nothing, for the task waited for a slot then and still does: so it was before a done was heard there. A done
 * that is heard ends the wait in its own write, so a wait with a done behind it is always an old one.
 */
export const isOnlyNoted = (task: Task, ferret: string): boolean => {
  if (!waitsForSlot(task) || !endsByWord(task) || task.work.doneSignalledAt !== undefined) return false;
  const waits = task.history.findLastIndex(
    event => event.type === 'note' && event.actor.kind === 'daemon' && event.text.startsWith(SLOT_WAIT_PREFIX),
  );
  return waits !== -1 && task.history.slice(waits + 1).some(event => isOwn(event, ferret) && isDoneNote(event));
};

/** Gives or takes the task away, whoever does it: the scheduler and the return to a lead do it too. */
const GIVES: ReadonlySet<TaskEventType> = new Set(['assigned', 'dropped']);
/** Says where the task stands. The daemon does it for a pull request, which is no reason to forget the done. */
const MOVES: ReadonlySet<TaskEventType> = new Set([
  'triaged',
  'staged',
  'blocked',
  'unblocked',
  'spec-written',
  'spec-approved',
  'superseded',
]);
const touches = (event: TaskEvent): boolean =>
  GIVES.has(event.type) || (MOVES.has(event.type) && event.actor.kind !== 'daemon');

interface MissedQuestion extends Finish {
  /** Whether the clock is known to have gone on since the finish. Else only the order of the story counts. */
  readonly clockHolds: boolean;
  /** The newest event an earlier look has judged already: only what came after it has to be in sight. */
  readonly judged?: number;
}

/**
 * Whether the Board missed this done and nobody has touched the task since. The story a read carries has holes (the older notes): where a hole may hide the
 * ferret's own done, the answer is no.
 */
export const isMissed = (task: Task, asked: MissedQuestion): boolean => {
  if (effectiveAssignee(task) !== asked.ferret || isHeldReady(task)) return false;
  const finished = Date.parse(asked.at);
  const story = task.history;
  const judged = asked.judged ?? 0;
  const onlyNoted = isOnlyNoted(task, asked.ferret);
  let next = story.at(-1)?.seq ?? 0;
  for (const event of story.toReversed()) {
    if (next <= judged) break;
    if (event.seq !== next) return false;
    if (Date.parse(event.at) < finished) {
      next = 0;
      break;
    }
    if (isOwn(event, asked.ferret) && isDoneNote(event) && !onlyNoted) return false;
    // Also when it was given back to the same ferret: that is a new round, and the old done does not end it.
    if (GIVES.has(event.type)) return false;
    // This very done was answered with a question: told again it would count as "done said again", and that goes through.
    if (asked.judged === undefined && isAskedLine(event)) return false;
    next = event.seq - 1;
  }
  if (next > judged) return false;
  // "Since the finish" by the order of the story: what stands after the ferret's own last word, or after the task was given to it.
  const mark = story.findLastIndex(
    event =>
      isOwn(event, asked.ferret) ||
      (event.type === 'assigned' && event.to === asked.ferret) ||
      (event.type === 'created' && task.owner === asked.ferret),
  );
  if (mark === -1) return false;
  return !story.slice(mark + 1).some(event => touches(event) && !(asked.clockHolds && Date.parse(event.at) < finished));
};

/** What came of one look: `left`: nothing was missed, or it is not ours to move. */
type MadeUp = 'made-up' | 'left' | 'unread' | { readonly unavailable: string };

/** How a done that is made up is told ({@link MissedDones}): only while `still` says so, and it wakes nobody unless `wakes`. */
export interface MakeUp {
  readonly still: (task: Task) => boolean;
  readonly wakes: boolean;
}

export interface MissedDonePorts {
  /** Every ferret of this machine that ended on its own word. */
  readonly finished: () => Promise<readonly Finish[]>;
  readonly finishOf: (ferret: string) => Promise<Finish | undefined>;
  /** The ferret's last words; `undefined` when it gave none. */
  readonly words: (ferret: string) => Promise<string | undefined>;
  readonly focused: () => Promise<ReadonlySet<string>>;
  readonly focusOf: (ferret: string) => Promise<TaskRef | null>;
  readonly task: (id: TaskId) => Promise<Task | undefined>;
  readonly readOnly: (task: Task) => Promise<boolean>;
  /** Whether the ferret only answered a question; `unread`: its conversation cannot be read now. */
  readonly answered: (ferret: string) => Promise<boolean | 'unread'>;
  /** The done, told the way a live one is (`FerretTasks.signalled`). */
  readonly signalled: (
    ferret: string,
    words: string | undefined,
    how: MakeUp,
  ) => Promise<object | null | { readonly unavailable: string }>;
  /** When the daemon last looked at its board; `null`: nobody knows. */
  readonly lastRan: () => Promise<string | null>;
  readonly nowMs: () => number;
  /** Rejects when the Board stops, or by `signal`. */
  readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
  readonly line: SerialRun;
  readonly info: (message: string) => void;
  readonly warn: (message: string) => void;
}

export const isUnavailable = (made: unknown): made is { readonly unavailable: string } =>
  typeof made === 'object' && made !== null && 'unavailable' in made;

const said = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export class MissedDones {
  private looked: Promise<void> | undefined;
  private over = false;
  /** Since when the Board hears a done itself: a start makes up only what is older, so no done is written by both. */
  private readonly hearsSince: number;

  constructor(private readonly ports: MissedDonePorts) {
    this.hearsSince = ports.nowMs();
  }

  /** The one look of this start. Never rejects. */
  look(): Promise<void> {
    this.looked ??= this.first()
      .catch((error: unknown) => {
        this.ports.warn(`the Board did not look for a done it missed: ${said(error)}`);
      })
      .finally(() => {
        this.over = true;
      });
    return this.looked;
  }

  /** Resolves when the first look is over, or after a minute: nobody gives a task away whose done is still to be made up. */
  async through(): Promise<void> {
    if (this.over) return;
    const enough = new AbortController();
    await Promise.race([this.look(), this.ports.sleep(FIRST_LOOK_MS, enough.signal).catch(() => undefined)]);
    enough.abort();
  }

  /** A live done whose write failed. The waits stand outside the ferret's line, so a start in between is heard at once. */
  async again(ferret: string, why: string): Promise<void> {
    let last = why;
    for (const pause of TRY_AGAIN_MS) {
      if (!(await this.pause(pause))) return;
      const made = await this.makeUp(ferret, null, true);
      if (!isUnavailable(made)) return;
      last = made.unavailable;
    }
    this.ports.warn(`could not record ${ferret}'s done on its task: ${last}`);
  }

  private async first(): Promise<void> {
    // Read once: the sweep writes it anew while a later look still goes on.
    const lastRan = await this.ports.lastRan();
    const from = windowFrom(lastRan, this.hearsSince);
    const unread: string[] = [];
    let open: readonly string[] | undefined;
    let why = '';
    let made = 0;
    for (const pause of [0, ...TRY_AGAIN_MS]) {
      if (pause > 0 && !(await this.pause(pause))) return;
      try {
        open ??= await this.candidates(from);
      } catch (error) {
        why = said(error);
        continue;
      }
      const failed: string[] = [];
      for (const ferret of open) {
        const came = await this.makeUp(ferret, lastRan, false);
        if (came === 'made-up') made += 1;
        else if (came === 'unread') unread.push(ferret);
        else if (isUnavailable(came)) {
          failed.push(ferret);
          why = came.unavailable;
        }
      }
      open = failed;
      if (open.length === 0) break;
    }
    if (open === undefined) this.ports.warn(`the Board did not look for a done it missed: ${why}`);
    else if (open.length > 0)
      this.ports.warn(`could not record the missed done of ${open.join(', ')} on its task: ${why}`);
    if (made > 0) this.ports.info(`the Board made up ${String(made)} done${made === 1 ? '' : 's'} it had missed`);
    if (unread.length > 0) void this.later(unread, lastRan);
  }

  /** Looks again at the ferrets whose conversation could not be read; what is still not readable then waits for the next start. */
  private async later(unread: readonly string[], lastRan: string | null): Promise<void> {
    let open = unread;
    for (const pause of LOOK_AGAIN_MS) {
      if (open.length === 0 || !(await this.pause(pause))) return;
      const still: string[] = [];
      for (const ferret of open) {
        const came = await this.makeUp(ferret, lastRan, false);
        if (came === 'unread' || isUnavailable(came)) still.push(ferret);
      }
      open = still;
    }
  }

  private async candidates(from: number): Promise<readonly string[]> {
    const finished = (await this.ports.finished()).filter(each => Date.parse(each.at) >= from);
    if (finished.length === 0) return [];
    const focused = await this.ports.focused();
    return finished.map(each => each.ferret).filter(ferret => focused.has(ferret));
  }

  /** One ferret, in its own line. Never rejects. `lastRan`: `null` for a done of this very run. */
  private async makeUp(ferret: string, lastRan: string | null, live: boolean): Promise<MadeUp> {
    return await this.ports.line.run(ferret, async () => {
      try {
        const finish = await this.ports.finishOf(ferret);
        const focus = finish === undefined ? null : await this.ports.focusOf(ferret);
        const task = focus === null ? undefined : await this.ports.task(focus.id);
        if (finish === undefined || task === undefined) return 'left';
        if (!live && Date.parse(finish.at) > this.hearsSince) return 'left';
        const clockHolds = live || (lastRan !== null && Date.parse(lastRan) >= Date.parse(finish.at) - CLOCK_SLACK_MS);
        const asked: MissedQuestion = { ...finish, clockHolds };
        if (!isMissed(task, asked) || (await this.ports.readOnly(task))) return 'left';
        const answered = await this.ports.answered(ferret);
        if (answered === 'unread') return 'unread';
        if (answered) return 'left';
        const judged = task.history.at(-1)?.seq ?? 0;
        const onlyNoted = isOnlyNoted(task, ferret);
        const heard = await this.ports.signalled(ferret, await this.ports.words(ferret), {
          still: current => isOnlyNoted(current, ferret) === onlyNoted && isMissed(current, { ...asked, judged }),
          wakes: live,
        });
        if (isUnavailable(heard)) return heard;
        return heard === null ? 'left' : 'made-up';
      } catch (error) {
        return { unavailable: said(error) };
      }
    });
  }

  private async pause(ms: number): Promise<boolean> {
    return await this.ports.sleep(ms).then(
      () => true,
      () => false,
    );
  }
}
