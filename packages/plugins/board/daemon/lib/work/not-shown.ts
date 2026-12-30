/**
 * A PLAN OR A DESIGN NOBODY SHOWED (docs/board.md "The yes stands on the ferret's item"). The question for the owner's yes is seen only on an open item
 * of the ferret that leads the task, and the answer of that ferret's own command says so. Where no item shows it, the Board raises NOTHING for the owner
 * (the owner's rule: the Board tells a ferret and the ferret decides). It goes along the one road (`one-road.ts`):
 *
 *   1. when the ferret that leads the task has had a moment to show it (a minute after its turn ended, ten minutes while it works on), or at once when it
 *      has stopped or ended, the ferret hears it ONCE, and one that ended by itself is started for it;
 *   2. it did nothing in ten minutes, or it cannot hear: the nearest ferret above it that can, once;
 *   3. nobody is left, or that one did nothing either: it stands on the TASK, where the owner reads it and finds the whole plan and Approve.
 *
 * A question on an item that the owner answered RESTS: the item sleeps, off the agenda, until the ferret writes it again. Nobody sees it then either, so the
 * same holds. Every time a question goes out of sight counts anew; only the owner's own Got it keeps it away.
 *
 * A question whose yes is the LEAD'S to give (docs/board.md "Who says yes to a plan") is only said to that ferret, once: it decides, and the owner hears
 * nothing. Only where no ferret can hear it, the lead or one above it, does the task say so to the owner: a plan nobody can say yes to would wait for ever. When
 * its lead runs again it hears that once more, and the line goes off the task. One that came to the owner by a rule of before is the lead's from now on, and its ferret hears that also when it stands on an item.
 *
 * Nothing here says yes, moves a task or raises a question itself.
 */
import { formatTaskRef, type Task, type TaskId, unreadOf } from '../../../contract/index.ts';
import { ROAD_OLD_MS, type Road, type RoadWord } from './one-road.ts';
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

/**
 * Whether the road for a question nobody sees begins now. `hiddenSince`: since when nobody sees it; `lead` is missing while nobody can tell. A ferret that
 * works or rests has a moment to show it itself; one that stopped or ended has none (the road passes it over for its lead).
 */
export const beginsFor = (hiddenSince: number, lead: LeadStands | undefined, now: number): boolean => {
  if (lead?.is === 'over' || lead?.is === 'stopped') return true;
  const hidden = now - hiddenSince;
  if (lead?.is === 'resting' && Math.min(hidden, now - lead.since) >= RESTED_MS) return true;
  return hidden >= WAIT_MS;
};

/** The second word: what is missing, and the one thing to do. */
const secondWord = (task: Pick<Task, 'id'>, question: Pick<YesQuestion, 'of' | 'version' | 'stands'>): string => {
  const ref = formatTaskRef(task);
  const waits = `The ${question.of} of ${ref} (version ${String(question.version)}) waits for the owner's yes, and the owner cannot see it:`;
  if (question.stands === 'rests')
    return [
      `${waits} they answered your item that names ${ref}, and it sleeps until you write it again.`,
      'Write it again with what is true now (fy agenda put): it is back on the agenda then, with Approve on it. Words are no yes: write no yes or no of your own for it.',
    ].join(' ');
  return [`${waits} no open item of yours names ${ref}.`, putItUp(task.id)].join(' ');
};

/** The same for the ferret above: whose task it is, and what to do. */
const leadWord = (
  task: Pick<Task, 'id'>,
  question: Pick<YesQuestion, 'of' | 'version' | 'stands'>,
  name: string,
): string => {
  const ref = formatTaskRef(task);
  const waits = `The ${question.of} of ${ref} (version ${String(question.version)}), which ${name} leads, waits for the owner's yes, and the owner cannot see it:`;
  return question.stands === 'rests'
    ? `${waits} they answered an item that names ${ref}, and it sleeps until it is written again. Ask ${name} to write it again, or write it yourself (fy agenda put). Words are no yes.`
    : `${waits} no open item names ${ref}. Ask ${name} to put it up, or do it yourself. ${putItUp(task.id)}`;
};

