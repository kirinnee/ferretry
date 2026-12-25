/**
 * THE TINY TASK, FROM ITS CHANGE TO THE OWNER'S GOT IT (docs/board.md "A tiny task is judged by its real change"). The rule is
 * `tiny-change.ts`; this service reads the change, does the moves and says who does what next, at the three moments a tiny task may
 * end: its ferret's turn ended, it asked for the stage (`fy task stage`), or it said done (`fy signal done`).
 *
 * - Not tiny: back to its spec, and the ferret is told why.
 * - Not committed: not finished, and the ferret is told once.
 * - Tiny and committed: Built, with ONE item for the owner that says what changed and that nobody else looked. Got it finishes it;
 *   Have it reviewed sends it back to its spec.
 * - Nothing changed (an answer, a look-up): as before, no item. Work was seen and none of it is here: its ferret is asked for the link.
 *
 * IT IS JUDGED UNTIL IT IS DONE, at work and at built: the owner may answer the item in words, and what the ferret then changes is
 * judged like the first change. An item belongs to one newest commit, so he is asked again about what he was not shown, and only then.
 *
 * NOTHING NEW IS STORED. The change is read from git each time, the item is found by its raise key, and a message is sent once by its
 * id, so a restart in the middle, a retry or a repeated event ends in the same one item.
 */
import { formatTaskRef, livePrs, type Task, type TaskId, workLaneOfTask } from '../../../contract/index.ts';
import type { RiskTag, TaskRef, WorkMoveResponse, WorkStageRequest } from '../../../contract/index.ts';
import { WorkMoveResponseSchema } from '../../../contract/index.ts';
import { type AlertAbout, type BoardCaller, BoardError, withEvent } from '../board/index.ts';
import { queueMoved } from '../board/queue-view.ts';
import { requireStanding } from '../board/task-actions.ts';
import { waitingOn } from './dependencies.ts';
import type { WorkHost, WorkPorts } from './stage-service.ts';
import {
  askedUnclear,
  asMake,
  backToSpec,
  isTinyAsk,
  judged,
  laterWords,
  makesChanges,
  newestOf,
  notTinyWords,
  type PlanWords,
  sayFinishedWords,
  saysNotMine,
  sizeWords,
  type TinyVerdict,
  unclearNote,
  unclearWords,
  uncommittedWords,
  unseenWords,
  waitsForAnotherWords,
  waitsForOwnerWords,
} from './tiny-change.ts';
import type { ItemState } from './no-review-service.ts';
import { type RealChange, shortSha } from './real-change.ts';

/** What the owner's one item about a finished tiny task says. */
export interface TinyItem {
  readonly task: Task;
  /** The change as git says it; `undefined` when the folder has no git. */
  readonly change?: Extract<RealChange, { kind: 'read' }>;
  /** Whether "Have it reviewed" is offered: a review may run here, and there is a commit to look at. */
  readonly review: boolean;
}

/** An open item: the task and the newest commit it was raised about. */
interface OpenTiny {
  readonly task: TaskId;
  readonly newest: string;
  readonly close: (why: string) => Promise<void>;
}

/** What a ferret's "it is finished" comes to. */
type Finish =
  /** Nothing to judge, or the owner was shown exactly this: the ordinary way. */
  | { readonly kind: 'ordinary' }
  /** It waits on another task: the ordinary move refuses it, and a done is not taken. */
  | { readonly kind: 'waits' }
  /** Not finished, with the words its ferret reads. */
  | { readonly kind: 'not-yet'; readonly words: string }
  /** The owner has the item about it. */
  | { readonly kind: 'asked'; readonly task: Task; readonly size: string };

export type TinyChoice = 'got-it' | 'review';
/** What an answer came to: applied, or a sentence for the owner (`gone`: the task moved on, asking again changes nothing). */
export type TinyApplied = 'applied' | { readonly refused: string; readonly kind: 'gone' | 'transient' | 'final' };

