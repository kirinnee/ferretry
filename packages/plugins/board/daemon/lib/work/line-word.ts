/** What is said when an answer of the owner's to a plan reached nobody, because the ferret it is for is gone or may not be started by it (`lead-lines.ts`). */
import { formatTaskRef, type HeldLine, type Task } from '../../../contract/index.ts';
import type { LeadStop } from './lead-stop.ts';
import type { RoadWord } from './one-road.ts';
import { wholeName } from './whole-words.ts';

/** How much of a task's name the first line takes: more is left out, never cut. */
const NAME_ROOM = 70;
const LINES = 'lead-line:';
/** Whether an answer is to an item about such a line, from before this rule. It offered "Got it" only, so there is nothing to apply. */
export const isLineEntry = (entry: string): boolean => entry.startsWith(LINES);

export const NOBODY = 'and no ferret goes on with it.';
/** Whether what stands on a task says this, and nothing beside it. */
export const isUnheardLine = (line: string | undefined): boolean => line?.endsWith(NOBODY) ?? false;

/** Who ended it, for a ferret: the owner's own page says "you" of the same. */
const ENDED: Readonly<Record<string, string>> = {
  gone: 'it is gone',
  'your-stop': 'the owner stopped it, so do not start it',
  warden: 'the Warden stopped it',
  closed: 'its terminal was closed',
};

export interface LineFacts {
  /** What its ferret is called, when it has a name. */
  readonly ferret: string | undefined;
  /** Whether the answer goes to it by itself once it runs. */
  readonly kept: boolean;
  /** Puts it on the task: one line, and what the owner reads there. */
  readonly put: (line: string, toRead: string, key: string) => Promise<void>;
}

/** The one trouble, by its name: the same stop of the same ferret is said once. */
export const lineKey = (held: Pick<HeldLine, 'task' | 'version' | 'verb'>, stop: LeadStop): string =>
  `${LINES}${held.task}:v${String(held.version)}:${held.verb}:${stop.code}${stop.at === undefined ? '' : `:${String(Date.parse(stop.at))}`}`;

export const lineWord = (task: Task, held: HeldLine, stop: LeadStop, { ferret, kept, put }: LineFacts): RoadWord => {
  const key = lineKey(held, stop);
  const ref = formatTaskRef(task);
  const approved = held.verb === 'approve';
  const plan = `version ${String(held.version)} of its plan`;
  const its = ferret ?? 'its ferret';
  const goesOn = kept
    ? `It gets the answer by itself once it runs again.`
    : `The answer could not be kept for it: it stands on ${ref}.`;
  return {
    task: task.id,
    key,
    since: stop.at ?? task.createdAt,
    ferret: task.owner,
    what: `what the owner said about ${plan} (${approved ? 'yes' : 'changes'}) has not reached its ferret: ${stop.code}`,
    line: '',
    leadLine: async name =>
      [
        `The owner ${approved ? 'approved' : 'asked for changes to'} the plan of ${ref} (${task.title}), and ${name} does not go on with it: ${ENDED[stop.code] ?? 'it was stopped'}.`,
        `You are above ${name}, so you decide how the work goes on: take ${ref} over, give it to another ferret of yours, or tell the owner on an item of yours what is in the way.`,
        stop.code === 'gone' ? `Their answer stands on ${ref} (fy task show ${ref.slice(1)}).` : goesOn,
      ].join(' '),
    // It may not be started by the answer: that is why the answer waits.
    notItself: true,
    onlyToRead: true,
    settled: async () => false,
    leave: async () =>
      await put(
        `You ${approved ? 'approved its plan' : 'asked for changes to its plan'}, ${NOBODY}`,
        [
          `${approved ? 'You approved the plan of' : 'You asked for changes to the plan of'} ${wholeName(task.title, NAME_ROOM) ?? 'this task'}, but ${its} ${stop.code === 'gone' ? 'is gone' : 'does not run'}.`,
          `Why: ${stop.why}.`,
          stop.code === 'gone'
            ? 'To go on, ask a ferret you started yourself in this project to take this task over: it goes on from where it stands.'
            : `To go on, open ${ferret === undefined ? 'the page of its ferret' : `${ferret}'s page`} and press Resume${kept ? ': it then gets your answer and goes on.' : ', and write it what you decided, because your answer could not be kept for it.'}`,
        ].join('\n\n'),
        key,
      ),
  };
};
