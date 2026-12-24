/**
 * CARRIES OUT A STORED ORDER TO START A TASK'S ROUNDS. The reconciler hands it every open `rounds` intent; it reads the facts afresh, asks the
 * pure `roundsStep` for the one step, and does it. It starts no ferret itself: `begin` is Loops' one door, `resume` is the task's own lead.
 *
 * What it does is written down BEFORE it is done where doing it twice would cost: a lead's one resume is recorded first. A start needs no such
 * mark: its key is the task and the version, so the same order twice is one run, and a run that is there is found by the next look.
 */
import {
  RoundsAnswerSchema,
  type RoundsOrder,
  type RoundsAnswer,
  saysRepeats,
  type Task,
  type TaskId,
  type WorkIntent,
  type WorkIntentOutcome,
} from '../../../contract/index.ts';
import { type LeadResume, resumeRefused } from './lead-resume.ts';
import type { RoundsLook } from './rounds-plan.ts';
import { limitedYes, ownersYes, roundsKeyOf, roundsStart } from './rounds-start.ts';
import { afterBegin, lookLater, type RoundsStep, roundsStep } from './rounds-step.ts';
import { isWorkTask, type WorkTask } from './to-scheduler.ts';

/**
 * WHETHER THE BOARD MAY START ROUNDS BY ITSELF AT ALL. Off in the code, on purpose: no setting, no variable and no button turns it on. It becomes
 * `true` in a change of its own once the money limit of a run stands and was seen to stop one.
 */
export const ROUNDS_START_BY_THEMSELVES: boolean = false;

/** Who goes on with a task the owner just approved. `held`: the lead, because this yes starts nothing by itself although the settings would. */
export type GoesOn = 'board' | 'lead' | 'held';

/**
 * Whether the board starts this approved task itself, so that its lead is not told to: two starts for one yes, or none. While the code keeps rounds
 * from starting by themselves, `rounds` starts nothing and the lead goes on as before.
 */
export const whoGoesOn = (
  task: Task,
  dispatch: 'off' | 'rounds' | 'on',
  allowed: boolean = ROUNDS_START_BY_THEMSELVES,
): GoesOn => {
  if (dispatch === 'off' || !isWorkTask(task)) return 'lead';
  const byRounds = allowed && task.work.kind === 'make';
  if (!byRounds && dispatch !== 'on') return 'lead';
  if (limitedYes(task)) return 'held';
  if (!byRounds) return 'board';
  const markdown = task.work.spec?.markdown;
  return ownersYes(task).start && markdown !== undefined && !saysRepeats(markdown) ? 'board' : 'lead';
};

export interface RoundsLead {
  readonly ferret: string;
  readonly state: 'running' | LeadResume;
}

export interface RoundsOrdersPorts {
  readonly now: () => number;
  /** Whether the switch lets rounds start RIGHT NOW. */
  readonly enabled: () => boolean;
  readonly config: () => string;
  /** Notes since when the switch is on: the start of a yes that counts. */
  readonly follow: () => Promise<void>;
  readonly look: (id: TaskId) => Promise<RoundsLook | undefined>;
  /** Whether a run of the ORDERED version was ever there: the task may hold a newer one by now. */
  readonly ran: (task: TaskId, version: number) => Promise<'none' | 'had' | 'unknown'>;
  readonly lead: (task: WorkTask, version: number) => Promise<RoundsLead | undefined>;
  readonly begin: (order: RoundsOrder) => Promise<RoundsAnswer>;
  /** Resumes the lead: nothing when it runs again, else what its refusal means. */
  readonly resume: (
    lead: string,
    task: WorkTask,
  ) => Promise<{ readonly code: string; readonly reason: string } | undefined>;
  readonly loginOut: (lead: string) => Promise<string | undefined>;
  /** Asks the owner, once for each task and version however often it is asked. */
  readonly ask: (task: WorkTask, version: number, why: string) => Promise<void>;
  /** The rounds run: the question asked about them, if there was one, is over. */
  readonly answered: (task: TaskId, version: number) => Promise<void>;
}

/** What the reconciler lends: its guarded writes and its last look before an effect. */
export interface OrderHands {
  /** Whether the effect may still be made: the same open order, the same holder, still at work, nothing in its way, the switch on. */
  readonly admit: () => Promise<boolean>;
  readonly write: (make: (current: WorkTask) => Task | undefined) => Promise<boolean>;
  /** Closes the order; `also` changes the task in the same write, so what was done and its mark are never apart. */
  readonly close: (outcome: WorkIntentOutcome, also?: (current: WorkTask) => WorkTask) => Promise<boolean>;
  /** Counts a try and waits before the next; `false` when the tries ran out. */
  readonly paced: () => Promise<boolean>;
  /** The tries ran out: nothing is tried again, only the question is still owed. */
  readonly spent: boolean;
}

interface View {
  readonly step: RoundsStep;
  readonly task?: WorkTask;
  readonly lead?: RoundsLead;
}

const NOT_STARTED: RoundsStep = { step: 'ask', why: 'its rounds could not be started' };

const unmarked = (current: WorkTask): WorkTask => {
  const { leadResumed: _unused, ...kept } = current.work.selfStart ?? {};
  return { ...current, work: { ...current.work, selfStart: kept } };
};

/** What one look did, for the report of the tick. */
export type OrderDone = 'waits' | 'started' | 'resumed' | 'closed';

export class RoundsOrders {
  constructor(private readonly ports: RoundsOrdersPorts) {}