export interface TinyPorts {
  readonly work: WorkPorts;
  readonly host: WorkHost;
  /** What git says changed in the holder's folder since the task began. Never rejects. */
  readonly change: (task: Task, holder: string) => Promise<RealChange>;
  /** Whether the ferret's own tool calls since a moment show an edit or a commit; asked only when git shows no change. */
  readonly edited: (ferret: string, since: string) => Promise<boolean>;
  readonly focusOf: (ferret: string) => Promise<TaskRef | null>;
  readonly item: {
    /** Raises the item about the change as it stands at `newest`, or finds it: the same twice is one item. */
    raise(newest: string, item: TinyItem): Promise<void>;
    /** How that item stands; `none` when the owner was never shown the change at `newest`. */
    state(task: TaskId, newest: string): Promise<ItemState>;
    /** The open items of one task, or of every task, each with its close. */
    open(task?: TaskId): Promise<readonly OpenTiny[]>;
  };
  /** One message to a ferret, typed once per key; `about` says what becomes of it when the ferret is stopped by then. Never rejects. */
  readonly say: (ferret: string, text: string, key: string, about: AlertAbout) => Promise<void>;
  /** One line to the task's lead, kept until it is taken (a stopped ferret included); rejects when it could not be kept. */
  readonly tell: (task: Task, text: string, key: string) => Promise<void>;
  /** A line of the Board's own in the task's history; the same request twice is one line. */
  readonly note: (task: TaskId, text: string, requestId: string) => Promise<void>;
  /** A ferret's done as a note on its task. */
  readonly noteDone: (task: TaskId, ferret: string, message: string | undefined) => Promise<void>;
  /** The stage move by the ordinary rules, as the ferret that said done or as the owner who pressed. */
  readonly move: (task: TaskId, request: WorkStageRequest, caller: BoardCaller) => Promise<unknown>;
  /** The steps to a plan for a task that is about to stand at its spec. Asked BEFORE the move: when it rejects, nothing has moved. */
  readonly plan: (task: Task) => Promise<PlanWords>;
  /** Whether a review may run for the task once it has a plan: asked of the task as it would stand at its spec. */
  readonly rounds: (task: Task) => Promise<boolean>;
  readonly warn: (message: string) => void;
}

/** How often a done that finished nothing starts its ferret again, since the task last moved; after that its words stand on the task. */
const MOST_WAKES = 2;
/** What `noteDone` writes. */
const DONE_NOTE = /^done: |says it is done$/u;
/** Whether a done that finished nothing starts its ferret again: the done itself ended it, and done, woken, done, woken must not go in a circle. */
const wakes = (task: Task): boolean => {
  const since = task.history.slice(task.history.findLastIndex(event => event.type === 'staged') + 1);
  return since.filter(event => event.type === 'note' && DONE_NOTE.test(event.text)).length < MOST_WAKES;
};
/** How much of a task's history is read: the line that says a question was asked is a note among others. */
const HISTORY = 200;
const said = (error: unknown): string => (error instanceof Error ? error.message : String(error));
const holderOf = (task: Task): string => task.assignee ?? task.owner;
/** The task as it stands after the move back, for the words about it. */
const atSpec = (task: Task): Task => ({ ...task, work: { ...task.work, kind: 'make', stage: 'spec' } });
const atWork = (task: Task): boolean => task.work.stage === 'work';

/** Whether its ferret is still answerable for it: at work, or built by a ferret's own word (never by the owner or a merge). */
const judgeable = (task: Task): boolean => {
  if (atWork(task)) return true;
  if (task.work.stage !== 'built') return false;
  const built = task.history.findLast(event => event.type === 'staged' && event.to === 'built');
  return built?.actor.kind === 'ferret';
};

/** A pull request of the task that is neither merged nor closed: its merge finishes the task, as for every quick task. */
const prOpen = (task: Task): boolean => livePrs(task).some(pr => pr.state !== 'merged' && pr.state !== 'closed');

export class TinyService {
  constructor(private readonly ports: TinyPorts) {}

