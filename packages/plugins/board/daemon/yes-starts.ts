/**
 * THE OWNER'S YES IS THE START of a task nobody is on. A yes tells the task's lead to go on; with no lead at all, or one whose record is gone, that
 * line reached nobody and nothing began. Then the yes makes the very start the task's page has a button for (`start-on-task.ts`: its rules, its one
 * step per task, its refusals). A START COSTS MONEY, so it is written on the task before it is made, once per decision and kept across restarts: the same yes read again
 * starts nobody, also when the first ferret has ended since. A daemon that stops between the two started nobody, and the button is there. A lead that only stopped is
 * the rule of the lines (`line-rule.ts`): that one is started again or waited for, and never a second one.
 */
import { FerretIdSchema } from '@ferretry/core-ferrets/contract';
import type { Task, TaskId } from '../contract/index.ts';
import { NOBODY } from './lib/work/line-word.ts';
import type { StoppedLead } from './lib/work/lead-stop.ts';
import type { TellLead } from './tell-lead.ts';

export interface YesStartsNeeds {
  /** Whether the lead runs and how it ended; it throws while nobody can tell. */
  readonly lead: (ferret: string) => Promise<'running' | StoppedLead>;
  /** The owner's start; it throws its refusal in words. */
  readonly start: (task: TaskId, key: string) => Promise<{ readonly ferret: string }>;
  readonly tell: TellLead | undefined;
  /** Writes the note once per `requestId`; `false`: it was written before. */
  readonly noteOnce: (task: TaskId, text: string, requestId: string) => Promise<boolean>;
  /** Who has the task now, when that ferret runs. */
  readonly holder: (task: TaskId) => Promise<string | undefined>;
  readonly note: (task: TaskId, text: string, requestId: string) => Promise<void>;
  /** Puts on the task what the owner is to read there: the same key twice is once. */
  readonly leave: (task: TaskId, line: string, toRead: string, key: string) => Promise<void>;
}

/** Whether no lead hears a yes about this task: it has none, or its record is gone. A lead nobody can read now is no lead that is gone. */
export const nobodyLeads = async (lead: YesStartsNeeds['lead'], task: Pick<Task, 'owner'>): Promise<boolean> => {
  if (!FerretIdSchema.safeParse(task.owner).success) return true;
  const read = await lead(task.owner).catch(() => 'running' as const);
  return read !== 'running' && read.ended === 'gone';
};

/** `true`: nobody led the task, and the yes started a ferret, found who has it, or wrote on the task why it could not. */
export type YesStarts = (
  task: Pick<Task, 'id' | 'owner'>,
  line: string,
  sendId: string,
  /** What a ferret that is started now hears in place of `line`: its brief says the rest already. */
  started?: string,
) => Promise<boolean>;

const YES_STARTS = 'The owner’s yes starts a ferret on this task.';

const wordsOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export const yesStarts =
  (needs: YesStartsNeeds): YesStarts =>
  async (task, whole, sendId, started) => {
    if (!(await nobodyLeads(needs.lead, task))) return false;
    let ferret: string | undefined;
    let line = whole;
    try {
      const first = await needs.noteOnce(task.id, YES_STARTS, `board.yes-starts.${sendId}`);
      ferret = first ? (await needs.start(task.id, `yes:${sendId}`)).ferret : await needs.holder(task.id);
      if (first) line = started ?? whole;
    } catch (error) {
      await needs.note(
        task.id,
        `The owner said yes, and nobody goes on: ${wordsOf(error)}`.slice(0, 2000),
        `board.yes-start.${sendId}`,
      );
      await needs.leave(
        task.id,
        `You approved its plan, ${NOBODY}`,
        `Nobody leads this task, and no ferret could be started for it: ${wordsOf(error)}\n\nYour yes stands. To go on, press the start button on this page, or ask a ferret of yours to take the task over.`,
        `yes-start:${sendId}`,
      );
      return true;
    }
    if (ferret === undefined) return true;
    try {
      // Whoever has it now, a new ferret or one that was put on it before, hears what the owner said yes to.
      await needs.tell?.(ferret, line, sendId);
    } catch (error) {
      await needs.note(
        task.id,
        `A ferret has this task since the owner’s yes, but the board could not tell it (${wordsOf(error)}); write it a line: ${line}`.slice(
          0,
          2000,
        ),
        `board.yes-untold.${sendId}`,
      );
      await needs.leave(
        task.id,
        'Its ferret could not be told what you answered.',
        `A ferret has this task since your yes, and the message to it did not go out. Write it a line: ${line}`,
        `yes-untold:${sendId}`,
      );
    }
    return true;
  };
