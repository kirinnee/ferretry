/**
 * WHO RAISES THE RESULT OF A JOB, AND WHEN (`job-result.ts` is the rule). A move of a task to its end puts it on a short list; once
 * its ferret is through (it is not in a turn, half a minute has passed since its last turn ended, or it has had long enough) the Board looks whether
 * the ferret told the owner, and tells him if not. A turn end only NOTES that quiet: the agenda reminder that follows a turn without an
 * item makes the ferret raise its own, and the Board must not raise a second one beside it.
 *
 * Nothing is stored: the item's raise key says which finish it is about, so a repeat, a retry or a restart ends in the same one item.
 */
import { clipAtWord } from '@ferretry/core-asks/contract/v2';
import {
  formatTaskRef,
  MAX_TASK_NOTE_LENGTH,
  type LoopResult,
  type LoopResultHanded,
  type RepairPressed,
  type Task,
  type TaskId,
} from '../../../contract/index.ts';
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
  passEntry,
  parseResultEntry,
  resultEntry,
  resultPrefix,
  type ResultRecord,
  roomForResult,
  tellsResult,
  toldEarlier,
  unheardEntry,
} from './job-result.ts';

/** What the task says of a press that started no ferret yet, before the reason. */
const NOT_STARTED = {
  waits: 'waits and starts by itself',
  nothing: 'did nothing',
  refused: 'could not start',
} as const;

/** The small notes as notes of the task: whole lines, as many to a note as it holds. The item shows only the first of them. */
const noteTexts = (notes: readonly string[]): readonly string[] => {
  const texts: string[] = [];
  for (const note of notes) {
    const last = texts.at(-1);
    if (last !== undefined && last.length + note.length + 3 <= MAX_TASK_NOTE_LENGTH)
      texts[texts.length - 1] = `${last}\n- ${note}`;
    else texts.push(`Small notes of the loop:\n- ${note}`);
  }
  return texts;
};