  /**
   * A ferret's `fy task stage` on a tiny task, around the ordinary move `next`. Any other task, stage or caller passes straight through.
   * `spec` is the ferret's own way back: it met a choice the owner could want differently, so the task is not tiny.
   */
  async around(
    id: TaskId,
    request: WorkStageRequest,
    caller: BoardCaller,
    next: (request: WorkStageRequest) => Promise<WorkMoveResponse>,
  ): Promise<WorkMoveResponse> {
    if (caller.kind !== 'ferret') return await next(request);
    return await this.one(id, async () => {
      const task = await this.read(id);
      if (task === undefined || !isTinyAsk(task)) return await next(request);
      requireStanding('move', await this.ports.host.standing(caller, task), task);
      if (!judgeable(task)) return await next(request);
      if (request.stage === 'spec') {
        const why = request.reason ?? 'something is open the owner could want differently';
        const moved = await this.grow(task, why, caller);
        await this.takeBack(id, 'It gets a plan for your yes now.').catch((error: unknown) =>
          this.ports.warn(said(error)),
        );
        return await this.asItStands(moved);
      }
      const built = !atWork(task);
      const finishes = request.stage === 'built' || (request.stage === 'done' && (built || task.work.kind !== 'make'));
      if (!finishes) return await next(request);
      const finish = await this.finish(task, request.reason, caller);
      if (finish.kind === 'not-yet') throw new BoardError('blocked-by', finish.words);
      if (finish.kind === 'ordinary' || finish.kind === 'waits') return await next(request);
      if (built) {
        // It stands at built already: the owner's Got it finishes it, not its ferret.
        if (request.stage === 'done') throw new BoardError('blocked-by', waitsForOwnerWords(task));
        return await this.asItStands(finish.task);
      }
      return await next(finish.task.work.kind === 'make' ? { ...request, stage: 'built' } : request);
    });
  }

  /**
   * A ferret said done: `true` when the tiny task was dealt with here (its note included), `false` to go the ordinary way. The ordinary
   * way finishes a quick task on the bare word, so it is taken only where the owner has the item or there is nothing to show him.
   */
  async done(ferret: string, message: string | undefined): Promise<boolean> {
    const id = await this.heldBy(ferret);
    if (id === undefined) return false;
    return await this.one(id, async () => {
      const task = await this.read(id);
      if (task === undefined || !isTinyAsk(task) || !judgeable(task)) return false;
      const now = this.ports.work.clock.now();
      try {
        if (holderOf(task) !== ferret) {
          // It only looks at the task: its word is kept and finishes nothing.
          await this.ports.noteDone(id, ferret, message);
          return true;
        }
        const finish = await this.finish(task, message, { kind: 'ferret', ferret });
        if (finish.kind === 'ordinary') return false;
        if (finish.kind === 'asked' && atWork(task)) {
          // An open pull request still holds it: the ordinary done is recorded and finishes it when that is over.
          if (prOpen(task) || finish.task.work.kind !== 'make') return false;
          await this.ports.move(id, { stage: 'built', reason: `tiny: ${finish.size}` }, { kind: 'ferret', ferret });
        }
        await this.ports.noteDone(id, ferret, message);
        if (finish.kind === 'not-yet' || finish.kind === 'waits')
          await this.ports.say(
            ferret,
            finish.kind === 'waits' ? waitsForAnotherWords(task) : finish.words,
            `tiny-done-${id}-${now}`,
            { task: id, start: finish.kind === 'not-yet' && wakes(task) },
          );
        return true;
      } catch (error) {
        // Not finished in silence: the task stays where it is and the ferret says it again. The done is kept, so that it is counted: one that
        // could not even be kept starts nobody, or an error that lasts would go done, woken, done without end.
        const kept = await this.ports.noteDone(id, ferret, message).then(
          () => true,
          () => false,
        );
        this.ports.warn(`the done of ${ferret} on ${formatTaskRef(task)} was not finished: ${said(error)}`);
        await this.ports.say(
          ferret,
          `${formatTaskRef(task)} could not be finished just now: say it again with \`fy task stage ${task.id} built\`.`,
          `tiny-again-${id}-${now}`,
          { task: id, start: kept && wakes(task) },
        );
        return true;
      }
    });
  }

