/**
 * NO REVIEW CAN RUN HERE: the way out of the review gate (`review-gate.ts`) for a task that can have no rounds at all (one runtime,
 * a folder with no git, a part of a split plan with nothing of its own). Without it such a task would stand at work for ever: a ferret
 * may not move it, and the owner has no hand control on the board. So the OWNER gets one item: accept it without a review, or leave it
 * open.
 *
 * WHO SAYS WHAT. This service looks once per move or done (`rounds`), raises the item, and only then lets the gate say "the owner gets
 * an item" (`owned`): the gate never looks itself, so the two cannot differ. What is not known asks nobody and closes nothing.
 *
 * ONE ITEM PER CASE. The case is the plan's version, the reason and the newest commit, all in the item's raise key, so nothing is
 * stored here: said again, the same case finds its item. "Leave it open" is an answer to that case only: a new commit or another
 * reason brings the question back, once. For one of the four that nobody else has looked at (`unseen`) it leaves the item open. When a review has become possible meanwhile, the open item closes itself.
 */
import {
  formatTaskRef,
  MAX_TASK_NOTE_LENGTH,
  type Task,
  type TaskId,
  tinyAndClear,
  type WorkStageRequest,
} from '../../../contract/index.ts';
import { type BoardCaller, BoardError, BoardUnavailableError } from '../board/index.ts';
import type { RoundsHere } from './no-rounds.ts';
import { type RealChange, shortSha } from './real-change.ts';
import { builtFirstSteps } from './built-first.ts';
import { needsRounds } from './needs-rounds.ts';
import { lastStepBack } from './step-back.ts';
import {
  type AskedWhy,
  NO_ROUNDS_REASON,
  nobodyLookedWords,
  type NoRoundsWhy,
  type ReviewStanding,
  reviewRefusal,
  roundStartLine,
} from './review-gate.ts';

const REVIEW_POSSIBLE = 'A review can run now, so this needs no answer any more.';

export const ACCEPT = 'accept';
export const LEAVE_OPEN = 'leave-open';
/** Only where a plan is all that is missing (`no-plan`): it gets one, and then a review can run. */
export const REVIEW_IT = 'review';

/** What an answer came to: applied, or a sentence for the owner (`gone`: the task moved on, asking again changes nothing). */
export type ItemApplied = 'applied' | { readonly refused: string; readonly kind: 'gone' | 'transient' | 'final' };

/** Where such a task ends: only a make task is built, anything else is done. */
export const endOf = (task: Pick<Task, 'work'>): 'built' | 'done' => (task.work.kind === 'make' ? 'built' : 'done');

const versionOf = (task: Pick<Task, 'work'>): number => task.work.spec?.version ?? 0;

/** Every item of this kind starts so; the ones of one task go on with its id. */
const NO_REVIEW = 'no-review:';
const ofTask = (id: TaskId): string => `${NO_REVIEW}${id}:`;

/** What the question is about in the key when there is no commit to name: none was made, or the folder has no log to find one in. */
const NO_COMMIT = 'none';
const NO_LOG = 'unread';

/** Git was silent twice in a row: not the same as a folder that has nothing to read. */
const SILENT = 'git did not answer, twice';
const silent = (change: RealChange): boolean => change.kind === 'unread' && change.why === SILENT;

const newestOf = (change: RealChange): string => {
  if (change.kind !== 'read') return NO_LOG;
  const newest = change.commits.at(-1);
  return newest === undefined ? NO_COMMIT : shortSha(newest);
};

/** Whether the newest commit says all there is: work that is in no commit, or that nobody can read, may be other work than the owner took. */
const sameWork = (change: RealChange): boolean =>
  change.kind === 'read' && change.commits.length > 0 && change.uncommitted.length === 0;

/** `no-review:<task>:v<plan version>:<reason>:<newest commit>`: one case, one item. */
export const noReviewEntry = (task: Pick<Task, 'id' | 'work'>, why: AskedWhy, change: RealChange): string =>
  `${ofTask(task.id)}v${String(versionOf(task))}:${why}:${newestOf(change)}`;