/** What is left on the task when nobody did it: one line, and what the owner reads when he opens the task. */
const leftLine = (question: Pick<YesQuestion, 'of'>): string =>
  `A ${question.of} waits for your yes. Approve is on this page.`;
const leftText = (question: Pick<YesQuestion, 'of' | 'version'>): string =>
  `No ferret showed you the ${question.of} (version ${String(question.version)}) when it was written. The whole ${question.of} is on this page, with Approve while it is open.`;
/** The same where the yes is its lead's to give, and no ferret can be told. */
const leadLeftLine = (question: Pick<YesQuestion, 'of'>): string =>
  `A ${question.of} waits for a yes, and no ferret runs that could say it. Approve is on this page.`;
const leadLeftText = (question: Pick<YesQuestion, 'of' | 'version'>): string =>
  `The ferret that leads this task decides who says yes to the ${question.of} (version ${String(question.version)}), and neither it nor one above it can be told now. Say yes yourself, or start a ferret for the task. The whole ${question.of} is on this page, with Approve while it is open.`;
/** Whether a mark says that a plan or a design waits, and nothing else. */
const isMarkOf = (of: YesQuestion['of'], line: string): boolean =>
  line === leftLine({ of }) || line === leadLeftLine({ of });
const isMark = (line: string): boolean => isMarkOf('spec', line) || isMarkOf('design', line);
const noYesYet = (task: Pick<Task, 'id'>, question: Pick<YesQuestion, 'of' | 'version'>): string =>
  `The ${question.of} of ${formatTaskRef(task)} (version ${String(question.version)}) has no yes yet`;
/** What the lead hears about a yes that is its own to give. `items`: a ferret has items to show it on. */
const leadsWord = (
  task: Pick<Task, 'id'>,
  question: Pick<YesQuestion, 'of' | 'version' | 'stands'>,
  items: boolean,
): string => {
  const seen = question.stands === 'seen';
  const own = yoursToSay(question.of, task.id, items && !seen ? 'nowhere' : undefined);
  return `${noYesYet(task, question)}. ${own}${seen ? ' It stands on your item as well: the owner can still press there.' : ''}`;
};

export interface NotShownPorts {
  /** Whose yes a question waits for, by the rules of now. `changed`: until this moment it was the owner's. */
  readonly whose: (
    question: YesQuestion,
    task: Task,
  ) => Promise<{ readonly yes: 'owner' | 'lead'; readonly changed?: true }>;
  readonly questions: {
    /** Every open question for a yes to a plan or a design. */
    open(): Promise<readonly YesQuestion[]>;
    /** Says who leads the task of a question now. `true`: another ferret than before. */
    ledBy(question: YesQuestion, task: Task): Promise<boolean>;
  };
  readonly get: (id: TaskId) => Promise<Task | undefined>;
  /** `undefined`: nobody can tell now. */
  readonly lead: (ferret: string) => Promise<LeadStands | undefined>;
  /** The one road: one look for every question that is due. */
  readonly road: Road['look'];
  /** Puts a line on the task, where the owner finds it: `line` is what the list says, `toRead` what he reads there. Twice must be as once. */
  readonly leave: (task: TaskId, line: string, toRead: string, key: string) => Promise<void>;
  /** Ends every mark that says one of these lines and nothing else, on every task but these. */
  readonly over: (mine: (line: string) => boolean, still: ReadonlySet<string>, why: string) => Promise<void>;
  /** The line that stands on a task for the owner to read, and its end; twice is as once. */
  readonly line: (task: TaskId) => Promise<string | undefined>;
  readonly end: (task: TaskId, why: string) => Promise<void>;
  /** Whether the Agenda is on: where it is off no ferret has an item to show a plan on, so none is told to. */
  readonly itemsOn: () => boolean;
  readonly nowMs: () => number;
  readonly warn: (message: string) => void;
}