  /**
   * The ferret's turn ended: the moment a change stands that its ferret may never say done about, or one that grew after the owner was
   * asked. Answers whether its task is a tiny one, judged here. Never rejects.
   */
  async turnEnded(ferret: string): Promise<boolean> {
    try {
      const id = await this.heldBy(ferret);
      if (id === undefined) return false;
      return await this.one(id, async () => {
        const task = await this.read(id);
        if (task === undefined || !isTinyAsk(task) || holderOf(task) !== ferret || !judgeable(task)) return false;
        const { verdict, change, worked } = await this.look(task);
        const newest = newestOf(change);
        // Its turn just ended, so it is there; stopped in between, the words stand on the task and nothing is started for them.
        const about = { task: id, start: false };
        if (verdict.kind === 'not-tiny')
          await this.ports.say(
            ferret,
            await this.sentBack(task, verdict, { kind: 'daemon' }),
            `tiny-grown-${id}`,
            about,
          );
        else if (verdict.kind === 'uncommitted')
          await this.ports.say(ferret, uncommittedWords(task, verdict.files), `tiny-commit-${id}`, about);
        else if (verdict.kind === 'unseen') {
          // A turn in which it only read or asked says nothing yet: the line is for one that was seen working.
          if (atWork(task) && worked) await this.ports.say(ferret, unseenWords(task), `tiny-link-${id}`, about);
        } else if (verdict.kind === 'tiny') {
          if (verdict.unclear && !askedUnclear(task, newest))
            await this.ports.say(ferret, await this.askUnclear(task, verdict), `tiny-rest-${id}-${newest}`, about);
          else if (!prOpen(task) && (await this.ports.item.state(id, newest)) === 'none')
            await this.ports.say(ferret, sayFinishedWords(task, verdict.change), `tiny-say-${id}-${newest}`, about);
        }
        return true;
      });
    } catch (error) {
      this.ports.warn(`the change of ${ferret}'s tiny task was not looked at: ${said(error)}`);
      return false;
    }
  }

  /** On the Board's clock: an open item whose task is no tiny one any more closes itself. Never rejects. */
  async tidy(): Promise<void> {
    try {
      for (const item of await this.ports.item.open()) {
        const task = await this.read(item.task);
        if (task === undefined || !isTinyAsk(task))
          await item.close('The task moved on, so this needs no answer any more.');
      }
    } catch (error) {
      this.ports.warn(`the items about small changes were not looked at: ${said(error)}`);
    }
  }

  /** The owner pressed: `committed` says Asks has recorded it, and only then is anything written. */
  async answered(
    asked: { readonly task: TaskId; readonly newest: string },
    choice: TinyChoice,
    answerId: string,
    committed: boolean,
  ): Promise<TinyApplied> {
    const id = asked.task;
    return await this.one(id, async () => {
      const task = await this.read(id);
      if (task === undefined || task.dropped !== null) return { refused: 'that task is gone', kind: 'gone' };
      return choice === 'got-it'
        ? await this.gotIt(task, asked.newest, committed)
        : await this.review(task, answerId, committed);
    });
  }

  private async gotIt(task: Task, shown: string, committed: boolean): Promise<TinyApplied> {
    const ref = formatTaskRef(task);
    if (task.work.stage === 'done' || (isTinyAsk(task) && atWork(task))) return 'applied';
    if (!isTinyAsk(task) || task.work.stage !== 'built')
      return { refused: `${ref} is ${task.work.stage} by now: it gets a plan for your yes`, kind: 'gone' };
    if (!committed) return await this.asItWasShown(task, shown);
    // It waits on another task: the owner has seen the change, and the task finishes the ordinary way when it is free.
    if ((await waitingOn(task, this.ports.work)).length > 0) return 'applied';
    await this.ports.move(task.id, { stage: 'done', reason: 'the owner has seen it' }, { kind: 'owner' });
    return 'applied';
  }

  /** A Got it is for the change he was shown. What came after it is said to be finished by its ferret first, and then he is asked again. */
  private async asItWasShown(task: Task, shown: string): Promise<TinyApplied> {
    const { verdict, change } = await this.look(task);
    const newest = newestOf(change);
    const ref = formatTaskRef(task);
    if (verdict.kind === 'later')
      return {
        refused: `what was changed cannot be read right now (${verdict.why}): press again in a moment`,
        kind: 'final',
      };
    if (verdict.kind === 'not-tiny')
      return {
        refused: `${ref} grew after this question was asked: ${verdict.why}. It needs a plan for your yes`,
        kind: 'final',
      };
    if (newest === shown || verdict.kind !== 'tiny') return 'applied';
    await this.ports.say(holderOf(task), sayFinishedWords(task, verdict.change), `tiny-say-${task.id}-${newest}`, {
      task: task.id,
      start: true,
    });
    return {
      refused: `more was committed for ${ref} after this question was asked, so you have not been shown all of it. Its ferret is told to ask you again`,
      kind: 'final',
    };
  }