/** The same case, when its item ended with no answer that settles it, is asked under the next number. */
const again = (entry: string, time: number): string => (time === 0 ? entry : `${entry}:${String(time + 1)}`);
const MAX_AGAIN = 20;

/** One case, read back from its entry. */
export interface NoReviewCase {
  readonly id: TaskId;
  readonly version: number;
  readonly why: AskedWhy;
  /** The newest commit (short), `none` or `unread`. */
  readonly at: string;
}
const ENTRY =
  /^no-review:([A-Za-z0-9]+):v([0-9]+):(no-plan|one-runtime|no-git|empty-part|unseen):([0-9a-z]+)(?::[0-9]+)?$/u;
export const parseNoReviewEntry = (entry: string): NoReviewCase | undefined => {
  const [, id, version, why, at] = ENTRY.exec(entry) ?? [];
  return id === undefined || at === undefined
    ? undefined
    : { id: id as TaskId, version: Number(version), why: why as AskedWhy, at };
};

/** What brings the question back after "Leave it open": where no commit can be seen, only a new version of the plan does. */
export const asksAgainWords = (at: string): string =>
  at === NO_LOG ? 'a new version of the plan asks the owner again' : 'a new commit asks the owner again';

/**
 * How an entry's item stands. `answered`: the owner left it open or dismissed it, so this case is settled. `accepted`: they took it without a review. `again`: it ended without
 * that (the board closed it, he asked back, or his yes did not move the task), so the case may be asked once more.
 */
export type ItemState = 'none' | 'open' | 'answered' | 'again' | 'accepted';

/** An item that still waits; `close` takes it back, with the one sentence that says why. */
export interface OpenItem {
  readonly entry: string;
  readonly close: (why: string) => Promise<void>;
}

/** The items of this kind, by entry. */
export interface NoReviewItems {
  /** Raises the case's item. Rejects when it could not be raised. */
  raise(entry: string, task: Task, why: AskedWhy, change: RealChange): Promise<void>;
  state(entry: string): Promise<ItemState>;
  /** The open items whose entry starts with `prefix`. */
  openUnder(prefix: string): Promise<readonly OpenItem[]>;
}

export interface NoReviewPorts {
  readonly get: (id: TaskId) => Promise<Task | undefined>;
  readonly standing: (task: Task) => Promise<ReviewStanding>;
  /** Whether a review can run for the task: one look at its folder and the machine's runtimes. */
  readonly rounds: (task: Task) => Promise<RoundsHere>;
  /** What was committed for the task by now: a yes counts only for what its item showed. */
  readonly change: (task: Task) => Promise<RealChange>;
  /** Why the move to built would be refused with a passed review too (it waits on another task, say); `undefined` when only the review is missing. */
  readonly otherwiseRefused: (task: Task) => Promise<Error | undefined>;
  readonly items: NoReviewItems;
  /** The stage move as the owner's act, once per request id. */
  readonly moveAsOwner: (id: TaskId, request: WorkStageRequest, requestId: string) => Promise<unknown>;
  /** A line in the task's own history, once per request id: the task page shows it. */
  readonly note: (id: TaskId, text: string, requestId: string) => Promise<void>;
  /**
   * One line to the task's lead; the same key is one line for ever. `start`: it hands work over, so a lead that ended by itself is started
   * again for it; else a lead that is stopped finds it on the task.
   */
  readonly tell: (task: Task, text: string, key: string, start: boolean) => Promise<void>;
  readonly warn: (message: string) => void;
}

/** The owner's words as notes on the task, each as long as a note may be. */
const noted = (words: string): readonly string[] => {
  const before = 'the owner wrote: ';
  const room = MAX_TASK_NOTE_LENGTH - before.length;
  return Array.from(
    { length: Math.ceil(words.length / room) },
    (_, at) => before + words.slice(at * room, (at + 1) * room),
  );
};

/** Whether the task still stands where the question about this version of its plan was asked. */
const waits = (task: Task, version: number): boolean =>
  task.dropped === null && task.work.stage === 'work' && versionOf(task) === version;
