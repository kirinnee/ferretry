/**
 * CARRIES OUT A STORED ORDER TO START A TASK'S ROUNDS. The reconciler hands it every open `rounds` intent; it reads the facts afresh, asks the
 * pure `roundsStep` for the one step, and does it. It starts no ferret itself: `begin` is Loops' one door, `resume` is the task's own lead.
 *
 * What it does is written down BEFORE it is done where doing it twice would cost: a lead's one resume is recorded first. A start needs no such
 * mark: its key is the task and the version, so the same order twice is one run, and a run that is there is found by the next look.
 */
import { InstantSchema } from '@ferretry/std';
import {
  RoundsAnswerSchema,
  saysRepeats,
  type RoundsOrder,
  type RoundsAnswer,
  type RoundsReady,
  type Task,
  type TaskId,
  type WorkIntent,
  type WorkIntentOutcome,
} from '../../../contract/index.ts';
import { isOpen } from './intent.ts';
import { type LeadResume, resumeRefused } from './lead-resume.ts';
import type { RoundsLook } from './rounds-plan.ts';
import { ownersYes, roundsKeyOf, roundsStart } from './rounds-start.ts';
import {
  afterBegin,
  type LaterStep,
  lookAgain,
  lookLater,
  type RoundsStep,
  roundsStep,
  type SettledStep,
  TELL_AFTER_MS,
  type Trouble,
} from './rounds-step.ts';
import { yesIsFromLimitedDevice } from './start-authority.ts';
import { isWorkTask, type WorkTask } from './to-scheduler.ts';

/**
 * WHETHER THE BOARD MAY START ROUNDS BY ITSELF AT ALL. Off in the code, on purpose: no setting, no variable and no button turns it on. It becomes
 * `true` in a change of its own once the money limit of a run stands and was seen to stop one.
 */
export const ROUNDS_START_BY_THEMSELVES: boolean = false;

/** Who goes on with a task the owner just approved. `held`: the lead, because this yes starts nothing by itself although the settings would. */
export type GoesOn = 'board' | 'lead' | 'held';

export interface GoesOnFacts {
  readonly dispatch: 'off' | 'rounds' | 'on';
  /** The KEPT time the switch went on, the one the start rule compares the yes with. Not kept yet: this yes will be older than it. */
  readonly since?: string | undefined;
  /** Whether other tasks stand under it: its work is theirs, and no rounds of its own start. */
  readonly parent?: boolean;
}

/**
 * Whether the board starts this approved task itself, so that its lead is not told to: two starts for one yes, or none. While the code keeps rounds
 * from starting by themselves, `rounds` starts nothing and the lead goes on as before.
 */
export const whoGoesOn = (
  task: Task,
  { dispatch, since, parent }: GoesOnFacts,
  allowed: boolean = ROUNDS_START_BY_THEMSELVES,
): GoesOn => {
  if (dispatch === 'off' || !isWorkTask(task)) return 'lead';
  const byRounds = allowed && task.work.kind === 'make';
  if (!byRounds && dispatch !== 'on') return 'lead';
  if (yesIsFromLimitedDevice(task)) return 'held';
  if (!byRounds) return 'board';
  const markdown = task.work.spec?.markdown;
  const yes = ownersYes(task);
  const counts = yes.start && since !== undefined && Date.parse(yes.at) > Date.parse(since);
  return counts && parent !== true && markdown !== undefined && !saysRepeats(markdown) ? 'board' : 'lead';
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
  /** Notes since when the switch is on (the start of a yes that counts), and closes the questions that are over. */
  readonly follow: () => Promise<void>;
  readonly look: (id: TaskId) => Promise<RoundsLook | undefined>;
  /** Whether a run of the ORDERED version was ever there: the task may hold a newer one by now. */
  readonly ran: (task: TaskId, version: number) => Promise<'none' | 'had' | 'unknown'>;
  readonly lead: (task: WorkTask, version: number) => Promise<RoundsLead | undefined>;
  readonly begin: (order: RoundsOrder) => Promise<RoundsAnswer>;
  /** What Loops would answer now, with no effect. */
  readonly ready: (order: RoundsOrder) => Promise<RoundsReady>;
  /** Why the start does not fit any more (places, tasks at once, the day's money), or nothing. */
  readonly room: (task: TaskId) => Promise<string | undefined>;
  /** Resumes the lead: nothing when it runs again, else what its refusal means. */
  readonly resume: (
    lead: string,
    task: WorkTask,
  ) => Promise<{ readonly code: string; readonly reason: string } | undefined>;
  readonly loginOut: (lead: string) => Promise<string | undefined>;
  /** Asks the owner, once for the same trouble however often it is asked. */
  readonly ask: (task: WorkTask, version: number, trouble: Trouble) => Promise<void>;
}

