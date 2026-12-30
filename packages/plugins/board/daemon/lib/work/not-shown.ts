/**
 * A PLAN OR A DESIGN NOBODY SHOWED (docs/board.md "The yes stands on the ferret's item"). The question for the owner's yes is seen only on an open item
 * of the ferret that leads the task, and the answer of that ferret's own command says so. Where no item shows it:
 *
 *   1. the ferret hears it ONCE more: a minute after its turn ended, or, while it works on, ten minutes after the question went out of sight;
 *   2. ten minutes later, when it does nothing, or at once when it has ended for good, the owner gets ONE plain notice that opens the task's page. The Approve
 *      is there. Thirty minutes after the question went out of sight the notice comes, whatever the ferret does.
 *
 * A question whose item the owner answered with words RESTS: its button is away until the ferret writes that item again. Nobody sees it then either, so the
 * same holds. Every time a question goes out of sight counts anew; only the owner's own Got it keeps the notice away.
 *
 * A question whose yes is the LEAD'S to give (docs/board.md "Who says yes to a plan") gets step 1 alone: that ferret decides, and the owner is told nothing. One
 * that came to the owner by a rule of before is the lead's from now on, and the ferret hears that once, also when it stands on an item.
 *
 * Nothing here says yes, moves a task or raises the question itself. The second word leaves a line in the task's story, written before it is sent, so a restart
 * forgets no word; the notice is known by its key. Whatever cannot be read says nothing now, but never for longer than that.
 */
import { formatTaskRef, type Task, type TaskId } from '../../../contract/index.ts';
import { putItUp, yoursToSay } from './seen-words.ts';

/** One open question for a yes, and whether anybody can see it. */
export interface YesQuestion {
  /** Its number on the agenda. */
  readonly id: string;
  readonly of: 'spec' | 'design';
  readonly task: TaskId;
  readonly version: number;
  /** When it was asked, in milliseconds. */
  readonly askedAt: number;
  /**
   * `seen`: it stands on an item with its button, or it is one of before this rule and stands alone. `alone`: no item shows it. `rests`: the owner answered the
   * item it stands on, and that item was not written since.
   */
  readonly stands: 'seen' | 'alone' | 'rests';
}

/** How the ferret that leads the task stands. */
export type LeadStands =
  /** It works, or it is starting. */
  | { readonly is: 'working' }
  /** Its turn ended, or it stopped in a way that is no end for good. */
  | { readonly is: 'resting' | 'stopped'; readonly since: number }
  /** It said it is done, or there is no record of it. */
  | { readonly is: 'over' };

/** A turn that ended without showing it will not show it: the ferret has a moment to begin the next one, no more. */
const RESTED_MS = 60_000;
const WAIT_MS = 10 * 60_000;
/** A turn that never ends, or a ferret nobody can read, hides a question no longer than this. */
const AT_MOST_MS = 30 * 60_000;

/** What is due for a question nobody sees. `toldAt`: when its ferret heard the second word; `lead` is missing while nobody can tell. */
export const dueFor = (
  /** Since when nobody sees it. */
  hiddenSince: number,
  lead: LeadStands | undefined,
  toldAt: number | undefined,
  now: number,
): 'nothing' | 'tell' | 'notice' => {
  if (lead?.is === 'over') return 'notice';
  const hidden = now - hiddenSince;
  if (toldAt === undefined && (lead?.is === 'working' || lead?.is === 'resting')) {
    const rested = lead.is === 'resting' && Math.min(hidden, now - lead.since) >= RESTED_MS;
    return rested || hidden >= WAIT_MS ? 'tell' : 'nothing';
  }
  // Told, or nobody to tell: a stopped ferret is started for nothing. The one that was told has ten minutes, also after a time in which nobody could look.
  if (now - (toldAt ?? hiddenSince) < WAIT_MS) return 'nothing';
  if (hidden >= AT_MOST_MS) return 'notice';
  return lead === undefined || lead.is === 'working' || now - lead.since < WAIT_MS ? 'nothing' : 'notice';
};

const TOLD = 'told its ferret once more that the owner cannot see';
const toldNote = (question: YesQuestion): string =>
  `${TOLD} the question about ${question.of} version ${String(question.version)} (^${question.id})`;

/** How often the second word about this question went out, and when last, read from the story. */
const toldOf = (
  task: Pick<Task, 'history'>,
  question: YesQuestion,
): { readonly times: number; readonly at?: number } => {
  const lines = task.history.filter(
    event => event.type === 'note' && event.actor.kind === 'daemon' && event.text === toldNote(question),
  );
  const last = lines.at(-1);
  return last === undefined ? { times: 0 } : { times: lines.length, at: Date.parse(last.at) };
};

/** The second word: what is missing, and the one thing to do. */
const secondWord = (task: Pick<Task, 'id'>, question: Pick<YesQuestion, 'of' | 'version' | 'stands'>): string => {
  const ref = formatTaskRef(task);
  const waits = `The ${question.of} of ${ref} (version ${String(question.version)}) waits for the owner's yes, and the owner cannot see it:`;
  if (question.stands === 'rests')
    return [
      `${waits} they answered your item that names ${ref}, and Approve is away until you write that item again.`,
      'Write it again with what is true now (fy agenda put): Approve then stands on it by itself. Words are no yes: write no yes or no of your own for it.',
    ].join(' ');
  return [`${waits} no open item of yours names ${ref}.`, putItUp(task.id)].join(' ');
};

