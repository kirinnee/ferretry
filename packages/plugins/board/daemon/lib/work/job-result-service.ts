/**
 * WHO TELLS THE OWNER THE RESULT OF A JOB, AND WHEN (`job-result.ts` is the rule). A move of a task to its end puts it on a short list; once
 * its ferret is through (it is not in a turn, half a minute has passed since its last turn ended, or it has had long enough) the Board looks whether
 * an item tells the owner. If none does, the ferret is told, then a ferret above it, and with nobody left the result stands on the task until he read it
 * (`one-road.ts`): the Board raises NO item of its own. A turn end only NOTES that quiet: the agenda reminder that follows a turn without an
 * item makes the ferret raise its own, and the Board must not start it for the same thing beside that.
 *
 * Nothing is stored here: who was told is in the task's story, and an item from before this rule is known by its raise key and stays as it was.
 */
import { formatTaskRef, type Task, type TaskId, unreadOf } from '../../../contract/index.ts';
import { effectiveAssignee } from '../board/index.ts';
import { COMMIT_ORDER, type ItemFact } from '@ferretry/core-asks/contract/v2';
import { missingFact } from './not-committed.ts';
import type { NoRoundsWhy } from './review-gate.ts';
import {
  closingWords,
  type Finish,
  finishOf,
  isHisJob,
  isTiny,
  type OwnItem,
  plainWords,
  resultEntry,
  resultWords,
  roomForResult,
  shownFrom,
  tellsResult,
  toldEarlier,
} from './job-result.ts';
import { ROAD_OLD_MS, type Road, type RoadEnd, type RoadWord } from './one-road.ts';

export interface ResultPorts {
  readonly get: (id: TaskId) => Promise<Task | undefined>;
  /** Every task that is finished; read once after a start, for what ended just before it. */
  readonly finished: () => Promise<readonly Task[]>;
  readonly now: () => number;
  /** Whether it was decided that this task needs no loop. */
  readonly withoutLoop: (task: Task) => Promise<boolean>;
  /** Why no loop could run, when the OWNER said loop for this task and none can; absent or `undefined`: nothing to add. */
  readonly askedLoopNone?: (task: Task) => Promise<NoRoundsWhy | undefined>;
  /** Whether a round passed it, for the plan that stands. */
  readonly reviewed: (task: Task) => Promise<boolean>;
  /** Whether Loops is off: then the item says no word of a loop. Absent: it is on. */
  readonly loopsOff?: () => boolean;
  /** Whether a ferret can have an item of its own (the Agenda is on); absent: it can. With none the ferret is not told where the result goes: nobody could do it. */
  readonly itemsOn?: () => boolean;
  /** Whether git says that its change lies in the folder uncommitted; `undefined`: git had no time, ask again. Absent: nobody asks git here. */
  readonly notCommitted?: (task: Task) => Promise<boolean | undefined>;
  /** Whether git shows that this task was built before `since` and not touched after it, and its ferret holds no other open task. Absent: nobody can say. */
  readonly builtBefore?: (task: Task, since: string) => Promise<boolean>;
  readonly nameOf: (ferret: string) => Promise<string>;
  /** Whether the ferret is in the middle of a turn. */
  readonly working: (ferret: string) => Promise<boolean>;
  /** The ferrets above it, nearest first. It throws while that cannot be known. */
  readonly above: (ferret: string) => Promise<readonly string[]>;
  /** The last thing the ferret wrote in its chat. */
  readonly lastWords: (ferret: string) => Promise<string | undefined>;
  readonly items: {
    /** The items this ferret raised itself, newest first. */
    own(ferret: string, task: TaskId): Promise<readonly OwnItem[]>;
    /** The items of any of these ferrets, written since then, that NAME the task. */
    naming(task: TaskId, ferrets: readonly string[], since: string): Promise<readonly OwnItem[]>;
    /** Whether the Board raised its own item for this finish, before it stopped doing so. */
    known(entry: string): Promise<boolean>;
    /** Puts what the program knows on an item of the ferret; `false`: it takes nothing more. */
    addFact?(ferret: string, item: string, fact: ItemFact, key: string): Promise<boolean>;
    /** Whether this ferret holds no other open task, as far as anybody knows; not known is no. */
    onlyTask?(ferret: string, task: TaskId): Promise<boolean>;
    /** Whether an older open item asks about the commit for this one too (`commit-question-service.ts`). */
    shared?(item: OwnItem, holder: string, key: string): Promise<boolean>;
  };
  readonly road: {
    readonly look: (words: readonly RoadWord[]) => Promise<ReadonlyMap<string, RoadEnd>>;
    /** Hands on what the owner answered, to the end of the road. */
    readonly hand: (word: RoadWord) => Promise<void>;
    readonly begun: Road['begun'];
  };
  readonly unread: {
    /** The tasks with something he has not read. */
    tasks(): Promise<readonly Task[]>;
    /** Puts it on the task: one line for the list, and what he is to read, whole, into the story. The same key twice is one. */
    put(task: TaskId, line: string, toRead: string, key: string): Promise<void>;
    /** He has it elsewhere, or it is over. */
    end(task: TaskId, why: string): Promise<void>;
  };
  readonly warn: (message: string) => void;
}