/** What the reconciler lends: its guarded writes and its last look before an effect. */
export interface OrderHands {
  /** Whether the effect may still be made: the same open order, the same holder, still at work, nothing in its way, the switch on. */
  readonly admit: () => Promise<boolean>;
  readonly write: (make: (current: WorkTask) => Task | undefined) => Promise<boolean>;
  /** Closes the order; `also` changes the task in the same write, so what was done and its mark are never apart. */
  readonly close: (outcome: WorkIntentOutcome, also?: (current: WorkTask) => WorkTask) => Promise<boolean>;
  /** Counts a try before it is made, and when the next may come. `last`: there is none after it. `moved`: the order is not open any more. */
  readonly tried: () => Promise<'again' | 'last' | 'moved'>;
  /** The tries ran out: nothing is tried again, only the question is still owed. */
  readonly spent: boolean;
}

const orderOf = (task: WorkTask, version: number, lead: string): RoundsOrder => ({
  key: roundsKeyOf(task.id, version),
  task: task.id,
  project: task.projectId,
  version,
  lead,
});

interface View {
  /** `moved`: the order is not the open one any more, so nothing is done for it. */
  readonly step: RoundsStep | { readonly step: 'moved' };
  readonly task?: WorkTask;
  readonly lead?: RoundsLead;
}

const NOT_STARTED: SettledStep = {
  step: 'ask',
  why: 'its rounds could not be started',
  about: 'start',
  code: 'not-started',
};

const unmarked = (current: WorkTask): WorkTask => {
  const { leadResumed: _unused, ...kept } = current.work.selfStart ?? {};
  return { ...current, work: { ...current.work, selfStart: kept } };
};

type Stood = NonNullable<NonNullable<WorkTask['work']['selfStart']>['stood']>;

/** Keeps since when it waits with no end in sight, or forgets it: any other step is an end of that wait. */
const withStood = (current: WorkTask, stood?: Stood): WorkTask => {
  const { stood: was, ...kept } = current.work.selfStart ?? {};
  return was === undefined && stood === undefined
    ? current
    : { ...current, work: { ...current.work, selfStart: { ...kept, ...(stood === undefined ? {} : { stood }) } } };
};

/** Loops was reached and answered: what failed before is over. */
const fresh = (current: WorkTask): WorkTask =>
  current.work.intent === undefined
    ? current
    : { ...current, work: { ...current.work, intent: { ...current.work.intent, attempt: 0 } } };