/** A word for the road, and what is done as soon as somebody has it. */
interface Said {
  readonly word: RoadWord;
  readonly heard?: () => Promise<void>;
}

export class NotShown {
  /** When each open question was last seen on an item, or went to another lead: what came before that is over. Kept while the daemon runs; after a start the time it was asked counts. */
  private readonly lastSeen = new Map<string, number>();

  /** The questions that became their lead's to answer since the daemon runs: that is said also while an item shows them. */
  private readonly nowTheirs = new Set<string>();

  /** One look at a time: the clock's and one after a task changed hands say nothing twice. */
  private looking: Promise<void> = Promise.resolve();

  constructor(private readonly ports: NotShownPorts) {}

  /** On the Board's clock, and when a task has another lead. It never rejects: what fails is tried again the next time. */
  async look(): Promise<void> {
    this.looking = this.looking.then(async () => await this.once());
    await this.looking;
  }

  /**
   * The question about this task's plan or design is over: a yes, a change, a "not now" or a newer version, whoever said it and wherever. What the owner reads on the
   * task ends in the same act, not at the next look, which stays for whatever is missed here. It never rejects: a yes does not fail for a line.
   */
  async answered(task: TaskId, of: YesQuestion['of']): Promise<void> {
    try {
      const line = await this.ports.line(task);
      if (line !== undefined && isMarkOf(of, line)) await this.ports.end(task, 'it was answered');
    } catch (error) {
      this.failed(`&${task}`, error);
    }
  }

  private async once(): Promise<void> {
    try {
      const open = await this.ports.questions.open();
      const here = new Set(open.map(question => question.id));
      for (const id of this.lastSeen.keys()) if (!here.has(id)) this.lastSeen.delete(id);
      for (const id of this.nowTheirs) if (!here.has(id)) this.nowTheirs.delete(id);
      for (const question of open) if (question.stands === 'seen') this.lastSeen.set(question.id, this.ports.nowMs());
      // What the owner reads on a task is true only while nobody shows the question: a yes, or an item that shows it after all, takes the mark off.
      const still = new Set<string>(open.filter(question => question.stands !== 'seen').map(question => question.task));
      await this.ports.over(isMark, still, 'it is shown now').catch((error: unknown) => this.failed('any task', error));
      const said: Said[] = [];
      for (const question of open) {
        const one = await this.one(question).catch((error: unknown) => this.failed(`&${question.task}`, error));
        if (one !== undefined) said.push(one);
      }
      if (said.length === 0) return;
      const ends = await this.ports.road(said.map(({ word }) => word));
      for (const { word, heard } of said)
        if (ends.get(word.key) === 'settled')
          await heard?.().catch((error: unknown) => this.failed(`&${word.task}`, error));
    } catch (error) {
      this.failed('any task', error);
    }
  }

