/**
 * WHAT THE OWNER PICKED WHEN THE ROUNDS OF A TASK DID NOT START. "Go on" (the same ferret is started again, then the rounds), "Start" (their
 * own press starts the ferret), "I start it myself" (the rounds follow once its ferret runs) or "Leave it" (they never start by themselves for this version of the plan). The pick is ONE write on the task, for
 * exactly the version and the question it was asked about: the questions of a version are numbered, so an answer that is delivered twice, or after a
 * restart, is applied once. The name of a question says what it was about, since a word about the start is no word about who stopped the ferret.
 *
 * "Go on" starts nothing here. It ends the wait, and the planner looks at the task as at any other: places, money, questions and the plan still hold.
 */
import type { Instant } from '@ferretry/std';
import type { Task, TaskId, WorkBlock } from '../../../contract/index.ts';
import type { BoardCaller } from '../board/authority.ts';
import { withEvent } from '../board/task-actions.ts';
import type { AskedAbout } from './rounds-step.ts';
import type { WorkHost, WorkPorts } from './stage-service.ts';

export const ROUNDS_GO_ON = 'go-on';
export const ROUNDS_START = 'start';
export const ROUNDS_MINE = 'mine';
export const ROUNDS_LEAVE = 'leave';
export type RoundsPick = typeof ROUNDS_GO_ON | typeof ROUNDS_START | typeof ROUNDS_MINE | typeof ROUNDS_LEAVE;

export interface RoundsQuestion {
  readonly task: TaskId;
  readonly version: number;
  /** The first question about a version is 1. */
  readonly nth: number;
  readonly about: AskedAbout;
  /** Another trouble is another question; the same one with another amount in its words is not. */
  readonly code: string;
  /** When that trouble began (epoch milliseconds), where it can come again: a second stop is another question. */
  readonly at?: number;
}

export const ROUNDS_ENTRIES = 'rounds:';
export const roundsOfTask = (task: TaskId): string => `${ROUNDS_ENTRIES}${task}:`;
export const roundsOfVersion = (task: TaskId, version: number): string => `${roundsOfTask(task)}v${String(version)}:`;
const ENTRY = /^rounds:([A-Za-z0-9]+):v([1-9][0-9]*):n([1-9][0-9]*):(lead|own|gone|start):([a-z-]+)(?::([0-9]+))?$/u;
export const roundsEntry = (asked: RoundsQuestion): string =>
  `${roundsOfVersion(asked.task, asked.version)}n${String(asked.nth)}:${asked.about}:${asked.code}${asked.at === undefined ? '' : `:${String(asked.at)}`}`;
export const parseRoundsEntry = (entry: string): RoundsQuestion | undefined => {
  const found = ENTRY.exec(entry);
  return found === null
    ? undefined
    : {
        task: found[1] as TaskId,
        version: Number(found[2]),
        nth: Number(found[3]),
        about: found[4] as AskedAbout,
        code: String(found[5]),
        ...(found[6] === undefined ? {} : { at: Number(found[6]) }),
      };
};

/** The number of the last question about this version that was answered with a pick; 0 when none was. */
export const picksOf = (work: WorkBlock | undefined, version: number): number => {
  const pick = work?.selfStart?.pick;
  return pick?.version === version ? pick.nth : 0;
};

/** Whether a question about the start of this version still means something: that plan is the one it has, and it is at work or was only put aside. */
export const stillAsked = (task: Task | undefined, version: number): boolean => {
  const work = task?.work;
  if (task === undefined || work === undefined || task.dropped !== null || work.spec?.version !== version) return false;
  return (
    work.selfStart?.ran !== version &&
    (work.stage === 'work' || ((work.stage === 'stalled' || work.stage === 'parked') && work.resumeTo === 'work'))
  );
};

/** `open`: it is the question that waits. `answered`: this pick was applied already. `over`: the task has moved past it. */
const questionState = (task: Task | undefined, asked: RoundsQuestion): 'open' | 'answered' | 'over' => {
  if (task?.work?.spec?.version === asked.version && picksOf(task.work, asked.version) >= asked.nth) return 'answered';
  return stillAsked(task, asked.version) ? 'open' : 'over';
};

const WORDS: Readonly<Record<RoundsPick, string>> = {
  [ROUNDS_GO_ON]: 'its rounds go on: they start as soon as nothing is in the way',
  [ROUNDS_START]: 'its ferret is started, and its rounds then start by themselves',
  [ROUNDS_MINE]: 'its ferret is started by hand, and its rounds then start by themselves',
  [ROUNDS_LEAVE]: 'its rounds are left alone: they do not start by themselves for this version of the plan',
};

export class RoundsPicks {
  constructor(
    private readonly ports: Pick<WorkPorts, 'store' | 'clock' | 'valid' | 'actorOf'>,
    private readonly host: Pick<WorkHost, 'write' | 'afterWrite'>,
  ) {}

  async state(asked: RoundsQuestion): Promise<'open' | 'answered' | 'over'> {
    return questionState(await this.ports.store.get(asked.task), asked);
  }

  /** Applies the owner's pick, given at `at`; it answers how the question stood when it was applied. */
  async apply(
    asked: RoundsQuestion,
    said: RoundsPick,
    at: Instant,
    caller: BoardCaller,
  ): Promise<'open' | 'answered' | 'over'> {
    const actor = await this.ports.actorOf(caller);
    const done = await this.host.write<{ readonly was: 'open' | 'answered' | 'over'; readonly written: Task | null }>(
      asked.task,
      async current => {
        const was = questionState(current, asked);
        if (was !== 'open' || current?.work === undefined) return { task: null, result: { was, written: null } };
        // A ferret that is to go on may be started again once more: the one time of the yes was before this word.
        const { leadResumed, stood: _over, ...kept } = current.work.selfStart ?? {};
        const selfStart = {
          ...kept,
          ...(said !== ROUNDS_GO_ON && leadResumed !== undefined ? { leadResumed } : {}),
          pick: { version: asked.version, nth: asked.nth, about: asked.about, said, at },
        };
        // Written as the owner's own act on the task, which is what ends a wait for them.
        const written = this.ports.valid(
          withEvent(
            { ...current, work: { ...current.work, selfStart } },
            { type: 'note', text: WORDS[said] },
            { now: this.ports.clock.now(), actor },
          ),
        );
        return { task: written, result: { was, written } };
      },
    );
    if (done.written !== null) await this.host.afterWrite(caller, done.written, [done.written.projectId]);
    return done.was;
  }
}
