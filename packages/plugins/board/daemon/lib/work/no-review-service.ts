/**
 * NO REVIEW CAN RUN HERE: the way out of the review gate (`review-gate.ts`) for a task that can have no rounds at all (one runtime,
 * a folder with no git, a part of a split plan that is empty). Without it such a task would stand at work for ever: a ferret may not
 * move it, and the owner has no hand control on the board. So the OWNER gets one item: accept it without a review, or leave it open.
 *
 * It is raised only when the gate KNOWS that no review can run (`ReviewStanding.noRounds`); not known means rounds are possible and
 * the ordinary refusal holds.
 *
 * ONE ITEM PER CASE. The case is the plan's version, the reason and the newest commit, all in the item's raise key, so nothing is
 * stored here: said again, the same case finds its item. "Leave it open" is an answer to that case only: a new commit or another
 * reason brings the question back, once. When a review has become possible meanwhile, the open item closes itself.
 */
import { formatTaskRef, type Task, type TaskId, type WorkStageRequest } from '../../../contract/index.ts';
import { type BoardCaller, BoardError, BoardUnavailableError } from '../board/index.ts';
import { type RealChange, shortSha } from './real-change.ts';
import {
  NO_ROUNDS_REASON,
  nobodyLookedWords,
  type NoRoundsWhy,
  type ReviewStanding,
  reviewRefusal,
} from './review-gate.ts';

const REVIEW_POSSIBLE = 'A review can run now, so this needs no answer any more.';

export const ACCEPT = 'accept';
export const LEAVE_OPEN = 'leave-open';

/** What an answer came to: applied, or a sentence for the owner (`gone`: the task moved on, asking again changes nothing). */
export type ItemApplied = 'applied' | { readonly refused: string; readonly kind: 'gone' | 'transient' | 'final' };

const versionOf = (task: Pick<Task, 'work'>): number => task.work.spec?.version ?? 0;

/** Every item of this kind starts so; the ones of one task go on with its id. */
const NO_REVIEW = 'no-review:';
const ofTask = (id: TaskId): string => `${NO_REVIEW}${id}:`;

/** `no-review:<task>:v<plan version>:<reason>:<newest commit>`: one case, one item. */
export const noReviewEntry = (task: Pick<Task, 'id' | 'work'>, why: NoRoundsWhy, change: RealChange): string => {
  const newest = change.kind === 'read' ? change.commits.at(-1) : undefined;
  return `${ofTask(task.id)}v${String(versionOf(task))}:${why}:${newest === undefined ? 'none' : shortSha(newest)}`;
};
/** The same case after its item closed itself (a review was possible for a while) is asked under the next number. */
const again = (entry: string, time: number): string => (time === 0 ? entry : `${entry}:${String(time + 1)}`);
const MAX_AGAIN = 20;
const ENTRY = /^no-review:([A-Za-z0-9]+):v([0-9]+):[a-z-]+:[0-9a-z]+(?::[0-9]+)?$/u;
export const parseNoReviewEntry = (entry: string): { readonly id: TaskId; readonly version: number } | undefined => {
  const found = ENTRY.exec(entry);
  return found?.[1] === undefined ? undefined : { id: found[1] as TaskId, version: Number(found[2]) };
};

export type ItemState = 'none' | 'open' | 'answered' | 'closed';

/** An item that still waits; `close` takes it back, with the one sentence that says why. */
export interface OpenItem {
  readonly entry: string;
  readonly close: (why: string) => Promise<void>;
}

/** The items of this kind, by entry. */
export interface NoReviewItems {
  /** Raises the case's item. Rejects when it could not be raised. */
  raise(entry: string, task: Task, why: NoRoundsWhy, change: RealChange): Promise<void>;
  /** Whether the entry's item was ever raised, and whether it waits, was answered, or closed without an answer. */
  state(entry: string): Promise<ItemState>;
  /** The open items whose entry starts with `prefix`. */
  openUnder(prefix: string): Promise<readonly OpenItem[]>;
}

export interface NoReviewPorts {
  readonly get: (id: TaskId) => Promise<Task | undefined>;
  readonly standing: (task: Task) => Promise<ReviewStanding>;
  readonly change: (task: Task) => Promise<RealChange>;
  /** Why the move to built would be refused with a passed review too (it waits on another task, say); `undefined` when only the review is missing. */
  readonly otherwiseRefused: (task: Task) => Promise<Error | undefined>;
  /** The tasks it still waits for, as references (`&F3`); empty when it may be built. */
  readonly waitsFor: (task: Task) => Promise<readonly string[]>;
  readonly items: NoReviewItems;
  /** The stage move as the owner's act, once per request id. */
  readonly moveAsOwner: (id: TaskId, request: WorkStageRequest, requestId: string) => Promise<unknown>;
  /** A line in the task's own history, once per request id: the task page shows it. */
  readonly note: (id: TaskId, text: string, requestId: string) => Promise<void>;
  /** One line to the task's lead; the same key is one line for ever. */
  readonly tell: (task: Task, text: string, key: string) => Promise<void>;
  readonly warn: (message: string) => void;
}

/** Whether the task still stands where the question about this version of its plan was asked. */
const waits = (task: Task, version: number): boolean =>
  task.dropped === null && task.work.stage === 'work' && versionOf(task) === version;