  async follow(): Promise<void> {
    await this.ports.follow();
  }

  enabled(): boolean {
    return this.ports.enabled();
  }

  async drive(task: WorkTask, intent: WorkIntent, hands: OrderHands): Promise<OrderDone> {
    const { version } = intent;
    if (version === undefined) return await this.cancel(hands, 'it names no version of a plan');
    const read = async (): Promise<View> => await this.view(task.id, intent, version);
    let view: View;
    try {
      view = await read();
    } catch (error) {
      const why = `what it needs could not be read: ${String(error instanceof Error ? error.message : error)}`;
      return await this.settle(task, version, lookLater(why, this.ports.now()), hands);
    }
    if (view.step.step !== 'begin' && view.step.step !== 'resume')
      return await this.settle(view.task ?? task, version, view.step, hands);
    if (hands.spent) return await this.settle(task, version, NOT_STARTED, hands);
    if (intent.nextAt !== undefined && this.ports.now() < Date.parse(intent.nextAt)) return 'waits';
    if (!(await hands.admit())) return 'waits';
    // Everything is read once more, as the LAST thing before the effect: a question, a newer plan or a stop that came meanwhile is seen.
    const last = await read();
    if (last.step.step !== view.step.step || last.task === undefined || last.lead === undefined) return 'waits';
    return last.step.step === 'begin'
      ? await this.begin(last.task, version, last.lead.ferret, hands)
      : await this.resume(last.task, version, last.lead.ferret, hands);
  }

  /** The facts as they are now, and the one step they lead to. */
  private async view(id: TaskId, intent: WorkIntent, version: number): Promise<View> {
    const look = await this.ports.look(id);
    if (look === undefined) return { step: { step: 'cancel', why: 'its task is gone' } };
    const run = await this.ports.ran(id, version);
    const lead = await this.ports.lead(look.task, version);
    const step = roundsStep({
      now: this.ports.now(),
      switchOn: this.ports.enabled(),
      sameConfig: this.ports.config() === intent.config,
      version,
      run,
      may: roundsStart(look.task, look.facts),
      lead: lead?.state ?? 'running',
    });
    // Without a lead the rule above never says it may start, so no effect is ever chosen here.
    return { step, task: look.task, ...(lead === undefined ? {} : { lead }) };
  }

  private async begin(task: WorkTask, version: number, lead: string, hands: OrderHands): Promise<OrderDone> {
    let answer: RoundsAnswer;
    try {
      const key = roundsKeyOf(task.id, version);
      answer = RoundsAnswerSchema.parse(
        await this.ports.begin({ key, task: task.id, project: task.projectId, version, lead }),
      );
    } catch {
      // It may have started all the same: the next look finds the run, or asks again under the same key.
      return (await hands.paced()) ? 'waits' : await this.settle(task, version, NOT_STARTED, hands);
    }
    return await this.settle(task, version, afterBegin(answer, this.ports.now()), hands);
  }

  private async resume(task: WorkTask, version: number, lead: string, hands: OrderHands): Promise<OrderDone> {
    // The mark is taken by one look only: a second one that read the same stopped lead finds it taken.
    const marked = await hands.write(current =>
      current.work.selfStart?.leadResumed === version
        ? undefined
        : { ...current, work: { ...current.work, selfStart: { ...current.work.selfStart, leadResumed: version } } },
    );
    if (!marked) return 'waits';
    // A stop that came while the mark was written may be the owner's: it is asked about, never undone.
    const still = (await this.ports.lead(task, version))?.state;
    if (still === undefined || still === 'running' || still.do !== 'resume') {
      await hands.write(unmarked);
      return 'waits';
    }
    const refused = await this.ports.resume(lead, task);
    if (refused === undefined) return 'resumed';
    const means = resumeRefused(refused, await this.ports.loginOut(lead));
    if (means.do !== 'wait')
      return await this.settle(task, version, { step: 'ask', why: means.why, lead: true }, hands);
    // It never ran, so the one resume of this yes is still there.
    return await this.settle(task, version, lookLater(means.why, this.ports.now()), hands, unmarked);
  }

  private async settle(
    task: WorkTask,
    version: number,
    step: RoundsStep,
    hands: OrderHands,
    also?: (current: WorkTask) => WorkTask,
  ): Promise<OrderDone> {
    switch (step.step) {
      case 'begin':
      case 'resume':
        return 'waits';
      case 'record': {
        const ran = (current: WorkTask): WorkTask => ({
          ...current,
          work: { ...current.work, selfStart: { ...current.work.selfStart, ran: version } },
        });
        if (!(await hands.close({ kind: 'done' }, ran))) return 'waits';
        await this.ports.answered(task.id, version);
        return 'started';
      }
      case 'cancel':
        return await this.cancel(hands, step.why);
      case 'later': {
        const until = new Date(step.until).toISOString();
        await hands.close({ kind: 'refused', code: 'rounds-later', why: step.why, after: 0, until }, also);
        return 'closed';
      }
      case 'ask':
        // The question first: an order that closed without one would wait for nobody.
        await this.ports.ask(task, version, step.why);
        await hands.close({
          kind: 'refused',
          code: step.lead === true ? 'rounds-lead' : 'rounds-ask',
          why: step.why,
          after: 0,
        });
        return 'closed';
    }
  }

  private async cancel(hands: OrderHands, why: string): Promise<OrderDone> {
    await hands.close({ kind: 'cancelled', why });
    return 'closed';
  }
}