  /** What the road has to say about one question, when it is due. */
  private async one(question: YesQuestion): Promise<Said | undefined> {
    const task = await this.ports.get(question.task);
    // One whose task is dropped or gone is taken back elsewhere (`dropped-asks.ts`).
    if (task === undefined || task.dropped !== null) return undefined;
    // The task was handed on, or the question is one of before this rule: it goes to an item of the ferret that leads the task now, when one names it. Where it
    // stands then is read at the next look.
    if (await this.ports.questions.ledBy(question, task)) {
      this.lastSeen.set(question.id, this.ports.nowMs());
      return undefined;
    }
    const { yes, changed } = await this.ports.whose(question, task);
    if (changed === true) this.nowTheirs.add(question.id);
    const news = this.nowTheirs.has(question.id);
    if (question.stands === 'seen' && !news) return undefined;
    const again = yes === 'lead' ? await this.runsAgain(question, task) : undefined;
    if (again !== undefined) return again;
    const hiddenSince = Math.max(question.askedAt, this.lastSeen.get(question.id) ?? 0);
    // With the Agenda off nobody can show it on an item: one that is the owner's goes to the task at once.
    const forNobody = yes === 'owner' && !this.ports.itemsOn();
    if (!news && !forNobody && !beginsFor(hiddenSince, await this.ports.lead(task.owner), this.ports.nowMs()))
      return undefined;
    // Out of sight for long: whoever runs hears it, and nobody is started for it.
    const stale = this.ports.nowMs() - hiddenSince > ROAD_OLD_MS;
    if (yes === 'lead') return { word: this.leads(question, task, news || stale) };
    // Every time it goes out of sight is an occasion of its own.
    const key = `not-shown:${question.id}:${String(hiddenSince)}`;
    const word: RoadWord = {
      task: task.id,
      key,
      since: new Date(hiddenSince).toISOString(),
      ferret: task.owner,
      what: `the owner cannot see the ${question.of} of ${formatTaskRef(task)} (version ${String(question.version)})`,
      line: secondWord(task, question),
      leadLine: async name => leadWord(task, question, name),
      ...(forNobody ? { forNobody: true as const } : stale ? { startsNobody: true as const } : {}),
      // A word is made only for a hidden question, and the road runs right after this look: nothing is read again for it.
      settled: async () => false,
      leave: async () => await this.ports.leave(task.id, leftLine(question), leftText(question), key),
    };
    return { word };
  }

  /**
   * The task says that no ferret runs that could say this yes, and its lead runs: it hears once more that it decides, and then the line goes. The word is
   * counted from that line, so a restart says it no second time.
   */
  private async runsAgain(question: YesQuestion, task: Task): Promise<Said | undefined> {
    const line = leadLeftLine(question);
    const left = unreadOf(task);
    if (left?.note !== line) return undefined;
    const lead = await this.ports.lead(task.owner);
    if (lead?.is !== 'working' && lead?.is !== 'resting') return undefined;
    const first = this.leads(question, task, true);
    return {
      word: {
        ...first,
        key: `${first.key}:again:${left.since}`,
        since: left.since,
        what: `${first.what}; it runs again`,
      },
      heard: async () => {
        // Another line may stand there by now: that one is not this rule's to end.
        if ((await this.ports.line(task.id)) === line)
          await this.ports.end(task.id, 'its lead runs again and decides who says yes');
      },
    };
  }

  /** The word about a yes that is its lead's to give: said once, whatever becomes of its item, and nothing is waited for. `old`: nobody is started for it. */
  private leads(question: YesQuestion, task: Task, old: boolean): RoadWord {
    const key = `not-shown:whose-yes:${question.id}`;
    return {
      task: task.id,
      key,
      since: new Date(question.askedAt).toISOString(),
      ferret: task.owner,
      what: `the ${question.of} of ${formatTaskRef(task)} (version ${String(question.version)}) has no yes yet, and its lead decides who says it`,
      line: leadsWord(task, question, this.ports.itemsOn()),
      leadLine: async name =>
        `${name} wrote it, and you lead ${name}. ${noYesYet(task, question)}. ${yoursToSay(question.of, task.id, this.ports.itemsOn() ? 'nowhere' : undefined)}`,
      onlyToRead: true,
      ...(old ? { startsNobody: true } : {}),
      settled: async () => !(await this.ports.questions.open()).some(each => each.id === question.id),
      leave: async () => {
        if (question.stands !== 'seen')
          await this.ports.leave(task.id, leadLeftLine(question), leadLeftText(question), key);
      },
    };
  }

  private failed(what: string, error: unknown): undefined {
    this.ports.warn(`whether the owner sees the question about ${what} was not looked at: ${String(error)}`);
    return undefined;
  }
}