  private async review(task: Task, answerId: string, committed: boolean): Promise<TinyApplied> {
    const standing = isTinyAsk(task) && (atWork(task) || task.work.stage === 'built');
    // The first try of this very answer moved it and could not tell the ferret: the words are owed, the move is not.
    const moved = committed && !standing && task.work.stage === 'spec' && task.work.triage?.quick !== true;
    if (!standing && !moved)
      return {
        refused: `${formatTaskRef(task)} is ${task.work.stage} already: ask for a review as new work`,
        kind: 'gone',
      };
    if (!committed) return 'applied';
    const holder = holderOf(task);
    const change = await this.ports.change(task, holder);
    const plan = await this.ports.plan(atSpec(task));
    if (standing) await this.grow(task, 'the owner wants it reviewed', { kind: 'owner' });
    await this.ports.tell(
      task,
      notTinyWords(
        task,
        'the owner wants somebody else to review it',
        change.kind === 'read' ? change.commits : [],
        plan,
      ),
      `tiny-review-${answerId}`,
    );
    return 'applied';
  }

  /** The owner wrote instead of pressing: his words reach the task's lead. */
  async wrote(id: TaskId, words: string, answerId: string): Promise<void> {
    const task = await this.read(id);
    if (task !== undefined)
      await this.ports.tell(
        task,
        `The owner wrote about ${formatTaskRef(task)}, your small change: ${words}\nWhat you change for it is judged like the first change: commit it and say \`fy task stage ${task.id} built\` again. Is it more than a small change? Then \`fy task stage ${task.id} spec --reason "…"\`.`,
        `tiny-${answerId}`,
      );
  }

  /** One thing at a time per task: a turn's end and a done of the same ferret arrive together. */
  private async one<T>(id: TaskId, work: () => Promise<T>): Promise<T> {
    return await this.ports.work.serial.run(`board:tiny:${id}`, work);
  }

  /** The task with enough of its history to know what its ferret was asked already. */
  private async read(id: TaskId): Promise<Task | undefined> {
    return await this.ports.work.store.get(id, { tail: HISTORY });
  }

  private async heldBy(ferret: string): Promise<TaskId | undefined> {
    const focus = await this.ports.focusOf(ferret);
    const machine = this.ports.work.machineId();
    return focus === null || (focus.machineId !== undefined && focus.machineId !== machine) ? undefined : focus.id;
  }

  private async look(
    task: Task,
  ): Promise<{ readonly verdict: TinyVerdict; readonly change: RealChange; readonly worked: boolean }> {
    const holder = holderOf(task);
    const change = await this.ports.change(task, holder);
    const blank = change.kind === 'read' && change.files.length === 0 && change.uncommitted.length === 0;
    const asks = change.kind === 'unread' || (blank && makesChanges(task));
    const worked = asks && (prOpen(task) || (await this.ports.edited(holder, task.createdAt)));
    return { verdict: judged(task, change, worked), change, worked };
  }

  /** What "it is finished" comes to, at work and at built alike. Everything it needs is written here, except the move to built. */
  private async finish(task: Task, reason: string | undefined, caller: BoardCaller): Promise<Finish> {
    const { verdict, change } = await this.look(task);
    const newest = newestOf(change);
    const notMine = saysNotMine(reason);
    switch (verdict.kind) {
      case 'nothing':
        return { kind: 'ordinary' };
      case 'later':
        return { kind: 'not-yet', words: laterWords(task, verdict.why) };
      case 'not-tiny':
        return { kind: 'not-yet', words: await this.sentBack(task, verdict, caller) };
      case 'uncommitted':
        if (!notMine) return { kind: 'not-yet', words: uncommittedWords(task, verdict.files) };
        break;
      case 'unseen':
        if (!notMine) return { kind: 'not-yet', words: unseenWords(task) };
        break;
      case 'tiny':
        if (verdict.unclear && !askedUnclear(task, newest)) {
          const words = await this.askUnclear(task, verdict);
          if (!notMine) return { kind: 'not-yet', words };
        }
        break;
      case 'unknown':
        break;
    }
    // A task that waits on another one is not finished: the owner is not told of a change too early.
    if ((await waitingOn(task, this.ports.work)).length > 0) return { kind: 'waits' };
    const state = await this.ports.item.state(task.id, newest);
    // He was shown exactly this and answered in words or put it away: nothing new to ask.
    if (state === 'answered' || state === 'again') return { kind: 'ordinary' };
    const made = verdict.kind === 'tiny' && atWork(task) ? await this.made(task) : task;
    // The item first, then the move: a process that ends in between leaves the ferret's request to be said again, and it finds the item.
    if (state === 'none') {
      await this.raise(made, newest, change);
      for (const item of await this.ports.item.open(task.id))
        if (item.newest !== newest) await item.close('More was committed since, so a newer question took its place.');
    }
    const size = change.kind === 'read' ? sizeWords(change.files) : 'nobody can say what changed';
    return { kind: 'asked', task: made, size };
  }