/** How words of the owner's begin where they stand on a task. */
const PRESSED = 'You pressed "';
const WROTE = 'You wrote: ';
/** How the line of a result ends. While a task says this alone, an item that tells the owner, or new work, ends it; whatever else stands there ends when it was read. */
const NOBODY_TOLD = 'and no ferret told you the result.';

/** A turn that goes on so long after the job was finished is about something else: the owner waits no longer. */
const LONG_ENOUGH_MS = 5 * 60_000;
/** After a start only what ended this recently is looked at: older results were told, or are no news. */
const RECENT_MS = ROAD_OLD_MS;
/** After a turn ends the agenda reminder may still send the ferret to raise its own item; the Board waits this long before it speaks for it. */
const GRACE_MS = 30_000;
/** However busy its ferret is, the Board sees to it once this long has passed since the job finished (a lead whose turns never leave a quiet half minute). */
const UPPER_MS = 30 * 60_000;
/** A road that was begun is gone on with after a start however long the job is over; no road takes longer than the computer is off. */
const BEGUN_MS = 7 * 24 * 60 * 60_000;

/** What is wrong, in the story of the task. */
const NOT_TOLD = 'the owner does not have the result yet';
/** Two answers are two lines of the story: one that reached its ferret says nothing of the other. */
const answered = (answerId: string): string => `what the owner answered (${answerId.slice(-6)})`;
const ONTO_AN_ITEM = 'as you would for anything the owner should read';
const COMMIT_TOO =
  'Its change lies in the folder, not committed: ask the owner on the same item whether to commit it or to leave it.';
/** How much of a ferret's words its lead reads with it: it is one line among others, and the whole stands on the task. */
const LEAD_WORDS = 600;

/** What the ferret is told: where the result goes is its own choice. */
const noItemWords = (task: Task, notCommitted: boolean): string =>
  `${formatTaskRef(task)} is finished, and no item of yours tells the owner. Put the result on an item that names ${formatTaskRef(task)} (its links, or its words) ${ONTO_AN_ITEM}.${notCommitted ? ` ${COMMIT_TOO}` : ''} If none does in 10 minutes, it goes to the ferret above you, and with none left it stands on the task.`;

const leadWords = (task: Task, name: string, words: string, notCommitted: boolean): string => {
  const ref = formatTaskRef(task);
  const its =
    words.trim() === ''
      ? `${name} wrote nothing at its end: look at ${ref}.`
      : `${name}'s last words: ${plainWords(words, LEAD_WORDS)}`;
  return `${name} finished ${ref} (${task.title}), which the owner asked for, and no item tells the owner. Put the result on an item of yours that names ${ref}, ${ONTO_AN_ITEM}.${notCommitted ? ` ${COMMIT_TOO}` : ''} ${its}`;
};

/** One answer of his to a result. */
interface Heard {
  readonly task: Task;
  readonly answerId: string;
  /** When he gave it. */
  readonly at: string;
  readonly commit: boolean;
  readonly words: string | undefined;
}