/** What the lead hears about a yes that is its own to give. */
const leadsWord = (task: Pick<Task, 'id'>, question: Pick<YesQuestion, 'of' | 'version' | 'stands'>): string =>
  `The ${question.of} of ${formatTaskRef(task)} (version ${String(question.version)}) has no yes yet. ${question.stands === 'seen' ? `${yoursToSay(question.of, task.id, undefined)} It stands on your item as well: the owner can still press there.` : yoursToSay(question.of, task.id, 'nowhere')}`;

export interface NotShownPorts {
  /** Whose yes a question waits for, by the rules of now. `changed`: until this moment it was the owner's. */
  readonly whose: (question: YesQuestion, task: Task) => Promise<{ readonly yes: 'owner' | 'lead'; readonly changed?: true }>;
  readonly questions: {
    /** Every open question for a yes to a plan or a design. */
    open(): Promise<readonly YesQuestion[]>;
    /** Raises the notice about a question, or finds the one that is open or that the owner closed: never a second beside it. */
    notice(question: YesQuestion, task: Task, runs: boolean): Promise<void>;
    /** Says who leads the task of a question now. `true`: another ferret than before. */
    ledBy(question: YesQuestion, task: Task): Promise<boolean>;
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
  /** When each open question was last seen on an item, or went to another lead: what came before that is over. Kept while the daemon runs; after a start the time it was asked counts. */
  private readonly lastSeen = new Map<string, number>();

  /** When the word about each question went out, for a story that has grown past what is read of it: a word that is forgotten would keep the notice away for good. */
  private readonly toldAt = new Map<string, number>();

  /** One look at a time: the clock's and one after a task changed hands say nothing twice. */
  private looking: Promise<void> = Promise.resolve();

  constructor(private readonly ports: NotShownPorts) {}

  /** On the Board's clock, and when a task has another lead. It never rejects: what fails is tried again the next time. */
  async look(): Promise<void> {
    this.looking = this.looking.then(async () => await this.once());
    await this.looking;
  }

  private async once(): Promise<void> {
    try {
      const open = await this.ports.questions.open();
      const here = new Set(open.map(question => question.id));
      for (const id of this.lastSeen.keys()) if (!here.has(id)) this.lastSeen.delete(id);
      for (const id of this.toldAt.keys()) if (!here.has(id)) this.toldAt.delete(id);
      const hidden = open.filter(question => question.stands !== 'seen');
      for (const question of open) if (question.stands === 'seen') this.lastSeen.set(question.id, this.ports.nowMs());
      // Shown, answered or taken back: the notice about it says nothing true any more.
      await this.ports.questions.keepOnly(new Set(hidden.map(question => question.id)));
      for (const question of open)
        await this.one(question).catch((error: unknown) => this.failed(`&${question.task}`, error));
    } catch (error) {
      this.failed('any task', error);
    }
  }

  private async one(question: YesQuestion): Promise<void> {
    const task = await this.ports.get(question.task);
    // One whose task is dropped or gone is taken back elsewhere (`dropped-asks.ts`).
    if (task === undefined || task.dropped !== null) return;
    // The task was handed on, or the question is one of before this rule: it goes to an item of the ferret that leads the task now, when one names it. Where it
    // stands then is read at the next look.
    if (await this.ports.questions.ledBy(question, task)) {
      this.lastSeen.set(question.id, this.ports.nowMs());
      return;
    }
    const { yes, changed } = await this.ports.whose(question, task);
    if (question.stands === 'seen' && changed !== true) return;
    const hiddenSince = Math.max(question.askedAt, this.lastSeen.get(question.id) ?? 0);
    const told = toldOf(task, question);
    const last = Math.max(told.at ?? 0, this.toldAt.get(question.id) ?? 0);
    const toldAt = last >= hiddenSince ? last : undefined;
    const lead = await this.ports.lead(task.owner);
    const due = changed === true ? 'tell' : dueFor(hiddenSince, lead, toldAt, this.ports.nowMs());
    if (due === 'nothing' || (due === 'notice' && yes === 'lead')) return;
    if (due === 'notice') {
      // One nobody can read is not said to have stopped: nobody knows it.
      await this.ports.questions.notice(question, task, lead?.is !== 'stopped' && lead?.is !== 'over');
      return;
    }
    const key = `not-shown-${question.id}-${String(told.times + 1)}`;
    await this.ports.note(task.id, toldNote(question), `board.${key}`);
    await this.ports.tell(task.owner, yes === 'lead' ? leadsWord(task, question) : secondWord(task, question), key, task.id);
    this.toldAt.set(question.id, this.ports.nowMs());
  }

  private failed(what: string, error: unknown): void {
    this.ports.warn(`whether the owner sees the question about ${what} was not looked at: ${String(error)}`);
  }
}
