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
  type Task,
  type TaskId,
  type WorkIntent,
  type WorkIntentOutcome,
} from '../../../contract/index.ts';
import { type LeadResume, resumeRefused } from './lead-resume.ts';
import type { RoundsLook } from './rounds-plan.ts';
import { roundsStart } from './rounds-start.ts';
import { afterBegin, leadLater, type RoundsStep, roundsStep } from './rounds-step.ts';
import type { WorkTask } from './to-scheduler.ts';

/**
 * WHETHER THE BOARD MAY START ROUNDS BY ITSELF AT ALL. Off in the code, on purpose: no setting, no variable and no button turns it on. It becomes
 * `true` in a change of its own once the money limit of a run stands and was seen to stop one.
 */
export const ROUNDS_START_BY_THEMSELVES: boolean = false;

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
  readonly close: (outcome: WorkIntentOutcome) => Promise<boolean>;
  /** Counts a try and waits before the next; `false` when the tries ran out. */
  readonly paced: () => Promise<boolean>;
}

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
    const look = await this.ports.look(task.id);
    if (look === undefined) return await this.cancel(hands, 'its task is gone');
    const lead = await this.ports.lead(look.task, version);
    if (lead === undefined && look.facts.run !== 'had') return await this.cancel(hands, 'it has no lead');
    const step = roundsStep({
      now: this.ports.now(),
      switchOn: this.ports.enabled(),
      sameConfig: this.ports.config() === intent.config,
      version,
      run: look.facts.run,
      may: roundsStart(look.task, look.facts),
      lead: lead?.state ?? 'running',
    });
    if (step.step !== 'begin' && step.step !== 'resume') return await this.settle(look.task, version, step, hands);
    if (intent.nextAt !== undefined && this.ports.now() < Date.parse(intent.nextAt)) return 'waits';
    const ferret = lead?.ferret as string;
    return step.step === 'begin'
      ? await this.begin(look.task, intent, version, ferret, hands)
      : await this.resume(look.task, version, ferret, hands);
  }

  private async begin(
    task: WorkTask,
    intent: WorkIntent,
    version: number,
    lead: string,
    hands: OrderHands,
  ): Promise<OrderDone> {
    if (!(await hands.admit())) return 'waits';
    let answer: RoundsAnswer;
    try {
      answer = RoundsAnswerSchema.parse(
        await this.ports.begin({ key: intent.key, task: task.id, project: task.projectId, version, lead }),
      );
    } catch {
      // It may have started all the same: the next look finds the run, or asks again under the same key.
      if (await hands.paced()) return 'waits';
      return await this.settle(task, version, { step: 'ask', why: 'its rounds could not be started' }, hands);
    }
    return await this.settle(task, version, afterBegin(answer, this.ports.now()), hands);
  }

  private async resume(task: WorkTask, version: number, lead: string, hands: OrderHands): Promise<OrderDone> {
    if (!(await hands.admit())) return 'waits';
    const marked = await hands.write(current => ({
      ...current,
      work: { ...current.work, selfStart: { ...current.work.selfStart, leadResumed: version } },
    }));
    if (!marked) return 'waits';
    const refused = await this.ports.resume(lead, task);
    if (refused === undefined) return 'resumed';
    const means = resumeRefused(refused, await this.ports.loginOut(lead));
    if (means.do !== 'wait')
      return await this.settle(task, version, { step: 'ask', why: means.why, lead: true }, hands);
    // It never ran, so the one resume of this yes is still there.
    await hands.write(current => {
      const { leadResumed: _unused, ...kept } = current.work.selfStart ?? {};
      return { ...current, work: { ...current.work, selfStart: kept } };
    });
    return await this.settle(task, version, leadLater(means.why, this.ports.now()), hands);
  }

  private async settle(task: WorkTask, version: number, step: RoundsStep, hands: OrderHands): Promise<OrderDone> {
    switch (step.step) {
      case 'wait':
      case 'begin':
      case 'resume':
        return 'waits';
      case 'record': {
        const kept = await hands.write(current => ({
          ...current,
          work: { ...current.work, selfStart: { ...current.work.selfStart, ran: version } },
        }));
        if (!kept || !(await hands.close({ kind: 'done' }))) return 'waits';
        await this.ports.answered(task.id, version);
        return 'started';
      }
      case 'cancel':
        return await this.cancel(hands, step.why);
      case 'later': {
        const until = new Date(step.until).toISOString();
        await hands.close({ kind: 'refused', code: 'rounds-later', why: step.why, after: 0, until });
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