const said = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export class ResultService {
  private readonly waiting = new Set<TaskId>();
  private started = false;
  /** When each ferret's last turn ended: the Board only notes it. */
  private readonly ended = new Map<string, number>();

  constructor(private readonly ports: ResultPorts) {}

  /** A task changed its lane: it may have ended. */
  moved(id: TaskId): void {
    this.waiting.add(id);
  }

  /** A ferret's turn ended: noted, not told. The clock tells once the ferret has had its half minute and is not working again. */
  async turnEnded(ferret: string): Promise<void> {
    this.ended.set(ferret, this.ports.now());
  }

  /** On the Board's clock. Never rejects. */
  async tidy(): Promise<void> {
    if (!this.started) {
      try {
        const now = this.ports.now();
        for (const task of await this.ports.finished()) {
          const finish = finishOf(task);
          const age = now - Date.parse(finish?.at ?? '');
          if (finish === undefined || !(age <= BEGUN_MS)) continue;
          if (age <= RECENT_MS || (await this.begun(task, finish))) this.waiting.add(task.id);
        }
        this.started = true;
      } catch (error) {
        this.ports.warn(`the jobs that ended before the start were not looked at: ${said(error)}`);
      }
    }
    const words: RoadWord[] = [];
    for (const id of [...this.waiting]) {
      const word = await this.look(id);
      if (word !== undefined) words.push(word);
    }
    const ends = words.length === 0 ? undefined : await this.ports.road.look(words);
    for (const { key, task } of words) if (ends?.get(key) !== 'waiting') this.waiting.delete(task);
    await this.endRead();
  }

  private async begun({ id }: Task, finish: Finish): Promise<boolean> {
    return await this.ports.road.begun({ task: id, what: NOT_TOLD, since: finish.at });
  }

  /** What is to be said about a finished task now; nothing: it is through, or its ferret is still at it. */
  private async look(id: TaskId): Promise<RoadWord | undefined> {
    try {
      const task = await this.ports.get(id);
      const finish = task === undefined ? undefined : finishOf(task);
      if (task === undefined || finish === undefined || !(await this.serves(task))) {
        this.waiting.delete(id);
        return undefined;
      }
      const ferret = effectiveAssignee(task);
      const overdue = this.ports.now() - Date.parse(finish.at) >= UPPER_MS;
      const endedAt = this.ended.get(ferret);
      // The five minutes count from the later of the finish and the ferret's last turn end: a ferret that is writing its own item in the turn the
      // reminder opened is working, however long ago the job was finished.
      const late = this.ports.now() - Math.max(Date.parse(finish.at), endedAt ?? 0) >= LONG_ENOUGH_MS;
      // The quiet since its last turn ended holds even for a job finished long ago: the reminder is still on its way.
      if (!overdue) {
        if (endedAt !== undefined && this.ports.now() - endedAt < GRACE_MS) return undefined;
        if (!late && (await this.ports.working(ferret))) return undefined;
      }
      const word = await this.wordFor(task, finish, ferret);
      if (word === 'told') this.waiting.delete(id);
      return typeof word === 'object' ? word : undefined;
    } catch (error) {
      // It stays on the list: the clock tries again.
      this.ports.warn(`the result of ${formatTaskRef({ id })} was not told yet: ${said(error)}`);
      return undefined;
    }
  }

  private async serves(task: Task): Promise<boolean> {
    return isHisJob(task) && (isTiny(task) || task.work.answer !== undefined || (await this.ports.withoutLoop(task)));
  }

  /** `told`: he has the result; `later`: git had no time to say whether it is committed, so the clock asks again. */
  private async wordFor(task: Task, finish: Finish, ferret: string): Promise<RoadWord | 'told' | 'later'> {
    const entry = resultEntry(task.id, finish);
    if (await this.ports.items.known(entry)) return 'told';
    const mine = await this.ports.items.own(ferret, task.id);
    // Only a lead may raise an item, so the result may stand on that of any ferret above the holder: only those that NAME this task can be its result
    // (the holder's own are read as they always were), and only from the hour one can be. In doubt it is asked for once more: a result he never hears is worse than one
    // he hears twice.
    const above = [...new Set([task.owner, ...(await this.ports.above(ferret))])].filter(each => each !== ferret);
    const leads = above.length === 0 ? [] : await this.ports.items.naming(task.id, above, shownFrom(task, finish));
    const told = await this.toldIn(task, finish, [...mine, ...leads]);
    const since = this.ports.now() - Date.parse(finish.at);
    // Much later the folder says little about THIS work: an edit in it may be of anything since.
    const asked = since < RECENT_MS ? await this.ports.notCommitted?.(task) : false;
    if (asked === undefined && this.ports.notCommitted !== undefined && since < LONG_ENOUGH_MS) return 'later';
    const notCommitted = asked === true;
    if (told.length > 0) {
      if (notCommitted) await this.sayNotCommitted(task.id, told, ferret, entry);
      return 'told';
    }
    return {
      task: task.id,
      key: entry,
      since: finish.at,
      ferret,
      what: NOT_TOLD,
      line: noItemWords(task, notCommitted),
      leadLine: async name => leadWords(task, name, await this.wordsOf(task, finish, ferret), notCommitted),
      // With the Agenda off no ferret can raise an item.
      ...(this.ports.itemsOn?.() === false ? { forNobody: true as const } : {}),
      // Asked a moment ago, just above.
      settled: async () => false,
      leave: async () => await this.leave(task, finish, ferret, notCommitted),
    };
  }

  private async wordsOf(task: Task, finish: Finish, ferret: string): Promise<string> {
    return task.work.kind === 'find-out' && task.work.answer !== undefined
      ? task.work.answer.text
      : closingWords(task, finish, await this.ports.lastWords(ferret));
  }

  /** Nobody told him and nobody is left to ask: the result stands on the task, as the item said it. */
  private async leave(task: Task, finish: Finish, ferret: string, notCommitted: boolean): Promise<void> {
    const by = await this.ports.nameOf(ferret);
    const reviewed = await this.ports.reviewed(task);
    const askedLoopNone = reviewed ? undefined : await this.ports.askedLoopNone?.(task);
    const { premise, context } = resultWords({
      ...{ task, by, reviewed, words: await this.wordsOf(task, finish, ferret) },
      ...(task.work.kind === 'find-out' && task.work.answer !== undefined
        ? { answer: { next: task.work.next ?? [] } }
        : {}),
      ...(this.ports.loopsOff?.() === true ? { loopsOff: true as const } : {}),
      ...(askedLoopNone === undefined ? {} : { askedLoopNone }),
      ...(notCommitted ? { notCommitted } : {}),
    });
    await this.ports.unread.put(
      task.id,
      `${by} finished it, ${NOBODY_TOLD}`,
      [premise, context].filter(Boolean).join('\n\n'),
      resultEntry(task.id, finish),
    );
  }

  /** What he has not read ends by itself once he has it on an item, or the task is over or at work again; else it ends when he read it on the task's page. */
  private async endRead(): Promise<void> {
    const tasks = await this.ports.unread.tasks().catch((error: unknown) => {
      this.ports.warn(`the tasks with a result nobody read were not looked at: ${said(error)}`);
      return [];
    });
    for (const task of tasks) {
      try {
        const why = await this.overBecause(task);
        if (why !== undefined) await this.ports.unread.end(task.id, why);
      } catch (error) {
        this.ports.warn(`whether the owner has the result of ${formatTaskRef(task)} was not looked at: ${said(error)}`);
      }
    }
  }

  private async overBecause(task: Task): Promise<string | undefined> {
    const unread = unreadOf(task);
    const since = unread?.since;
    if (since === undefined) return undefined;
    if (task.dropped !== null) return 'the task was dropped';
    if (unread?.note.endsWith(NOBODY_TOLD) !== true) return undefined;
    const finish = finishOf(task);
    if (finish === undefined || finish.begunAt > since) return 'the task is at work again';
    const ferret = effectiveAssignee(task);
    const ferrets = [...new Set([ferret, task.owner, ...(await this.ports.above(ferret))])];
    // By the same hour as before it was put there: what would have kept it away ends it.
    const items = await this.ports.items.naming(task.id, ferrets, shownFrom(task, finish));
    return items.some(item => tellsResult(task.id, finish, item)) ? 'an item tells the owner' : undefined;
  }

  /** The items he reads the result in: raised in this work, else before it began when it was built by then. In doubt none, so his ferret is asked for it. */
  private async toldIn(task: Task, finish: Finish, own: readonly OwnItem[]): Promise<readonly OwnItem[]> {
    const told = own.filter(item => tellsResult(task.id, finish, item));
    if (told.length > 0) return told;
    const room = roomForResult(task, finish);
    const earlier = own.filter(item => toldEarlier(task.id, room, item));
    if (earlier.length === 0) return [];
    return ((await this.ports.builtBefore?.(task, finish.begunAt)) ?? false) ? earlier : [];
  }

  /** The ferret told him, and git knows more: the item he still has open says it, else the newest. */
  private async sayNotCommitted(id: TaskId, told: readonly OwnItem[], ferret: string, entry: string): Promise<void> {
    // The item that NAMES this job first, then the open one, then the newest: another small job of the same file is not this one.
    const names = (each: OwnItem): number => (each.tasks.includes(id) ? 1 : 0);
    // When an item names this job, only those count: an item of another job of the same ferret that offers the commit does not answer for this one.
    const named = told.filter(each => names(each) === 1);
    const scope = named.length > 0 ? named : told;
    const [item] = scope.toSorted(
      (one, other) => Number(other.open) - Number(one.open) || Date.parse(other.at) - Date.parse(one.at),
    );
    if (item === undefined || scope.some(each => each.offersCommit)) return;
    await this.askCommit(id, item, ferret, `${entry}:${String(this.ports.now())}`);
  }

  /** Puts the fact and the question on one item of the ferret; `false`: it has them already, or takes nothing more. */
  async askCommit(id: TaskId, item: OwnItem, ferret: string, key: string): Promise<boolean> {
    const fact = missingFact(item);
    if (fact === undefined) return false;
    if ((await this.ports.items.shared?.(item, ferret, key)) === true) return true;
    // An item that names no task gets this one, so the task says that it waits for the owner: only where it can be about no other.
    const link =
      item.tasks.length === 0 && ((await this.ports.items.onlyTask?.(ferret, id)) ?? false) ? { task: id } : {};
    // On the item of whoever raised it: the lead's, when a helper holds the task.
    const asked = this.ports.items.addFact?.(item.by ?? ferret, item.id, { ...fact, ...link }, `${key}:${item.id}`);
    return (await asked) ?? false;
  }

  /** He pressed Commit it on the Board's own item. */
  async commit(id: TaskId, words: string | undefined, answer: Pick<Heard, 'answerId' | 'at'>): Promise<void> {
    const task = await this.ports.get(id);
    if (task !== undefined)
      await this.heard(
        { task, ...answer, commit: true, words },
        `The owner pressed "Commit it" on the result of ${formatTaskRef(task)}${words === undefined ? '' : ` and wrote: ${words}`}. ${COMMIT_ORDER} Then tell the owner here what you committed.`,
      );
  }

  /** The owner wrote something instead of pressing Got it: his words reach its ferret. */
  async wrote(id: TaskId, words: string, answer: Pick<Heard, 'answerId' | 'at'>): Promise<void> {
    const task = await this.ports.get(id);
    if (task !== undefined)
      await this.heard(
        { task, ...answer, commit: false, words },
        `The owner wrote about ${formatTaskRef(task)}, which you finished: ${words}`,
      );
  }

  /** What he answered goes to its ferret, else to one above it, else it stands on the task in his own words: it is never lost, and it comes back until it is somewhere. */
  private async heard({ task, answerId, at, commit, words }: Heard, line: string): Promise<void> {
    const ref = formatTaskRef(task);
    const ferret = effectiveAssignee(task);
    const word: RoadWord = {
      ...{ task: task.id, key: `said:${task.id}:${answerId}`, since: at, ferret, what: answered(answerId), line },
      leadLine: async name =>
        `This is about ${ref} (${task.title}), which ${name} finished: it comes to you because you are above ${name}. ${line.replace(', which you finished', '')}`,
      onlyToRead: true,
      settled: async () => false,
      leave: async () =>
        await this.ports.unread.put(
          task.id,
          'No ferret could read what you answered.',
          [
            commit ? `${PRESSED}Commit it", and no ferret could be asked to: the change still lies in the folder.` : '',
            words === undefined ? '' : `${WROTE}${words}`,
          ]
            .filter(Boolean)
            .join('\n\n'),
          word.key,
        ),
    };
    await this.ports.road.hand(word);
  }
}
