/**
 * WHO RAISES THE RESULT OF A JOB, AND WHEN (`job-result.ts` is the rule). A move of a task to its end puts it on a short list; once
 * its ferret is through (it is not in a turn, half a minute has passed since its last turn ended, or it has had long enough) the Board looks whether
 * the ferret told the owner, and tells him if not. A turn end only NOTES that quiet: the agenda reminder that follows a turn without an
 * item makes the ferret raise its own, and the Board must not raise a second one beside it.
 *
 * Nothing is stored: the item's raise key says which finish it is about, so a repeat, a retry or a restart ends in the same one item.
 */
import { formatTaskRef, type Task, type TaskId } from '../../../contract/index.ts';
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
  parseResultEntry,
  resultEntry,
  type ResultRecord,
  roomForResult,
  tellsResult,
  toldEarlier,
  unheardEntry,
} from './job-result.ts';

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
  /** The last thing the ferret wrote in its chat. */
  readonly lastWords: (ferret: string) => Promise<string | undefined>;
  readonly items: {
    /** The items this ferret raised itself, newest first. */
    own(ferret: string, task: TaskId): Promise<readonly OwnItem[]>;
    raise(entry: string, record: ResultRecord, task: Task): Promise<void>;
    known(entry: string): Promise<boolean>;
    /** Puts what the program knows on an item of the ferret; `false`: it takes nothing more. */
    addFact?(ferret: string, item: string, fact: ItemFact, key: string): Promise<boolean>;
  };
  /** `'stopped'`: nobody read it. */
  /** `start`: a ferret that has ended is started again for these words (the owner's answers); without it an ended ferret is only passed (`stopped`) and nothing wakes. */
  readonly tell: (task: Task, text: string, key: string, start: boolean) => Promise<'stopped' | undefined>;
  /** Tells the owner that his answer reached nobody, on one item. */
  readonly unheard: (
    task: Task,
    entry: string,
    said: { readonly commit: boolean; readonly words: string | undefined },
  ) => Promise<void>;
  readonly warn: (message: string) => void;
}

/** A turn that goes on so long after the job was finished is about something else: the owner waits no longer. */
const LONG_ENOUGH_MS = 5 * 60_000;
/** After a start only what ended this recently is looked at: older results were told, or are no news. */
const RECENT_MS = 60 * 60_000;
/** After a turn ends the agenda reminder may still send the ferret to raise its own item; the Board waits this long before it speaks for it. */
const GRACE_MS = 30_000;
/** However busy its ferret is, the Board tells the owner once this long has passed since the job finished (a lead whose turns never leave a quiet half minute). */
const UPPER_MS = 30 * 60_000;
/** The ferret is told once that no item of its own tells the owner; this long after, with none, the owner gets the Board's plain notice. */
const FERRET_FIRST_MS = 10 * 60_000;

/** What the ferret is told once, before the owner is told anything: where the result goes is its own choice. */
const noItemWords = (task: Task): string =>
  `${formatTaskRef(task)} is finished, and no item of yours tells the owner. Put the result on an item that names ${formatTaskRef(task)} (its links, or its words) as you would for anything the owner should read. If none does in 10 minutes, the Board sends the owner one plain notice.`;

