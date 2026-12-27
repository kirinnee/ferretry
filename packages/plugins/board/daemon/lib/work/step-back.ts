/**
 * WHERE A TASK STANDS, AND WHEN IT LAST WENT BACK, read from its story (docs/board.md "The board is wrong: say so"). A task that was built or
 * done and went back leaves things behind that were true then: a review, a merge, a yes. Each of them counts again only when it is YOUNGER
 * than that step back, and this is the one place that says when it was. A parked or stalled task counts as the stage it left, so "parked
 * from built, now to work" is a step back too. Pure: nothing is stored for it, the moves stand in the story already.
 *
 * A read carries only the newest moves of a very long story. A step back that fell out of it is older than the oldest event kept, so what
 * is younger than that event counts, and what is older is not known to: it is asked again, never taken for granted.
 */
import { CARD_PHASES, type CardPhase, type CardStage, type Task, type TaskEvent } from '../../../contract/index.ts';

export const isPhase = (stage: CardStage): stage is CardPhase => (CARD_PHASES as readonly string[]).includes(stage);
/** How far along a phase is. */
export const rank = (phase: CardPhase): number => CARD_PHASES.indexOf(phase);
/** From built on, somebody may already stand on what the task made. */
export const isFinished = (phase: CardPhase): boolean => rank(phase) >= rank('built');

type Story = Pick<Task, 'history'>;

/** Whether the oldest events are not in what was read (`history` opens with the one `created` event, seq 1, when it is whole). */
export const isCut = (task: Story): boolean => task.history[0]?.seq !== 1;

/** The last step back from built or done. */
export interface StepBack {
  /** Its number in the story: two steps back in one instant are still two. */
  readonly seq: number;
  readonly at: string;
  readonly by: TaskEvent['actor'];
  readonly to: CardPhase;
  readonly reason: string | null;
}

interface Walk {
  readonly stands: CardPhase;
  readonly back: StepBack | undefined;
}

const walk = (task: Story): Walk => {
  let stands: CardPhase = 'triage';
  let back: StepBack | undefined;
  for (const event of task.history) {
    // A change of mind (`fy task supersede`) returns the task to its plan, whatever stage it had.
    if (event.type !== 'staged' && event.type !== 'superseded') continue;
    const to = event.type === 'staged' ? event.to : 'spec';
    const before: CardPhase = event.from !== null && isPhase(event.from) ? event.from : stands;
    if (isPhase(to) && isFinished(before) && !isFinished(to))
      back = {
        seq: event.seq,
        at: event.at,
        by: event.actor,
        to,
        reason: event.type === 'staged' ? event.reason : null,
      };
    stands = isPhase(to) ? to : before;
  }
  return { stands, back };
};

export const lastStepBack = (task: Story): StepBack | undefined => walk(task).back;

/** The phase a task stands at; one that is parked, stalled, failed or dropped counts as the one it left. */
export const standsAt = (task: Pick<Task, 'work' | 'history'>): CardPhase => {
  const { stage, resumeTo } = task.work;
  return isPhase(stage) ? stage : (resumeTo ?? walk(task).stands);
};

/** The most a line on a card holds ({@link TaskView.wentBack}). */
const LINE = 300;

/** Who took a built or done task back, and why, for its card; nothing once it is built again, dropped or replaced. */
export const wentBackOf = (task: Pick<Task, 'work' | 'history' | 'dropped'>): { readonly wentBack?: string } => {
  const back = lastStepBack(task);
  if (back === undefined || task.dropped !== null || task.work.stage === 'superseded' || isFinished(standsAt(task)))
    return {};
  const who = back.by.kind === 'ferret' ? back.by.name : back.by.kind === 'owner' ? 'you' : 'the Board';
  const line = `Moved back by ${who}${back.reason === null ? '' : `: ${back.reason.replace(/\s+/gu, ' ').trim()}`}`;
  return { wentBack: line.length > LINE ? `${line.slice(0, LINE - 1)}…` : line };
};

/** Whether something that happened at `at` is younger than the last step back. Not known when it happened = no. */
export const sinceStepBack = (task: Story, at: string | null | undefined): boolean => {
  const back = lastStepBack(task);
  const oldest = isCut(task) ? task.history[0]?.at : undefined;
  if (back === undefined && oldest === undefined) return true;
  if (at === null || at === undefined) return false;
  return back === undefined ? Date.parse(at) >= Date.parse(oldest ?? '') : Date.parse(at) > Date.parse(back.at);
};