/** What the owner answered that reached nobody: words, a press to commit, or the press to repair the small notes. */
export interface Unheard {
  readonly commit: boolean;
  readonly words: string | undefined;
  readonly repair?: true;
}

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
    /** Whether any item that TELLS a result, its entry starting with `prefix`, was raised at or after `since` (an instant), in any state. */
    raisedSince(prefix: string, since: string): Promise<boolean>;
    /** Puts what the program knows on an item of the ferret; `false`: it takes nothing more. */
    addFact?(ferret: string, item: string, fact: ItemFact, key: string): Promise<boolean>;
  };
  /** Starts the one repair of the small notes of the pass made at `at` (idempotent: a second ask starts nothing). `undefined`: nobody repairs any more; a throw: the press was not taken. */
  readonly repair: (task: TaskId, at: number) => Promise<RepairPressed | undefined>;
  /** A note on the task's own page; the same request id is the same note. */
  readonly note: (task: TaskId, text: string, requestId: string) => Promise<void>;
  /** `'stopped'`: nobody read it. */
  readonly tell: (task: Task, text: string, key: string) => Promise<'stopped' | undefined>;
  /** Tells the owner that his answer reached nobody, on one item. */
  readonly unheard: (
    task: Task,
    entry: string,
    said: Unheard,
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
    return isHisJob(task) && (isTiny(task) || (await this.ports.withoutLoop(task)));
  }

  /** Whether he has the result now; `false`: git had no time to say whether it is committed, so the clock asks again. */
  private async tellOnce(task: Task, finish: Finish, ferret: string): Promise<boolean> {
    const entry = resultEntry(task.id, finish);
    if (await this.ports.items.known(entry)) return true;
    // A loop that passed the task handed its result in before the task was built: that item is this one.
    if (await this.ports.items.raisedSince(resultPrefix(task.id), finish.begunAt)) return true;
    const told = await this.toldIn(task, finish, await this.ports.items.own(ferret, task.id));
    const since = this.ports.now() - Date.parse(finish.at);
    // Much later the folder says little about THIS work: an edit in it may be of anything since.
    const notCommitted = since < RECENT_MS ? await this.ports.notCommitted?.(task) : false;
    if (notCommitted === undefined && this.ports.notCommitted !== undefined && since < LONG_ENOUGH_MS) return false;
    if (told.length > 0) {
      if (notCommitted === true) await this.sayNotCommitted(told, ferret, entry);
      return true;
    }
    const words = closingWords(task, finish, await this.ports.lastWords(ferret));
    const by = await this.ports.nameOf(ferret);
    const reviewed = await this.ports.reviewed(task);
    const askedLoopNone = reviewed ? undefined : await this.ports.askedLoopNone?.(task);
    await this.ports.items.raise(
      entry,
      {
        ...{ task, by, words, reviewed, notes: [], checks: [], byLoop: false },
        ...(this.ports.loopsOff?.() === true ? { loopsOff: true as const } : {}),
        ...(askedLoopNone === undefined ? {} : { askedLoopNone }),
        ...(notCommitted === true ? { notCommitted } : {}),
      },
      task,
    );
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
    return (await this.ports.items.addFact?.(ferret, item.id, fact, `${key}:${item.id}`)) ?? false;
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

  /**
   * The loop passed the task and hands in what the owner reads: raised AT ONCE, under the time of the pass, so the same pass told again
   * (a restart, a retry) is the one item, and `tellOnce` finds it and raises nothing when the task is built after. A task that is not the
   * owner's own ask has no item: its lead tells them.
   */
  async handIn(id: TaskId, result: LoopResult): Promise<LoopResultHanded> {
    const task = await this.ports.get(id);
    if (task === undefined) return { raised: false, why: `there is no task ${formatTaskRef({ id })}` };
    if (!isHisJob(task)) return { raised: false, why: 'it is not an ask of the owner, so its lead tells the result' };
    const entry = passEntry(id, result.at);
    if (!(await this.ports.items.known(entry))) {
      // Before the item: whoever is told to repair them reads them here, also when Loops is off by then.
      for (const [index, text] of noteTexts(result.notes).entries())
        await this.ports
          .note(id, text, `result-notes-${id}-${String(result.at)}-${String(index)}`)
          .catch((error: unknown) => {
            this.ports.warn(`the small notes of ${id} could not be written on the task: ${String(error)}`);
          });
      await this.ports.items.raise(
        entry,
        {
          task,
          by: '',
          words: result.words,
          // A round of other ferrets passed a pass; nobody reviewed a repair.
          reviewed: result.repair === undefined,
          notes: result.notes,
          checks: result.checks,
          byLoop: true,
          ...(result.repair === undefined ? {} : { repair: result.repair }),
        },
        task,
      );
    }
    return { raised: true };
  }

  /**
   * The owner pressed "Repair them all" on the item of the pass made at `at`: ONE ferret repairs every note. Asked again it starts
   * nothing: the repairer's request is the pass's own. A press that started none yet says why on the task, once per answer.
   *
   * It never throws: the answer is recorded, and a throw would hold every later answer of the owner back behind this one. A press nobody
   * took goes to the task's own ferret instead. One that was taken (it waits, or is tried again) does not: two would repair the same notes.
   */
  async repair(id: TaskId, at: number, answerId: string): Promise<RepairPressed> {
    const { pressed, isTaken } = await this.press(id, at);
    if (pressed.kind === 'started') return pressed;
    const isHanded = !isTaken && (await this.handToFerret(id, pressed.why, answerId));
    const said = `"Repair them all" ${NOT_STARTED[pressed.kind]}: ${clipAtWord(pressed.why, 1_000)}${isHanded ? '. Its ferret was asked to repair them.' : ''}`;
    await this.ports.note(id, said, `repair-${answerId}`).catch((error: unknown) => {
      this.ports.warn(`the answer to a press on ${id} could not be written: ${String(error)}`);
    });
    return pressed;
  }

  private async press(id: TaskId, at: number): Promise<{ readonly pressed: RepairPressed; readonly isTaken: boolean }> {
    try {
      const pressed = await this.ports.repair(id, at);
      return pressed === undefined
        ? { pressed: { kind: 'nothing', why: 'nobody repairs small notes on this machine' }, isTaken: false }
        : { pressed, isTaken: true };
    } catch (error) {
      return {
        pressed: { kind: 'refused', why: error instanceof Error ? error.message : String(error) },
        isTaken: false,
      };
    }
  }

  /** Whether the ferret of the task was told to repair the notes itself; once per answer, by the key. Stopped, the owner hears so on one item. */
  private async handToFerret(id: TaskId, why: string, answerId: string): Promise<boolean> {
    try {
      const task = await this.ports.get(id);
      if (task === undefined) return false;
      const ref = formatTaskRef(task);
      return await this.heard(
        { task, answerId: `repair-${answerId}`, commit: false, words: undefined, repair: true },
        // What to do first, the reason last and short: a message taller than the box of a ferret is typed and never sent.
        `Repair the small notes of ${ref} yourself: the owner pressed "Repair them all", and the program could not start it. They are in the notes of the task: \`fy task show ${id}\`. Why: ${clipAtWord(why.replace(/\s+/gu, ' '), 90)}`,
      );
    } catch (error) {
      this.ports.warn(`the ferret of ${id} could not be told to repair the small notes: ${String(error)}`);
      return false;
    }
  }

  /** Somebody wrote on the item instead of pressing Got it: the words reach its ferret, as the owner's only when the owner wrote them. */
  async wrote(id: TaskId, words: string, answerId: string, byOwner: boolean): Promise<void> {
    const task = await this.ports.get(id);
    if (task !== undefined)
      await this.heard(
        { task, answerId, commit: false, words, ...(byOwner ? {} : { byFerret: true as const }) },
        `${byOwner ? 'The owner' : 'Another ferret'} wrote about ${formatTaskRef(task)}, which you finished: ${words}`,
      );
  }

  /**
   * Sends what he answered, and says whether somebody reads it. When nobody does (its ferret is stopped and did not start), he hears so on
   * one item, never nothing; the words of another ferret are no answer of his, so they are only warned about.
   */
  private async heard(
    said: Unheard & { readonly task: Task; readonly answerId: string; readonly byFerret?: true },
    text: string,
  ): Promise<boolean> {
    const { task, answerId, byFerret, ...unheard } = said;
    if ((await this.ports.tell(task, text, `result-${answerId}`)) !== 'stopped') return true;
    if (byFerret === true) this.ports.warn(`the words of another ferret about ${task.id} reached nobody: its ferret is stopped`);
    else await this.ports.unheard(task, unheardEntry(task.id, finishOf(task), answerId), unheard);
    return false;
  }
}