const said = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export class ResultService {
  private readonly waiting = new Set<TaskId>();
  private started = false;
  /** When each ferret's last turn ended: the Board only notes it. */
  private readonly ended = new Map<string, number>();
  /** When the ferret was told that no item of its own tells the owner, for each result (the entry): nothing is stored, a restart tells again once. */
  private readonly toldAt = new Map<string, number>();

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
        const since = this.ports.now() - RECENT_MS;
        for (const task of await this.ports.finished())
          if (Date.parse(finishOf(task)?.at ?? '') >= since) this.waiting.add(task.id);
        this.started = true;
      } catch (error) {
        this.ports.warn(`the jobs that ended before the start were not looked at: ${said(error)}`);
      }
    }
    for (const id of [...this.waiting]) await this.look(id);
  }

  private async look(id: TaskId): Promise<void> {
    try {
      const task = await this.ports.get(id);
      const finish = task === undefined ? undefined : finishOf(task);
      if (task === undefined || finish === undefined || !(await this.serves(task))) {
        this.waiting.delete(id);
        return;
      }
      const ferret = effectiveAssignee(task);
      const overdue = this.ports.now() - Date.parse(finish.at) >= UPPER_MS;
      const endedAt = this.ended.get(ferret);
      // The five minutes count from the later of the finish and the ferret's last turn end: a ferret that is writing its own item in the turn the
      // reminder opened is working, however long ago the job was finished.
      const late = this.ports.now() - Math.max(Date.parse(finish.at), endedAt ?? 0) >= LONG_ENOUGH_MS;
      // The quiet since its last turn ended holds even for a job finished long ago: the reminder is still on its way.
      if (!overdue) {
        if (endedAt !== undefined && this.ports.now() - endedAt < GRACE_MS) return;
        if (!late && (await this.ports.working(ferret))) return;
      }
      if (await this.tellOnce(task, finish, ferret)) this.waiting.delete(id);
    } catch (error) {
      // It stays on the list: the clock tries again.
      this.ports.warn(`the result of ${formatTaskRef({ id })} was not told yet: ${said(error)}`);
    }
  }

  private async serves(task: Task): Promise<boolean> {
    return isHisJob(task) && (isTiny(task) || task.work.answer !== undefined || (await this.ports.withoutLoop(task)));
  }

  /** Whether he has the result now; `false`: git had no time to say whether it is committed, so the clock asks again. */
  private async tellOnce(task: Task, finish: Finish, ferret: string): Promise<boolean> {
    const entry = resultEntry(task.id, finish);
    if (await this.ports.items.known(entry)) {
      this.toldAt.delete(entry);
      return true;
    }
    // Only a lead may raise an item, so the result may stand on the lead's as well as on the holder's.
    const mine = await this.ports.items.own(ferret, task.id);
    // The lead has items about anything: only those that NAME this task can be its result (the holder's own are read as they always were).
    const leads =
      task.owner === ferret
        ? []
        : (await this.ports.items.own(task.owner, task.id)).filter(item => item.tasks.includes(task.id));
    const told = await this.toldIn(task, finish, [...mine, ...leads]);
    const since = this.ports.now() - Date.parse(finish.at);
    // Much later the folder says little about THIS work: an edit in it may be of anything since.
    const notCommitted = since < RECENT_MS ? await this.ports.notCommitted?.(task) : false;
    if (notCommitted === undefined && this.ports.notCommitted !== undefined && since < LONG_ENOUGH_MS) return false;
    if (told.length > 0) {
      this.toldAt.delete(entry);
      if (notCommitted === true) await this.sayNotCommitted(told, ferret, entry);
      return true;
    }
    // The ferret decides where the result goes: it is told once, and only when it did nothing in ten minutes (or cannot be reached) the owner
    // gets the Board's plain notice. A ferret that puts the result on its own item meanwhile settles it: `toldIn` finds that item.
    if (!(await this.ferretHadItsWord(task, entry))) return false;
    const answer = task.work.kind === 'find-out' ? task.work.answer : undefined;
    const words = answer?.text ?? closingWords(task, finish, await this.ports.lastWords(ferret));
    const by = await this.ports.nameOf(ferret);
    const reviewed = await this.ports.reviewed(task);
    const askedLoopNone = reviewed ? undefined : await this.ports.askedLoopNone?.(task);
    await this.ports.items.raise(
      entry,
      {
        ...{ task, by, words, reviewed },
        ...(answer === undefined ? {} : { answer: { next: task.work.next ?? [] } }),
        ...(this.ports.loopsOff?.() === true ? { loopsOff: true as const } : {}),
        ...(askedLoopNone === undefined ? {} : { askedLoopNone }),
        ...(notCommitted === true ? { notCommitted } : {}),
      },
      task,
    );
    return true;
  }

  /**
   * Whether the owner may be told now: the ferret has had its word. The first look tells it (once, by the entry) and waits; a ferret that
   * cannot be told (stopped for good, gone, or the send fails) is passed at once, and any other is given ten minutes.
   */
  private async ferretHadItsWord(task: Task, entry: string): Promise<boolean> {
    // With the Agenda off no ferret can raise an item, so there is nothing to wait for: the owner has the plain notice at once.
    if (this.ports.itemsOn?.() === false) return true;
    const at = this.toldAt.get(entry);
    if (at !== undefined) {
      const done = this.ports.now() - at >= FERRET_FIRST_MS;
      if (done) this.toldAt.delete(entry);
      return done;
    }
    this.toldAt.set(entry, this.ports.now());
    const outcome = await this.ports
      .tell(task, noItemWords(task), `result-ask-${entry}`, false)
      .catch(() => 'stopped' as const);
    if (outcome !== 'stopped') return false;
    this.toldAt.delete(entry);
    return true;
  }

  /** The items he reads the result in: raised in this work, else before it began when it was built by then. In doubt none, so he gets the Board's item. */
  private async toldIn(task: Task, finish: Finish, own: readonly OwnItem[]): Promise<readonly OwnItem[]> {
    const told = own.filter(item => tellsResult(task.id, finish, item));
    if (told.length > 0) return told;
    const room = roomForResult(task, finish);
    const earlier = own.filter(item => toldEarlier(task.id, room, item));
    if (earlier.length === 0) return [];
    return ((await this.ports.builtBefore?.(task, finish.begunAt)) ?? false) ? earlier : [];
  }

  /** The ferret told him, and git knows more: the item he still has open says it, else the newest. */
  private async sayNotCommitted(told: readonly OwnItem[], ferret: string, entry: string): Promise<void> {
    // The item that NAMES this job first, then the open one, then the newest: another small job of the same file is not this one.
    const id = parseResultEntry(entry);
    const names = (each: OwnItem): number => (id !== undefined && each.tasks.includes(id) ? 1 : 0);
    // When an item names this job, only those count: an item of another job of the same ferret that offers the commit does not answer for this one.
    const named = told.filter(each => names(each) === 1);
    const scope = named.length > 0 ? named : told;
    const [item] = scope.toSorted(
      (one, other) => Number(other.open) - Number(one.open) || Date.parse(other.at) - Date.parse(one.at),
    );
    if (item === undefined || scope.some(each => each.offersCommit)) return;
    await this.askCommit(item, ferret, `${entry}:${String(this.ports.now())}`);
  }

  /** Puts the fact and the question on one item of the ferret; `false`: it has them already, or takes nothing more. */
  async askCommit(item: OwnItem, ferret: string, key: string): Promise<boolean> {
    const fact = missingFact(item);
    if (fact === undefined) return false;
    // On the item of whoever raised it: the lead's, when a helper holds the task.
    return (await this.ports.items.addFact?.(item.by ?? ferret, item.id, fact, `${key}:${item.id}`)) ?? false;
  }

  /** He pressed Commit it on the Board's own item. */
  async commit(id: TaskId, words: string | undefined, answerId: string): Promise<void> {
    const task = await this.ports.get(id);
    if (task !== undefined)
      await this.heard(
        { task, answerId, commit: true, words },
        `The owner pressed "Commit it" on the result of ${formatTaskRef(task)}${words === undefined ? '' : ` and wrote: ${words}`}. ${COMMIT_ORDER} Then tell the owner here what you committed.`,
      );
  }

  /** The owner wrote something instead of pressing Got it: his words reach its ferret. */
  async wrote(id: TaskId, words: string, answerId: string): Promise<void> {
    const task = await this.ports.get(id);
    if (task !== undefined)
      await this.heard(
        { task, answerId, commit: false, words },
        `The owner wrote about ${formatTaskRef(task)}, which you finished: ${words}`,
      );
  }

  /** Sends what he answered; when nobody reads it (its ferret is stopped and did not start), he hears so on one item, never nothing. */
  private async heard(
    said: {
      readonly task: Task;
      readonly answerId: string;
      readonly commit: boolean;
      readonly words: string | undefined;
    },
    text: string,
  ): Promise<void> {
    const { task, answerId, commit, words } = said;
    if ((await this.ports.tell(task, text, `result-${answerId}`, true)) === 'stopped')
      await this.ports.unheard(task, unheardEntry(task.id, finishOf(task), answerId), { commit, words });
  }
}