const wordsOf = (error: unknown): string => String(error instanceof Error ? error.message : error);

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
    const { step, task: seen = task } = await this.view(task.id, intent, version);
    if (step.step === 'moved') return 'waits';
    if (step.step !== 'begin' && step.step !== 'resume') return await this.settle(seen, version, step, hands);
    if (hands.spent) return await this.settle(seen, version, NOT_STARTED, hands);
    if (intent.nextAt !== undefined && this.ports.now() < Date.parse(intent.nextAt)) return 'waits';
    if (!(await hands.admit())) return 'waits';
    // It was planned a while ago: a run by hand, a lower limit or today's spend may have taken its place since. The plan then says why it waits.
    const full = await this.ports.room(task.id).catch(wordsOf);
    if (full !== undefined) return await this.cancel(hands, full);
    // The try is counted before it is made, so one the daemon did not survive counts too.
    const tried = step.step === 'begin' ? await hands.tried() : 'again';
    if (tried === 'moved') return 'waits';
    // Everything is read once more, as the LAST thing before the effect: a question, a newer plan or a stop that came meanwhile is seen.
    const last = await this.view(task.id, intent, version);
    if (last.step.step === 'moved') return 'waits';
    if (last.step.step !== 'begin' && last.step.step !== 'resume')
      return await this.settle(last.task ?? seen, version, last.step, hands);
    if (last.step.step !== step.step || last.task === undefined || last.lead === undefined) return 'waits';
    return last.step.step === 'begin'
      ? await this.begin(last.task, version, last.lead.ferret, hands, tried === 'last')
      : await this.resume(last.task, version, last.lead.ferret, hands);
  }

  /** The facts as they are now, and the one step they lead to. What cannot be read is looked at again later, and holds no place meanwhile. */
  private async view(id: TaskId, intent: WorkIntent, version: number): Promise<View> {
    try {
      // First, and whatever else can be read: a run that is there is written down.
      const run = await this.ports.ran(id, version);
      if (run === 'had') return { step: { step: 'record' } };
      const look = await this.ports.look(id);
      if (look === undefined) return { step: { step: 'cancel', why: 'its task is gone' } };
      if (!isOpen(look.task.work.intent) || look.task.work.intent.id !== intent.id) return { step: { step: 'moved' } };
      const lead = await this.ports.lead(look.task, version);
      const step = roundsStep({
        now: this.ports.now(),
        switchOn: this.ports.enabled(),
        sameConfig: this.ports.config() === intent.config,
        version,
        // The look read it again, a moment later, when the plan is still that version: the later word counts.
        run: look.task.work.spec?.version === version ? look.facts.run : run,
        may: roundsStart(look.task, look.facts),
        lead: lead?.state ?? 'running',
      });
      // Without a lead the rule above never says it may start, so no effect is ever chosen here.
      return { step, task: look.task, ...(lead === undefined ? {} : { lead }) };
    } catch (error) {
      return { step: lookLater(`what it needs could not be read: ${wordsOf(error)}`, this.ports.now()) };
    }
  }

  private async begin(
    task: WorkTask,
    version: number,
    lead: string,
    hands: OrderHands,
    lastTry: boolean,
  ): Promise<OrderDone> {
    let answer: RoundsAnswer;
    try {
      answer = RoundsAnswerSchema.parse(await this.ports.begin(orderOf(task, version, lead)));
    } catch {
      // It may have started all the same: the next look finds the run, or asks again under the same key.
      return lastTry ? await this.settle(task, version, NOT_STARTED, hands) : 'waits';
    }
    return await this.settle(task, version, afterBegin(answer, this.ports.now()), hands, fresh);
  }

  private async resume(task: WorkTask, version: number, lead: string, hands: OrderHands): Promise<OrderDone> {
    // A lead woken for rounds that do not start now would end again, and its one resume would be gone for nothing: Loops is asked first.
    let ready: RoundsReady;
    try {
      ready = await this.ports.ready(orderOf(task, version, lead));
    } catch (error) {
      const why = `whether its rounds can start could not be read: ${wordsOf(error)}`;
      return await this.settle(task, version, lookLater(why, this.ports.now()), hands);
    }
    if (ready.said !== 'ready')
      return await this.settle(task, version, afterBegin(ready, this.ports.now()), hands, fresh);
    // The mark is taken by one look only: a second one finds that somebody else took it since this one read the task.
    const before = task.work.selfStart?.leadResumed;
    const at = InstantSchema.parse(new Date(this.ports.now()).toISOString());
    const marked = await hands.write(current => {
      const now = current.work.selfStart?.leadResumed;
      return now?.version !== before?.version || now?.at !== before?.at
        ? undefined
        : {
            ...current,
            work: { ...current.work, selfStart: { ...current.work.selfStart, leadResumed: { version, at } } },
          };
    });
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
    if (means.do !== 'wait') {
      const { do: _ask, ...trouble } = means;
      return await this.settle(task, version, { step: 'ask', ...trouble }, hands);
    }
    // It never ran, so the one resume of this yes is still there.
    return await this.settle(task, version, lookAgain(means.why, this.ports.now()), hands, unmarked);
  }

  private async settle(
    task: WorkTask,
    version: number,
    step: SettledStep,
    hands: OrderHands,
    also?: (current: WorkTask) => WorkTask,
  ): Promise<OrderDone> {
    switch (step.step) {
      case 'record': {
        const ran = (current: WorkTask): WorkTask => ({
          ...current,
          work: { ...current.work, selfStart: { ...current.work.selfStart, ran: version } },
        });
        return (await hands.close({ kind: 'done' }, ran)) ? 'started' : 'waits';
      }
      case 'cancel':
        return await this.cancel(hands, step.why);
      case 'later':
        return await this.later(task, version, step, hands, also);
      case 'ask':
        // The question first: an order that closed without one would wait for nobody. One that cannot be asked now is asked at the next look.
        try {
          await this.ports.ask(task, version, step);
        } catch (error) {
          const why = `${step.why}, and it could not be put on the agenda: ${wordsOf(error)}`;
          return await this.settle(task, version, lookLater(why, this.ports.now()), hands);
        }
        await hands.close({
          kind: 'refused',
          code: step.about === 'start' ? 'rounds-ask' : 'rounds-lead',
          why: step.why,
          // The owner may answer before this is written: whatever they do after what was read here ends the wait.
          after: task.history.at(-1)?.seq ?? 0,
        });
        return 'closed';
    }
  }

  /** Closes the order until its time. A wait with no end of its own is told to the owner once, after a day; it is looked at all the same. */
  private async later(
    task: WorkTask,
    version: number,
    step: LaterStep,
    hands: OrderHands,
    also: (current: WorkTask) => WorkTask = current => current,
  ): Promise<OrderDone> {
    const kept = task.work.selfStart?.stood;
    const before = kept?.version === version ? kept : undefined;
    const since = before?.since ?? InstantSchema.parse(new Date(this.ports.now()).toISOString());
    let told = before?.told === true;
    if (step.open === true && !told && this.ports.now() - Date.parse(since) >= TELL_AFTER_MS)
      told = await this.ports
        .ask(task, version, { why: `${step.why}, for a day now`, about: 'start', code: 'a-day', at: since })
        .then(
          () => true,
          // Not told yet, so it is tried again at the next look.
          () => false,
        );
    const stood = step.open === true ? { version, since, ...(told ? { told: true as const } : {}) } : undefined;
    const until = new Date(step.until).toISOString();
    await hands.close({ kind: 'refused', code: 'rounds-later', why: step.why, after: 0, until }, current =>
      withStood(also(current), stood),
    );
    return 'closed';
  }

  private async cancel(hands: OrderHands, why: string): Promise<OrderDone> {
    await hands.close({ kind: 'cancelled', why }, withStood);
    return 'closed';
  }
}