const said = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export class NoReviewService {
  /** The tasks whose item was found open at their ferret's last word, with the reason in it. */
  private readonly open = new Map<TaskId, NoRoundsWhy>();
  /**
   * Whose change could not be read at the last look: a second time in a row it is not "in a moment" any more. The question and the owner's
   * press count apart: a ferret's silent look must not make his FIRST press go through without the sentence.
   */
  private readonly unanswered = { question: new Set<TaskId>(), press: new Set<TaskId>() };
  /** The tasks whose last yes was taken without a look for newer commits: the history says so. */
  private readonly unlooked = new Set<TaskId>();

  constructor(private readonly ports: NoReviewPorts) {}

  /** For the gate (`WhyNoRounds`): why no review can run, only while the owner is known to have the item that asks him. */
  owned(id: TaskId): NoRoundsWhy | undefined {
    return this.open.get(id);
  }

  /**
   * A ferret is about to move the task to built, or said done on it, and the gate will refuse. Where no review can run, the owner's
   * item is raised FIRST, so the refusal ("the owner gets an item") is true when the ferret reads it. Where the owner has answered
   * this very case already, the ferret reads that instead. Answers whether this was a case for the owner.
   */
  async beforeRefusal(id: TaskId): Promise<boolean> {
    let why: AskedWhy | undefined;
    try {
      why = await this.askedAbout(id);
      return why !== undefined;
    } finally {
      // In one step, at the end: a done that arrives beside a move never finds the reason taken away while the item is there.
      // `unseen` is no reason about the machine and is read afresh each time, so it is not kept.
      if (why === undefined || why === 'unseen') this.open.delete(id);
      else this.open.set(id, why);
    }
  }

  /** The reason in the item the owner has about the task now, raised here if need be; `undefined` when it is no case for him. */
  private async askedAbout(id: TaskId): Promise<AskedWhy | undefined> {
    const task = await this.ports.get(id);
    if (task === undefined) return undefined;
    const standing = await this.ports.standing(task);
    if (standing.kind === 'none' && standing.noRounds === 'unseen') return await this.unseen(task);
    // A pass, a gate that does not hold this task, or a file nobody can read: no question for the owner.
    // Judged WITHOUT the reason it already carries: a tiny, clear task is let through when its reason is known, and a look that then ended
    // here would delete the note and make the gate refuse the very move it just told the ferret to make (the next try worked, never the one after a done).
    if (standing.kind !== 'none' || reviewRefusal(task, 'built', { kind: 'none' }) === null) return undefined;
    const here = await this.ports.rounds(task);
    if (here.kind === 'possible') {
      // An item that cannot be closed now is closed by `tidy`: it is no reason to hide the ordinary next step.
      await this.closeUnder(ofTask(id), REVIEW_POSSIBLE).catch((error: unknown) => this.ports.warn(said(error)));
      return undefined;
    }
    if (here.kind === 'unknown') return await this.unknown(task, here);
    const { why, change } = here;
    // A tiny, clear task decided "loop: yes" where no review can run goes straight on, with no loop (the brief: never stuck): the gate
    // learns the reason from here, raises no item, and its result item says "Finished without a loop."
    if (tinyAndClear(task.work.triage)) return why;
    return await this.ask(task, why, change);
  }

  /**
   * What was changed, for the owner's question and for the answer to it. Git that does not answer (none on this computer, a folder it needs
   * too long for) is asked again ONCE; then it counts as a change nobody can read, so the owner gets the item, which says so, and can answer it.
   */
  private async changeOf(task: Task, by: 'question' | 'press'): Promise<RealChange> {
    const change = await this.ports.change(task);
    const unanswered = this.unanswered[by];
    if (change.kind !== 'later') {
      unanswered.delete(task.id);
      return change;
    }
    if (!unanswered.has(task.id)) {
      unanswered.add(task.id);
      return change;
    }
    this.ports.warn(`what was changed for ${formatTaskRef(task)} could not be read twice: ${change.why}`);
    return { kind: 'unread', lacks: 'log', why: SILENT };
  }

  /** One of the four and nobody else has looked: the owner's alone to finish, whatever its size or kind. */
  private async unseen(task: Task): Promise<AskedWhy> {
    const change = await this.changeOf(task, 'question');
    if (change.kind === 'later')
      throw this.notNow(task, `what was changed for it cannot be read right now (${change.why})`, change.why);
    // The item he has names more than "it cannot be read": it stays, or he gets the same question again with every silence.
    if (silent(change) && (await this.asksAlready(task))) return 'unseen';
    return await this.ask(task, 'unseen', change);
  }

  /** Whether an item about this task, with this plan, is open. One that cannot be looked up now is no reason to ask him twice. */
  private async asksAlready(task: Task): Promise<boolean> {
    try {
      const open = await this.ports.items.openUnder(ofTask(task.id));
      return open.some(item => {
        const parsed = parseNoReviewEntry(item.entry);
        return parsed?.why === 'unseen' && parsed.version === versionOf(task);
      });
    } catch (error) {
      throw this.notNow(task, 'nobody else has looked at it yet, and the owner could not be asked about it', error);
    }
  }

  /** The owner has one item about this case, raised here if need be. */
  private async ask(task: Task, why: AskedWhy, change: RealChange): Promise<AskedWhy> {
    const { id } = task;
    // The owner is asked only when his yes would build it: until then the ferret reads what is really in the way.
    const other = await this.ports.otherwiseRefused(task);
    if (other !== undefined) throw other;
    const first = noReviewEntry(task, why, change);
    const back = sameWork(change) ? lastStepBack(task) : undefined;
    let state: ItemState;
    try {
      let entry = first;
      state = await this.ports.items.state(entry);
      for (let time = 1; ; time += 1) {
        // They took this very work before (the same plan, the same newest commit), and the board was put right since: that yes still says what
        // it said. Not for one of the four: a deed that went back is another one.
        if (state === 'accepted' && why !== 'unseen' && back !== undefined)
          return await this.acceptedBefore(task, why, entry, back.seq);
        if (state !== 'again' && state !== 'accepted') break;
        if (time >= MAX_AGAIN) throw new Error(`it was asked ${String(MAX_AGAIN)} times already`);
        entry = again(first, time);
        state = await this.ports.items.state(entry);
      }
      if (state === 'none') await this.ports.items.raise(entry, task, why, change);
      // An older case of the same task is not asked beside this one.
      await this.closeUnder(ofTask(id), 'There is a newer question about this task.', entry);
    } catch (error) {
      throw this.notNow(
        task,
        `${why === 'unseen' ? 'nobody else has looked at it yet' : 'no review can run for it'}, and the owner could not be asked about it`,
        error,
      );
    }
    if (state === 'answered' && why === 'unseen')
      throw new BoardError(
        'blocked-by',
        `nobody else has looked at ${formatTaskRef(task)} yet, and the owner has answered that already: it stays at work. Ask nothing about it yourself; ${asksAgainWords(parseNoReviewEntry(first)?.at ?? NO_COMMIT)}`,
      );
    if (state === 'answered')
      throw new BoardError(
        'blocked-by',
        `no review can run for ${formatTaskRef(task)} (${NO_ROUNDS_REASON[why as NoRoundsWhy]}), and the owner has answered that already: it stays at work. Ask nothing about it yourself; ${asksAgainWords(parseNoReviewEntry(first)?.at ?? NO_COMMIT)}${why === 'no-plan' ? `. To have it reviewed it needs a plan first: \`fy task stage ${task.id} spec --reason "…"\`` : ''}`,
      );
    return why;
  }

  /** The owner's own yes to the same work, counted again: the task ends as their act, and nobody is asked a second time. */
  private async acceptedBefore(task: Task, why: AskedWhy, entry: string, since: number): Promise<AskedWhy> {
    await this.ports.moveAsOwner(
      task.id,
      { stage: endOf(task), reason: 'the owner accepted the same work without a review before' },
      `board.no-review.${entry}.${String(since)}`,
    );
    return why;
  }

  /**
   * Nobody can say whether a review can run. An item the owner has already still counts. Otherwise the ferret reads that it is not
   * known, never the ordinary next step: that one has it take back its commits, and nobody does that on a guess.
   */
  private async unknown(task: Task, here: Extract<RoundsHere, { kind: 'unknown' }>): Promise<AskedWhy> {
    try {
      for (const item of await this.ports.items.openUnder(ofTask(task.id))) {
        const parsed = parseNoReviewEntry(item.entry);
        if (parsed?.version === versionOf(task)) return parsed.why;
      }
    } catch (error) {
      throw this.notNow(task, 'whether a review can run for it cannot be read right now', error);
    }
    if (here.later) throw this.notNow(task, 'whether a review can run for it cannot be read right now', here.why);
    throw new BoardError(
      'blocked-by',
      `nobody else has looked at ${formatTaskRef(task)} yet, and whether a review can run here is not known (${here.why}). Try its rounds (${roundStartLine(task.id)}), and take back nothing before they have started`,
    );
  }

  /**
   * The owner has the result of a tiny task and the Board is about to end it: for one of the four he is asked instead. Answers whether he is
   * (or was, and left it open). Rejects when he could not be asked, so the clock tries again.
   */
  async askedInstead(id: TaskId): Promise<boolean> {
    const task = await this.ports.get(id);
    const standing = task === undefined ? undefined : await this.ports.standing(task);
    if (standing?.kind !== 'none' || standing.noRounds !== 'unseen') return false;
    await this.beforeRefusal(id).catch((error: unknown) => {
      if (!(error instanceof BoardError)) throw error;
    });
    return true;
  }

  private notNow(task: Task, what: string, why: unknown): BoardUnavailableError {
    const words = `${formatTaskRef(task)} was not moved: ${what}. Say it again in a moment, and change nothing for it`;
    return new BoardUnavailableError(`${words} (${said(why)})`, words);
  }

  /** The same for `fy task stage`: only a FERRET's move to built meets the gate. */
  async beforeMove(id: TaskId, request: WorkStageRequest, caller: BoardCaller): Promise<void> {
    if (caller.kind !== 'ferret') return;
    // An act has no "built": its done is the move that ends it.
    const ends =
      request.stage === 'built' || (request.stage === 'done' && (await this.ports.get(id))?.work.kind !== 'make');
    if (ends) await this.beforeRefusal(id);
  }

  /**
   * On the Board's clock: an open item whose task moved on, or can be reviewed now, closes itself. In the second case the task's lead
   * is told first, with the ordinary next step: it was waiting for the owner. Not known closes nothing. Never rejects.
   */
  async tidy(): Promise<void> {
    try {
      for (const item of await this.ports.items.openUnder(NO_REVIEW)) {
        const parsed = parseNoReviewEntry(item.entry);
        if (parsed === undefined) continue;
        const task = await this.ports.get(parsed.id);
        if (task === undefined || !waits(task, parsed.version)) {
          await item.close('The task moved on, so this needs no answer any more.');
          continue;
        }
        const standing = await this.ports.standing(task);
        // "Nobody else has looked" is not true any more.
        if (parsed.why === 'unseen' && standing.kind === 'passed' && standing.specVersion === parsed.version) {
          await item.close('Somebody else has looked at it and it passed, so this needs no answer any more.');
          continue;
        }
        if (standing.kind !== 'none' || standing.noRounds === 'unseen') continue;
        // Loops came back, but nobody reviews an act: he still has the question.
        if (parsed.why === 'unseen' && !needsRounds(task)) continue;
        if ((await this.ports.rounds(task)).kind !== 'possible') continue;
        await this.ports.tell(
          task,
          `A review can run for ${formatTaskRef(task)} now, so the owner is not asked: ${nobodyLookedWords(task.id)}`,
          `${item.entry.replaceAll(':', '-')}-possible`,
          true,
        );
        await item.close(REVIEW_POSSIBLE);
      }
    } catch (error) {
      this.ports.warn(`the items about tasks no review can run for were not looked at: ${said(error)}`);
    }
  }

  /** Every open item of this rule closes, unanswered: nothing waits for it any more. Never rejects. */
  async closeAll(): Promise<void> {
    await this.closeUnder(NO_REVIEW, 'The task’s own ferret moves it now, so this needs no answer any more.').catch(
      (error: unknown) => this.ports.warn(`the old questions about work nobody looked at stay open: ${said(error)}`),
    );
  }

  private async closeUnder(prefix: string, why: string, except?: string): Promise<void> {
    for (const item of await this.ports.items.openUnder(prefix)) if (item.entry !== except) await item.close(why);
  }

  /** The owner pressed. `committed` says Asks has recorded it: only then is anything written. */
  async answered(
    asked: NoReviewCase,
    choice: string,
    answerId: string,
    committed: boolean,
    words?: string,
  ): Promise<ItemApplied> {
    const { id } = asked;
    const task = await this.ports.get(id);
    if (task === undefined || task.dropped !== null) return { refused: 'that task is gone', kind: 'gone' };
    const waiting = waits(task, asked.version);
    if (choice === LEAVE_OPEN && asked.why === 'unseen' && waiting && !committed)
      return await this.staysOpen(task, asked, { answerId, words });
    if (choice === LEAVE_OPEN) {
      if (committed && waiting) await this.leftOpen(task, asked, answerId);
      return 'applied';
    }
    if (choice === REVIEW_IT) {
      if (committed && waiting) await this.wantsReview(task, answerId);
      return 'applied';
    }
    const ref = formatTaskRef(task);
    // A replay of this very answer finds it built: the move is not owed any more, the line to its ferret may be.
    const accepted = committed && task.work.stage === endOf(task);
    if (!waiting && !accepted)
      return { refused: `${ref} has moved on (it is ${task.work.stage}), so nothing was accepted`, kind: 'gone' };
    if (!committed) {
      // Said before the press is recorded, so the item stays and can be pressed again when that is over.
      const other = await this.ports.otherwiseRefused(task);
      return other === undefined
        ? await this.asItWasShown(task, asked)
        : { refused: `${ref} cannot be ${endOf(task)} yet, so press again later: ${other.message}`, kind: 'final' };
    }
    if (waiting) {
      const at = asked.at === NO_COMMIT || asked.at === NO_LOG ? '' : `, at ${asked.at}`;
      const seen = `${at}${this.unlooked.delete(id) ? '; git did not answer, so newer commits were not looked for' : ''}`;
      try {
        await this.ports.moveAsOwner(
          id,
          { stage: endOf(task), reason: `the owner accepted it without a review${seen}` },
          `board.no-review.${answerId}`,
        );
      } catch (error) {
        // The board's own no (something came in between): his yes is not lost, the next try asks him again. Anything else the feed tries again.
        if (!(error instanceof BoardError)) throw error;
        await this.ports.tell(
          task,
          `The owner accepted ${ref} without a review, but it could not be moved: ${error.message}. When that is over, say ${endOf(task)} again: the owner is asked once more.`,
          `no-review-${answerId}`,
          true,
        );
        return { refused: error.message, kind: 'final' };
      }
    }
    await this.ports.tell(
      task,
      `The owner accepted ${ref} without a review: it is ${endOf(task)}.`,
      `no-review-${answerId}`,
      false,
    );
    return 'applied';
  }

  /** He let it begin without a plan and now wants it looked at: its plan comes after all, then its rounds. */
  private async wantsReview(task: Task, answerId: string): Promise<void> {
    await this.ports.note(
      task.id,
      'the owner wants it reviewed: it gets a plan first',
      `board.no-review-wanted.${answerId}`,
    );
    const steps = builtFirstSteps('before', task, { roundStart: roundStartLine(task.id) });
    await this.ports.tell(
      task,
      `The owner wants somebody else to look at ${formatTaskRef(task)}. Keep what you wrote, and do this now:\n${steps}`,
      `no-review-${answerId}`,
      true,
    );
  }

  /**
   * One of the four that nobody else has looked at: the owner must not lose sight of it, so "Leave it open" leaves the ITEM open too. Said before
   * the press is recorded, it keeps the same item (no second one, no notice), and Accept can be pressed on it later. The task and its ferret
   * hear of it once per case.
   */
  private async staysOpen(
    task: Task,
    asked: NoReviewCase,
    pressed: { readonly answerId: string; readonly words: string | undefined },
  ): Promise<ItemApplied> {
    const once = `${task.id}-v${String(asked.version)}-${asked.at}`;
    await this.ports
      .note(
        task.id,
        'the owner leaves it open: nobody else has looked at it yet, and the question stays with the owner',
        `board.no-review-stays.${once}`,
      )
      .then(
        async () =>
          await this.ports.tell(
            task,
            `The owner leaves ${formatTaskRef(task)} open for now: it stays at work, and the question stays with the owner. Ask nothing about it yourself.`,
            `no-review-stays-${once}`,
            false,
          ),
      )
      .catch((error: unknown) => this.ports.warn(said(error)));
    // This press is never recorded, so what he wrote with it goes to the lead here, or he hears that it did not.
    if (pressed.words !== undefined)
      try {
        // First on the task: a message the lead's box refuses is only logged. Long words take two notes; nothing is cut.
        for (const [index, part] of noted(pressed.words).entries())
          await this.ports.note(task.id, part, `board.no-review-words.${pressed.answerId}.${String(index)}`);
        await this.wrote(asked, pressed.words, pressed.answerId);
      } catch (error) {
        this.ports.warn(said(error));
        return {
          refused: 'It stays open, but your words did not reach its ferret. Send them again in a moment.',
          kind: 'final',
        };
      }
    return {
      refused: 'It stays open, and this stays here. Press Accept it when you have looked.',
      kind: 'final',
    };
  }

  private async leftOpen(task: Task, asked: NoReviewCase, answerId: string): Promise<void> {
    await this.ports.note(
      task.id,
      asked.why === 'unseen'
        ? `the owner leaves it open: nobody else has looked at it yet. Later ${asksAgainWords(asked.at)}`
        : `the owner leaves it open: nobody else has looked, and no review can run here. Later ${asksAgainWords(asked.at)}; a review that can run needs no question`,
      `board.no-review-open.${answerId}`,
    );
    await this.ports.tell(
      task,
      `The owner leaves ${formatTaskRef(task)} open: it stays at work. Ask nothing about it yourself. Later ${asksAgainWords(asked.at)}${asked.why === 'unseen' ? '' : '; once a review can run here, start its rounds'}.`,
      `no-review-${answerId}`,
      false,
    );
  }

  /** His yes is for the commit the item named: work made after it was never shown to him, so its ferret has to ask with the newer one. */
  private async asItWasShown(task: Task, asked: NoReviewCase): Promise<ItemApplied> {
    const change = await this.changeOf(task, 'press');
    // The item said already that it could not be read, and it still cannot: there is nothing to hold his yes against.
    if (change.kind === 'later' && asked.at === NO_LOG) return 'applied';
    if (change.kind === 'later')
      return {
        refused: `what was committed cannot be read right now (${change.why}), so newer commits cannot be looked for. Press again to accept it without that look`,
        kind: 'final',
      };
    if (silent(change) && asked.at !== NO_LOG) this.unlooked.add(task.id);
    else this.unlooked.delete(task.id);
    const newest = newestOf(change);
    if (newest === asked.at || newest === NO_LOG) return 'applied';
    const ref = formatTaskRef(task);
    await this.ports
      .tell(
        task,
        `The owner wanted to accept ${ref} without a review, but its commits changed after the question was asked, so that yes does not count. Say ${endOf(task)} again (\`fy task stage ${task.id} ${endOf(task)}\`): the owner is asked about the work as it is now.`,
        `no-review-${task.id}-newer-than-${asked.at}-${newest}`,
        true,
      )
      .catch((error: unknown) => this.ports.warn(said(error)));
    return {
      refused: `the commits of ${ref} changed after this question was asked, so you have not been shown all of the work. Its ferret is told to ask you again`,
      kind: 'final',
    };
  }

  /** The owner wrote something instead of pressing: his words reach the task's lead, and the case may be asked again. */
  async wrote({ id, why }: Pick<NoReviewCase, 'id' | 'why'>, words: string, answerId: string): Promise<void> {
    const task = await this.ports.get(id);
    if (task !== undefined)
      await this.ports.tell(
        task,
        `The owner wrote about ${formatTaskRef(task)}, which ${why === 'unseen' ? 'nobody else has looked at yet' : 'no review can run for'}: ${words}`,
        `no-review-${answerId}`,
        true,
      );
  }
}