  /** The question about the rest in the folder. Its line in the history is written first, so it is asked once. */
  private async askUnclear(task: Task, verdict: Extract<TinyVerdict, { kind: 'tiny' }>): Promise<string> {
    const newest = newestOf(verdict.change);
    await this.ports.note(task.id, unclearNote(newest), `board.tiny-rest.${task.id}.${newest}`);
    return unclearWords(task, verdict.change);
  }

  private async takeBack(id: TaskId, why: string): Promise<void> {
    for (const item of await this.ports.item.open(id)) await item.close(why);
  }

  private async asItStands(task: Task): Promise<WorkMoveResponse> {
    return WorkMoveResponseSchema.parse({ ...(await this.ports.host.view(task.id, [task])), made: [] });
  }

  private async raise(task: Task, newest: string, change: RealChange): Promise<void> {
    const read = change.kind === 'read' ? change : undefined;
    await this.ports.item.raise(newest, {
      task,
      ...(read === undefined ? {} : { change: read }),
      review: read !== undefined && read.commits.length > 0 && (await this.ports.rounds(atSpec(task))),
    });
  }

  /** Sends a task that is not tiny back to its spec, and answers what its ferret reads about it. */
  private async sentBack(
    task: Task,
    verdict: Extract<TinyVerdict, { kind: 'not-tiny' }>,
    caller: BoardCaller,
  ): Promise<string> {
    const plan = await this.ports.plan(atSpec(task));
    await this.grow(task, `not tiny: ${verdict.why}`, caller, verdict.tag);
    // An item that cannot be closed now is closed by `tidy`: the way back is not undone for it.
    await this.takeBack(
      task.id,
      `It is more than a small change: ${verdict.why}. It gets a plan for your yes now.`,
    ).catch((error: unknown) => this.ports.warn(said(error)));
    return notTinyWords(task, verdict.why, verdict.commits, plan);
  }

  /** Back to its spec, in one write judged on the row it holds. The commits stand in the task's history, for a ferret that comes later. */
  private async grow(task: Task, reason: string, caller: BoardCaller, tag?: RiskTag): Promise<Task> {
    const { work: ports, host } = this.ports;
    let before: Task | undefined;
    const grown = await host.write(task.id, async current => {
      if (current === undefined) throw new BoardError('not-found', `there is no ${formatTaskRef(task)}`);
      if (!isTinyAsk(current)) throw new BoardError('version-conflict', 'the task changed meanwhile: read it again');
      before = current;
      const now = ports.clock.now();
      const decided = backToSpec(current, reason, now, tag);
      if (!decided.ok) throw new BoardError(decided.error.code, decided.error.message);
      const { work, from, to } = decided.value;
      const lane = workLaneOfTask({ work, assignee: current.assignee });
      const stored = ports.valid(
        withEvent(
          { ...current, work, laneId: lane },
          { type: 'staged', from, to, reason, lane },
          { now, actor: await ports.actorOf(caller) },
        ),
      );
      return { task: stored, result: stored };
    });
    if (queueMoved(before, grown)) await host.settleAfterWrite();
    await host.afterWrite(caller, grown, [grown.projectId]);
    return grown;
  }

  /** An `act` that changed files is a make task from here on: it is built, seen by the owner and can be reviewed. */
  private async made(task: Task): Promise<Task> {
    if (task.work.kind === 'make') return task;
    const { work: ports, host } = this.ports;
    return await host.write(task.id, async current => {
      if (current === undefined || !isTinyAsk(current) || !atWork(current))
        throw new BoardError('version-conflict', 'the task changed meanwhile: read it again');
      const stored = ports.valid(
        withEvent(
          { ...current, work: asMake(current.work) },
          { type: 'note', text: 'it changed files, so it is built and shown to the owner like any made thing' },
          { now: ports.clock.now(), actor: await ports.actorOf({ kind: 'daemon' }) },
        ),
      );
      return { task: stored, result: stored };
    });
  }
}

/** The commits as the owner reads them. */
export const commitWords = (commits: readonly string[]): string =>
  `${commits.length === 1 ? 'commit' : 'commits'} ${commits.map(shortSha).join(', ')}`;
