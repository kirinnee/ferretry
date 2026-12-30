/**
 * A PLAN OR A DESIGN NOBODY SHOWED (docs/board.md "The yes stands on the ferret's item"). The question for the owner's yes is seen only on an open item
 * of the ferret that leads the task, and the answer of that ferret's own command says so. Where no item shows it:
 *
 *   1. ten minutes after its turn ended the ferret hears it ONCE more;
 *   2. ten minutes later, or at once when that ferret has ended for good, the owner gets ONE plain notice that opens the task's page. The Approve is there.
 *
 * Nothing here says yes, moves a task or raises the question itself. The second word leaves a line in the task's story, written before it is sent, so a restart
 * forgets nothing; the notice is known by its key. Whatever cannot be read says nothing now, but never for longer than an hour.
 */
import { formatTaskRef, type Task, type TaskId } from '../../../contract/index.ts';

/** One open question for a yes, and whether anybody can see it. */
export interface YesQuestion {
  /** Its number on the agenda. */
  readonly id: string;
  readonly of: 'spec' | 'design';
  readonly task: TaskId;
  readonly version: number;
  /** When it was asked, in milliseconds. */
  readonly askedAt: number;
  /** It stands on an open item, or it is one of before this rule and stands alone: the owner sees it. */
  readonly seen: boolean;
}

/** How the ferret that leads the task stands. */
export type LeadStands =
  /** It works, or it is starting. */
  | { readonly is: 'working' }
  /** Its turn ended, or it stopped in a way that is no end for good. */
  | { readonly is: 'resting' | 'stopped'; readonly since: number }
  /** It said it is done, or there is no record of it. */
  | { readonly is: 'over' };

const WAIT_MS = 10 * 60_000;
/** A turn that never ends, or a ferret nobody can read, hides a question no longer than this. */
const AT_MOST_MS = 60 * 60_000;

/** What is due for a question nobody sees. `toldAt`: when its ferret heard the second word; `lead` is missing while nobody can tell. */
export const dueFor = (
  question: Pick<YesQuestion, 'askedAt'>,
  lead: LeadStands | undefined,
  toldAt: number | undefined,
  now: number,
): 'nothing' | 'tell' | 'notice' => {
  if (lead?.is === 'over') return 'notice';
  const waited = now - (toldAt ?? question.askedAt);
  if (waited >= AT_MOST_MS)
    return toldAt === undefined && (lead?.is === 'working' || lead?.is === 'resting') ? 'tell' : 'notice';
  if (lead === undefined || lead.is === 'working' || waited < WAIT_MS || now - lead.since < WAIT_MS) return 'nothing';
  // A stopped ferret is started for nothing: the owner hears it.
  return toldAt === undefined && lead.is === 'resting' ? 'tell' : 'notice';
};

const TOLD = 'told its ferret once more that the owner cannot see';
const toldNote = (question: YesQuestion): string =>
  `${TOLD} the question about ${question.of} version ${String(question.version)} (^${question.id})`;

/** When the second word about this question went out, read from the story. */
const toldAtOf = (task: Pick<Task, 'history'>, question: YesQuestion): number | undefined => {
  const line = task.history.findLast(
    event => event.type === 'note' && event.actor.kind === 'daemon' && event.text === toldNote(question),
  );
  return line === undefined ? undefined : Date.parse(line.at);
};

/** The second word: what is missing, and the one thing to do. */
export const secondWord = (task: Pick<Task, 'id'>, question: Pick<YesQuestion, 'of' | 'version'>): string => {
  const ref = formatTaskRef(task);
  return [
    `The ${question.of} of ${ref} (version ${String(question.version)}) waits for the owner's yes, and the owner cannot see it: no open item of yours names ${ref}.`,
    `Put ${ref} into the links of the item it belongs to, or raise one for it (fy agenda add). The whole text and Approve then stand on that item by themselves: write no yes or no of your own for it.`,
  ].join(' ');
};

export interface NotShownPorts {
  readonly questions: {
    /** Every open question for a yes to a plan or a design. */
    open(): Promise<readonly YesQuestion[]>;
    /** Raises the notice about a question, or finds the one there was: never a second. */
    notice(question: YesQuestion, task: Task, runs: boolean): Promise<void>;
    /** Closes the notices whose question is not one of these. */
    keepOnly(questions: ReadonlySet<string>): Promise<void>;
  };
  readonly get: (id: TaskId) => Promise<Task | undefined>;
  /** `undefined`: nobody can tell now. */
  readonly lead: (ferret: string) => Promise<LeadStands | undefined>;
  readonly note: (id: TaskId, text: string, requestId: string) => Promise<void>;
  /** One message to a ferret, once per key. */
  readonly tell: (ferret: string, text: string, key: string, task: TaskId) => Promise<void>;
  readonly nowMs: () => number;
  readonly warn: (message: string) => void;
}

export class NotShown {
  constructor(private readonly ports: NotShownPorts) {}

  /** On the Board's clock. It never rejects: what fails is tried again the next time. */
  async look(): Promise<void> {
    try {
      const hidden = (await this.ports.questions.open()).filter(question => !question.seen);
      // Shown, answered or taken back: the notice about it says nothing true any more.
      await this.ports.questions.keepOnly(new Set(hidden.map(question => question.id)));
      for (const question of hidden)
        await this.one(question).catch((error: unknown) => this.failed(`&${question.task}`, error));
    } catch (error) {
      this.failed('any task', error);
    }
  }

  private async one(question: YesQuestion): Promise<void> {
    const task = await this.ports.get(question.task);
    // One whose task is dropped or gone is taken back elsewhere (`dropped-asks.ts`).
    if (task === undefined || task.dropped !== null) return;
    const lead = await this.ports.lead(task.owner);
    const due = dueFor(question, lead, toldAtOf(task, question), this.ports.nowMs());
    if (due === 'nothing') return;
    if (due === 'notice') {
      await this.ports.questions.notice(question, task, lead?.is === 'working' || lead?.is === 'resting');
      return;
    }
    const key = `not-shown-${question.id}`;
    await this.ports.note(task.id, toldNote(question), `board.${key}`);
    await this.ports.tell(task.owner, secondWord(task, question), key, task.id);
  }

  private failed(what: string, error: unknown): void {
    this.ports.warn(`whether the owner sees the question about ${what} was not looked at: ${String(error)}`);
  }
}