const said = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export class NoReviewService {
  constructor(private readonly ports: NoReviewPorts) {}

  /**
   * A ferret is about to move the task to built, or said done on it, and the gate will refuse because no review can run: the owner's
   * item is raised FIRST, so the refusal ("the owner gets an item") is true when the ferret reads it. Where the owner has answered
   * this very case already, the ferret reads that instead. Anything else does nothing. Answers whether this was a case for the owner.
   */
  async beforeRefusal(id: TaskId): Promise<boolean> {
    const task = await this.ports.get(id);
    if (task === undefined) return false;
    const standing = await this.ports.standing(task);
    // A pass, a gate that does not hold this task, or a file nobody can read: no question for the owner.
    if (standing.kind !== 'none' || reviewRefusal(task, 'built', standing) === null) return false;
    const why = standing.noRounds;
    if (why === undefined) {
      // An item that cannot be closed now is closed by `tidy`: it is no reason to hide the ordinary next step.
      await this.closeUnder(ofTask(id), REVIEW_POSSIBLE).catch((error: unknown) => this.ports.warn(said(error)));
      return false;
    }
    // The owner is asked only when his yes would build it: until then the ferret reads what is really in the way.
    const other = await this.ports.otherwiseRefused(task);
    if (other !== undefined) throw other;
    let state: ItemState;
    try {
      const change = await this.ports.change(task);
      // Which commit the question is about is part of it: not read now, not asked now.
      if (change.kind === 'later') throw new Error(change.why);
      const first = noReviewEntry(task, why, change);
      let entry = first;
      state = await this.ports.items.state(entry);
      for (let time = 1; state === 'closed' && time < MAX_AGAIN; time += 1) {
        entry = again(first, time);
        state = await this.ports.items.state(entry);
      }
      if (state === 'none') await this.ports.items.raise(entry, task, why, change);
      // An older case of the same task is not asked beside this one.
      await this.closeUnder(ofTask(id), 'There is a newer question about this task.', entry);
    } catch (error) {
      const words = `no review can run for ${formatTaskRef(task)}, and the owner's item about it could not be raised: say it again in a moment`;
      throw new BoardUnavailableError(`${words} (${said(error)})`, words);
    }
    if (state === 'answered')
      throw new BoardError(
        'blocked-by',
        `no review can run for ${formatTaskRef(task)} (${NO_ROUNDS_REASON[why]}), and the owner has answered that already: it stays at work. Raise no item; a new commit asks the owner again`,
      );
    return true;
  }

  /** The same for `fy task stage`: only a FERRET's move to built meets the gate. */
  async beforeMove(id: TaskId, request: WorkStageRequest, caller: BoardCaller): Promise<void> {
    if (caller.kind === 'ferret' && request.stage === 'built') await this.beforeRefusal(id);
  }

  /**
   * On the Board's clock: an open item whose task moved on, or can be reviewed now, closes itself. In the second case the task's lead
   * is told first, with the ordinary next step: it was waiting for the owner. Never rejects.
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
        // Unreadable, or no rounds switched on, is not "a review can run": the item stays as it is.
        if (standing.kind !== 'none' || standing.noRounds !== undefined) continue;
        await this.ports.tell(
          task,
          `A review can run for ${formatTaskRef(task)} now, so the owner is not asked: ${nobodyLookedWords(task.id)}`,
          `${item.entry.replaceAll(':', '-')}-possible`,
        );
        await item.close(REVIEW_POSSIBLE);
      }
    } catch (error) {
      this.ports.warn(`the items about tasks no review can run for were not looked at: ${said(error)}`);
    }
  }

  private async closeUnder(prefix: string, why: string, except?: string): Promise<void> {
    for (const item of await this.ports.items.openUnder(prefix)) if (item.entry !== except) await item.close(why);
  }

  /** The owner pressed. `committed` says Asks has recorded it: only then is anything written. */
  async answered(
    id: TaskId,
    version: number,
    choice: string,
    answerId: string,
    committed: boolean,
  ): Promise<ItemApplied> {
    const task = await this.ports.get(id);
    if (task === undefined || task.dropped !== null) return { refused: 'that task is gone', kind: 'gone' };
    const ref = formatTaskRef(task);
    const waiting = waits(task, version);
    if (choice === LEAVE_OPEN) {
      if (!committed || !waiting) return 'applied';
      await this.ports.note(
        id,
        'the owner leaves it open: nobody else has looked, and no review can run here. A new commit asks the owner again; a review that can run needs no question',
        `board.no-review-open.${answerId}`,
      );
      await this.ports.tell(
        task,
        `The owner leaves ${ref} open: it stays at work. Raise no item about it. A new commit asks the owner again; once a review can run here, start its rounds.`,
        `no-review-${answerId}`,
      );
      return 'applied';
    }
    // A replay of this very answer finds it built: the move is not owed any more, the line to its ferret may be.
    const accepted = committed && task.work.stage === 'built';
    if (!waiting && !accepted)
      return { refused: `${ref} has moved on (it is ${task.work.stage}), so nothing was accepted`, kind: 'gone' };
    if (!committed) {
      // Said before the press is recorded, so the item stays and can be pressed again when the wait is over.
      const blocking = await this.ports.waitsFor(task);
      return blocking.length === 0
        ? 'applied'
        : { refused: `${ref} still waits for ${blocking.join(', ')}: accept it when that is finished`, kind: 'final' };
    }
    if (waiting) {
      try {
        await this.ports.moveAsOwner(
          id,
          { stage: 'built', reason: 'the owner accepted it without a review' },
          `board.no-review.${answerId}`,
        );
      } catch (error) {
        // The board's own no (it waits on another task): the owner reads the reason. Anything else is tried again by the feed.
        if (!(error instanceof BoardError)) throw error;
        return { refused: error.message, kind: 'final' };
      }
    }
    await this.ports.tell(task, `The owner accepted ${ref} without a review: it is built.`, `no-review-${answerId}`);
    return 'applied';
  }
}
