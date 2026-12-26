/**
 * THE REBUILD LOOP'S ENGINE. Every round one fresh ferret builds the whole piece from the base; a program checks it; all reviewers read
 * it at once; one ferret weighs what they found; a program judges. Not passed: the next builder starts from the base with ONE review.
 *
 *   building    the try folder on the base, the builder, ONE commit, the checks (red: named tools, then the same builder goes on)
 *   reviewing   every review seat at once, the weighing, the named tools for what is only mechanical
 *   judging     pass, or a failed round: the limits first, then the next round or the two late checks
 *   designing   the checkpointer (may stop the loop and ask), then the redesign check
 *
 * WHAT MAKES IT SAFE TO CUT ANYWHERE. A step reads rows and the book, does one thing and writes it down; nothing is remembered between
 * two steps. Right before every effect the round is asked for again (`holds`: the run active at this generation, the round open at this
 * rev, the plan unchanged, the loop still wanted). A write that lost that race lands nowhere. So a restart goes on where the rows
 * stand, starts nobody twice (a start is saved before it is made) and tells nothing twice (the outbox).
 *
 * A run of the older kind of loop has no mark `loop: 'rebuild'`: this engine ends it once, with the reason, and drives no other.
 */
import { err, ok, type Result } from '@ferretry/std';
import {
  type Book,
  type BreakerReason,
  OWNER_CHOICES,
  type RebuildSettings,
  type ReviewSeat,
  type RoundRunRow,
  type Try,
  BUILDER_SEAT,
  CHECKPOINTER_SEAT,
  DAMPENER_SEAT,
  REDESIGN_SEAT,
  ROUND_TIMES,
  evaluateLimits,
  judgeBuild,
  checkName,
  reviewSeats,
  thinksNow,
} from '../../../contract/index.ts';
import { SHOWN_COMMANDS } from '../../../contract/shown-commands.ts';
import type { RoundRecord, RoundStore } from '../round-store.ts';
import { reviewPlanOf } from '../rounds/assess.ts';
import { type Checkpoint, runCheckpoint } from '../rounds/checkpoint.ts';
import { helpersLines } from '../rounds/ended-helpers.ts';
import type { Epoch, Ledger, OutboxEntry } from '../rounds/ledger.ts';
import type { RoundBoard, RoundCommands, RoundGit, RoundLimits, TaskFacts } from '../rounds/ports.ts';
import type { RunStore } from '../rounds/run-store.ts';
import { busyCauseOf, type StepFailing } from '../rounds/step-failing.ts';
import type { BookStore } from './book-store.ts';
import { History, checkpointOf, redOf } from './history.ts';
import { type NeedFacts, designOf, needView, openNeeds } from './needs.ts';
import { type ReadPlan, goalsShown, planOf } from './plan.ts';
import type {
  LeadFolder,
  LoopFerrets,
  LoopParts,
  LoopResults,
  SeatFacts,
  SeatStop,
  SeatWords,
  Tries,
  TryFolder,
  TryRun,
} from './ports.ts';
import type { SeatRow, SeatStore } from './seat-store.ts';
import { checkpointStop, limitStop } from './stop-words.ts';
import { type Seat, type SeatPlace, type SeatState, Seats } from './seats.ts';
import { tryRef } from './tries.ts';
import { LOGIN_BACK_WORDS } from './words.ts';

export interface EngineDeps {
  readonly rounds: RoundStore;
  readonly runs: RunStore;
  readonly ledger: Ledger;
  readonly books: BookStore;
  readonly seats: SeatStore;
  readonly board: Pick<RoundBoard, 'facts'>;
  readonly ferrets: LoopFerrets;
  readonly git: RoundGit;
  readonly leadFolder: LeadFolder;
  /** The clean copy is made inside the try folder (`checks.ts`). */
  readonly commands: RoundCommands;
  readonly limits: Pick<RoundLimits, 'gate' | 'ceiling'>;
  readonly tries: Tries;
  readonly words: SeatWords;
  readonly results: LoopResults;
  readonly family: LoopParts['family'];
  readonly settings: (project: string) => RebuildSettings;
  /** Says on the run that it does not move, and since when; its item for the owner is raised from there. */
  readonly still: Pick<StepFailing, 'failed' | 'leadUnread' | 'busy' | 'worked' | 'forget'>;
  /** A run changed: whoever shows where it stands reads it afresh. */
  readonly changed: (task: string) => void;
  readonly nowMs: () => number;
  readonly warn: (what: string, detail: Readonly<Record<string, string | number | boolean | null | undefined>>) => void;
}

/** Whether there is more to do at once, or the loop waits for somebody. */
type Went = 'on' | 'waits';

const BUILT_STAGES = ['built', 'proven', 'done'];
/** Far more steps than a round has between two waits: a run that keeps going past it is left to the next look. */
const MAX_STEPS = 60;
/** An error that waiting does not cure is tried again this long; then the loop stops and says it, so nothing stands still unseen. */
const TROUBLE_MS = 10 * 60_000;
/** A builder whose end could not be read is looked at again this long; then it counts as stopped by something else. */
const UNREAD_MS = 10 * 60_000;
/** A builder the login limit stopped is woken at most this many times in a row without one new change in its folder. */
const WAKES_WITHOUT_CHANGE = 3;
/** A run that ended this long ago has given its folder back. */
const FOLDER_LOOK_MS = 24 * 60 * 60_000;
/** A folder that could not be saved for a whole day is tried this seldom: each try reads the whole project. */
const STAYS_LOOK_MS = 60 * 60_000;
/** A seat other than the builder's gets one more ferret when the first never answers. */
const SEAT_ATTEMPTS = 2;

/** One step's world: the run, its open round, the plan it is built on and what the project's files say. */
interface Step {
  readonly run: RoundRunRow;
  readonly round: RoundRecord;
  readonly facts: TaskFacts;
  readonly plan: ReadPlan;
  readonly settings: RebuildSettings;
  readonly book: Book;
  /** The number this run's last allowed round has: a run after "More rounds" goes on counting where the one before it stopped. */
  readonly of: number;
}

/** A try that stands: its row in the book and the folder every ferret of the round works in. */
interface Standing {
  readonly attempt: Try;
  readonly folder: TryFolder;
}

const epochOf = ({
  run,
  round,
  plan,
}: Pick<Step, 'run' | 'round'> & { readonly plan: Pick<ReadPlan, 'digest'> }): Epoch => ({
  task: run.task,
  generation: run.generation,
  n: round.n,
  rev: round.rev,
  spec: plan.digest,
});

const keyOf = ({ task, generation }: Pick<RoundRunRow, 'task' | 'generation'>): string =>
  `${task}:${String(generation)}`;

const tryRunOf = (run: Pick<RoundRunRow, 'task' | 'generation' | 'lead' | 'config'>): TryRun => ({
  task: run.task,
  generation: run.generation,
  lead: run.lead,
  folder: run.config.folder,
});

/** A round the program judged good, with the commit and the plan it was judged on. */
interface Passed {
  readonly round: RoundRecord;
  readonly sha: string;
  readonly spec: string;
}

/** What a round came to. `others`: what is wrong beside the open faults. */
interface Judged {
  readonly pass: boolean;
  readonly reasons: readonly string[];
  readonly faults: number;
  readonly others: readonly string[];
}

/**
 * Said to the lead of a run that an older program started with the loop that is gone, once, at the first look of this one. The run is ended
 * as stopped (its ferrets are stopped as at every end) and stays readable; nothing is started in its place.
 */
const OLD_LOOP_GONE =
  'an update took this older kind of loop away. Its ferrets are stopped and its work is still in the folder. Start the loop again if the task still needs one';

export class RebuildEngine {
  private readonly keeper: Seats;
  private readonly history: History;
  /** The tasks a step is under way for, of which run, and whether somebody asked again meanwhile. */
  private readonly driving = new Map<string, { again: boolean; generation?: number; readonly done: Promise<void> }>();
  private sweeping: Promise<void> | undefined;
  /** The finished runs whose folder is gone; after a restart each is asked for once more, which changes nothing. */
  private readonly emptied = new Set<string>();
  /** The finished runs whose folder could not be saved: since when, and when it was tried last. Said once. */
  private readonly stays = new Map<string, { readonly since: number; readonly tried: number }>();
  private lookedBack = false;
  /**
   * What goes wrong for a run, and since when: a clock for each thing, so two that take turns never start each other's again. A step
   * without any ends them all, and the next run of the task has its own. Only clocks: after a restart they begin again.
   */
  private readonly troubles = new Map<string, Map<string, number>>();
  /**
   * What the login limit did to the builder of a turn: when it last ended, what stood in its folder then, how many ends in a row left it
   * unchanged, and how long it really ran in all (the minutes of a turn count over all its wakes). Only clocks: after a restart they begin again.
   */
  private readonly limitStops = new Map<
    string,
    { endedAt: number; tree: string; same: number; ranMs: number; failed: boolean }
  >();
  /** The runs whose last step met a trouble. */
  private readonly troubled = new Set<string>();
  /** The runs that do not move, by their last step: a trouble, a lead nobody can read, no room on the computer. */
  private readonly stands = new Set<string>();
  /** Why a start is put off, as last heard; whoever shows where a loop is asks for it. */
  private readonly putOff = new Map<string, string>();
  /** The finished runs somebody still works for: asked again at every look, however long ago they ended. */
  private readonly later = new Map<string, { readonly task: string; readonly generation: number }>();

  constructor(private readonly deps: EngineDeps) {
    this.keeper = new Seats(deps);
    this.history = new History(deps.rounds, deps.books);
  }

  /** Not so: a run an older program started with the loop that is gone. */
  static owns(run: Pick<RoundRunRow, 'config'>): boolean {
    return run.config.loop === 'rebuild';
  }

  /**
   * One look at every run. Checks may take minutes, so each run goes on by itself and this does not wait for it: one slow run never
   * holds up another. A run already under way looks once more when it is done.
   */
  async tick(): Promise<void> {
    // One that is still at it is enough: a stop may take a while, and looks must not queue up behind it.
    if (this.sweeping === undefined) void this.clear();
    for (const run of await this.deps.runs.active()) {
      const under = this.driving.get(run.task);
      if (under !== undefined) under.again = true;
      else this.start(run.task);
    }
  }

  /** Every step under way is over (a test, a shutdown). */
  async idle(): Promise<void> {
    while (this.driving.size > 0 || this.sweeping !== undefined)
      await Promise.all([...[...this.driving.values()].map(each => each.done), this.sweeping]);
  }

  private start(task: string): void {
    const drive = async (): Promise<void> => {
      // The entry below is made before this goes on.
      await Promise.resolve();
      let over = false;
      let key: string | undefined;
      try {
        for (let index = 0; index < MAX_STEPS; index += 1) {
          const run = await this.deps.runs.get(task);
          if (run === undefined || run.state !== 'active') {
            over = true;
            break;
          }
          const under = this.driving.get(task);
          if (under !== undefined) [under.again, under.generation] = [false, run.generation];
          key = keyOf(run);
          this.troubled.delete(key);
          this.stands.delete(key);
          const went = await this.step(run);
          if (!this.troubled.has(key)) this.troubles.delete(key);
          if (!this.stands.has(key)) await this.deps.still.worked(run);
          if (went === 'waits' && this.driving.get(task)?.again !== true) break;
        }
      } catch (error) {
        await this.failed(task, key, String(error));
      } finally {
        this.driving.delete(task);
        // Only now nothing of ours can still be at work in the folder.
        if (over) void this.clear();
      }
    };
    this.driving.set(task, { again: false, done: drive() });
  }

  /** A step that throws (a damaged book, a store that does not answer) is tried again, and never for ever. */
  private async failed(task: string, key: string | undefined, error: string): Promise<void> {
    const what = 'a step of the loop';
    this.deps.warn('a loop step failed', { task, error });
    // Not even the run could be read: there is nothing to put a clock to, and nothing that could be ended.
    if (key === undefined) return;
    this.troubleSince(key, what);
    const generation = this.driving.get(task)?.generation;
    if (generation !== undefined) await this.deps.still.failed({ task, generation });
    if (!this.overdue(key, what)) return;
    try {
      const run = await this.deps.runs.get(task);
      if (run?.state !== 'active' || keyOf(run) !== key) return;
      // A book that cannot be read says nothing of a pass.
      const passed = await this.passedOf(run, await this.deps.rounds.latestRound(task)).catch(() => undefined);
      if (passed === undefined) await this.end(run, 'stopped', `${what} fails again and again: ${error}`);
    } catch (again) {
      this.deps.warn('a loop that fails could not be stopped yet', { task, error: String(again) });
    }
  }

  // ── one step ──────────────────────────────────────────────────────────────────────────────────────────────────────────────

  async step(run: RoundRunRow): Promise<Went> {
    if (!RebuildEngine.owns(run)) return await this.end(run, 'stopped', OLD_LOOP_GONE);
    const { board, ferrets, rounds, books, nowMs } = this.deps;
    const round = await rounds.latestRound(run.task);
    // Asked before anything that may stop the loop: a build that passed is never lost to a deadline or a change while it is handed over.
    const passed = await this.passedOf(run, round);
    if (passed !== undefined) return await this.pass(run, passed);
    const facts = await board.facts(run.task);
    if (facts === undefined) return await this.end(run, 'stopped', `${run.task} is gone from the board`);
    // Gone only in a complete roster: while the records are still loading after a restart, the run stays exactly as it is.
    const lead = await ferrets.leadStanding(run.lead);
    if (lead === 'unknown') {
      this.stands.add(keyOf(run));
      await this.deps.still.leadUnread(run);
      return 'waits';
    }
    if (lead === 'gone') return await this.end(run, 'stopped', `the lead ${run.lead} no longer exists`);
    if (facts.stage !== undefined && BUILT_STAGES.includes(facts.stage))
      return await this.end(run, 'completed', `${run.task} was moved to ${facts.stage} without this loop`);
    if (facts.stage !== 'work')
      return await this.end(run, 'stopped', `${run.task} is ${facts.stage ?? 'not on the board’s work lanes'}`);
    const settings = this.deps.settings(run.project);
    const plan = planOf(facts);
    if (!plan.ok) return await this.end(run, 'stopped', plan.error.join('; '));
    const mine = round !== undefined && round.generation === run.generation;
    if (mine && round.specDigest !== plan.value.digest)
      return await this.end(run, 'stopped', 'the plan changed: start the loop again on the new one');
    if (facts.deadlineMs !== undefined && nowMs() >= facts.deadlineMs)
      return await this.trip(run, round, ['deadline-passed'], 'The deadline has passed.');
    if (!mine) {
      await this.deps.ledger.open(run, (round?.n ?? 0) + 1, nowMs(), plan.value.digest);
      this.deps.changed(run.task);
      return 'on';
    }
    const step: Step = {
      run,
      round,
      facts,
      plan: plan.value,
      settings,
      book: await books.read(run.task),
      of: (await this.history.before(run)) + settings.rounds,
    };
    await this.noSecondBuilder(step);
    switch (round.state) {
      case 'building':
        return await this.building(step);
      case 'reviewing':
        return await this.reviewing(step);
      case 'judging':
        return await this.judging(step);
      case 'designing':
        return await this.designing(step);
      case 'closed':
        return await this.afterUnfinished(step);
    }
  }

  /**
   * A builder of a round that is over, which the owner brought back while a newer round works in the same folder, is stopped, and the lead is told
   * once why and where its files are: two builders never write in one folder. Asked at each look, the seats seen ended included.
   */
  private async noSecondBuilder(step: Step): Promise<void> {
    const { run, round } = step;
    if (round.state === 'closed') return;
    for (const seat of await this.deps.seats.buildersOfClosedRounds(run.task, run.generation)) {
      if ((await this.deps.ferrets.look(seat.ferret)).standing !== 'live') continue;
      const left = await this.deps.ferrets
        .stopAll(seat.ferret, 'a newer builder works in the same folder')
        .catch(() => 1);
      if (left > 0) {
        this.deps.warn('a builder of an earlier round cannot be stopped', {
          task: run.task,
          round: seat.round,
          ferret: seat.ferret,
        });
        continue;
      }
      await this.tell(
        step,
        `second-builder:${String(seat.round)}:${seat.ferret}`,
        `The builder of round ${String(seat.round)} was started again while a newer one works in the same folder, so it was stopped. Anything it changed since then lies in that same folder: look at it before you take the result.`,
      );
    }
  }

  /** The one question before every effect. The Board is asked afresh: a plan's yes taken back stops the next start. */
  private async holds(step: Step): Promise<boolean> {
    const facts = await this.deps.board.facts(step.run.task);
    if (facts === undefined) return false;
    const plan = planOf(facts);
    if (!plan.ok || plan.value.digest !== step.plan.digest) return false;
    return await this.deps.ledger.holds(epochOf(step));
  }

  /** One guarded write of the round. Refused: somebody else moved it, and the next look reads what stands. */
  private async write(
    step: Step,
    kind: string,
    patch: Parameters<Ledger['step']>[2],
    outbox: readonly OutboxEntry[] = [],
  ): Promise<Went> {
    const landed = await this.deps.ledger.step(epochOf(step), kind, patch, this.deps.nowMs(), outbox);
    this.deps.changed(step.run.task);
    return landed ? 'on' : 'waits';
  }

  // ── building ──────────────────────────────────────────────────────────────────────────────────────────────────────────────

  private async building(step: Step): Promise<Went> {
    const { run, round, settings } = step;
    const stood = await this.standing(step);
    if (!stood.ok) return await this.trouble(step, 'the work folder', stood.error);
    if (stood.value === undefined) return 'on';
    const { folder } = stood.value;
    // Every checkpoint of the round is one turn of its builder; the turn after a red one is the same ferret, woken.
    const turn = round.visit + 1;
    const rows = await this.deps.seats.seats(run.task, round.n);
    const worked = await this.turn(step, stood.value, turn, rows);
    if (worked.kind === 'waits') return await this.waitsFor(step, 'builder', worked.why);
    if (worked.kind === 'moved') return 'waits';
    if (worked.kind === 'fails') return await this.trouble(step, 'the start of the builder', worked.why);
    if (worked.kind === 'lost') return await this.unfinished(step, `the builder ${worked.why}`);
    if (worked.kind !== 'ended') {
      await this.runsAgain(step, 'builder');
      return 'waits';
    }
    if (worked.overTime === true)
      return await this.unfinished(
        step,
        `the builder was not finished after ${String(settings.minutes.builder)} minutes`,
      );
    if (worked.stop !== undefined)
      return await this.notFinished(step, stood.value, turn, rows, { ferret: worked.ferret, stop: worked.stop });
    // A helper it left running could still write into the folder while the commit is made.
    if ((await this.deps.ferrets.stopAll(worked.ferret, 'the builder has finished')) > 0)
      return await this.trouble(step, 'the end of the builder', 'a ferret it started still runs and cannot be stopped');

    if (!(await this.holds(step))) return 'waits';
    const message = `${step.plan.title}\n\nBuilt for ${run.task} in round ${String(round.n)}.`;
    const built = await folder.squash(message);
    if (!built.ok) return await this.trouble(step, 'the commit of the build', built.error);
    if (built.value.kind === 'nothing-changed')
      return await this.unfinished(step, `the builder changed nothing: read what it said last (${worked.ferret})`);
    let { sha } = built.value;
    let checkpoint = await this.check(step, folder, sha, turn);
    if (checkpoint === undefined) return 'waits';
    if (redOf(checkpoint).length > 0 && settings.quickFix.length > 0) {
      const tidy = await folder.tidy(sha, settings.quickFix, message);
      if (tidy.ok && tidy.value.kind === 'commit') {
        const again = await this.check(step, folder, tidy.value.sha, turn);
        if (again === undefined) return 'waits';
        [sha, checkpoint] = [tidy.value.sha, again];
      }
    }
    const red = redOf(checkpoint);
    const goesOn = red.length > 0 && turn <= settings.sentBack;
    await this.deps.books.putTry(run.task, at(step), goesOn ? { sentBack: turn } : { sha }, this.deps.nowMs());
    if (goesOn) return await this.write(step, 'red', { visit: turn, checkpoint });
    // Still red after the last turn: the round has failed, and no review is spent on it.
    return await this.write(step, 'built', {
      headSha: sha,
      visit: turn,
      checkpoint,
      state: red.length > 0 ? 'judging' : 'reviewing',
    });
  }

  /** When the builder's present run began: the later of its row and its newest start or revive. */
  private async clockOf(row: Pick<SeatRow, 'savedAt' | 'startedAt'>, ferret: string): Promise<number> {
    return Math.max(row.savedAt, row.startedAt ?? 0, (await this.deps.ferrets.lastStart(ferret)) ?? 0);
  }

  private stopKey(step: Pick<Step, 'run' | 'round'>, turn: number): string {
    return `${keyOf(step.run)}:${String(step.round.n)}:${String(turn)}`;
  }

  /**
   * A builder that ended without its own done (`completed`) built nothing: no commit, no review. The login limit is a pause: the SAME builder
   * is woken in the same folder when its login may start. Any other stop (the owner, the lead, the Warden, a dead program) leaves the round
   * unfinished with its true reason, and the loop never wakes that builder by itself.
   */
  private async notFinished(
    step: Step,
    { folder }: Standing,
    turn: number,
    rows: readonly SeatRow[],
    ended: { readonly ferret: string; readonly stop: SeatStop },
  ): Promise<Went> {
    const { stop } = ended;
    const unfinished = async (why: string): Promise<Went> =>
      await this.unfinished(step, `the builder did not finish: ${why}`, {
        wrote: true,
        byOwner: stop.byOwner === true,
      });
    if (stop.by === 'unread') {
      if (this.deps.nowMs() - stop.atMs < UNREAD_MS)
        return await this.waitsFor(step, 'builder', 'the reason it ended has to be read first');
      return await unfinished(stop.why);
    }
    if (stop.by === 'other') return await unfinished(stop.why);
    const row = rows.find(each => each.slot === BUILDER_SEAT && each.visit === turn);
    if (row === undefined) return 'waits';
    const key = this.stopKey(step, turn);
    let seen = this.limitStops.get(key);
    // Looked at once per stop: the folder is read whole, and a limit may wait for days.
    if (seen !== undefined && seen.failed && seen.endedAt !== stop.atMs) {
      // The end after a wake that failed (it was stopped again by the loop) is no new end: nothing ran, nothing changed.
      seen = { ...seen, endedAt: stop.atMs, failed: false };
      this.limitStops.set(key, seen);
    } else if (seen?.endedAt !== stop.atMs) {
      const tree = await folder.snapshot();
      if (!tree.ok) return await this.trouble(step, 'the work folder', tree.error);
      const since = await this.clockOf(row, ended.ferret);
      seen = {
        endedAt: stop.atMs,
        tree: tree.value,
        same: seen !== undefined && seen.tree === tree.value ? seen.same + 1 : 0,
        ranMs: (seen?.ranMs ?? 0) + Math.max(0, stop.atMs - since),
        failed: false,
      };
      this.limitStops.set(key, seen);
    }
    if (seen.same >= WAKES_WITHOUT_CHANGE)
      return await unfinished(
        `its login limit stopped it ${String(seen.same)} times in a row and it changed nothing in between`,
      );
    if (seen.ranMs >= step.settings.minutes.builder * 60_000)
      return await unfinished(
        `it ran for ${String(step.settings.minutes.builder)} minutes in all and was not finished`,
      );
    if (!(await this.holds(step))) return 'waits';
    const shut = await this.place(step, folder.path).shut(ended.ferret);
    if (shut !== undefined) return await this.waitsFor(step, 'builder', shut);
    const woken = await this.deps.ferrets.wake(ended.ferret, LOGIN_BACK_WORDS);
    if (!woken.ok) {
      // Ferrets leaves a ferret alive when its words cannot be typed: it would sit idle for its whole time, so it is stopped, and the wake is
      // tried again at the next look. That end is no new end of the builder.
      seen.failed = true;
      if ((await this.deps.ferrets.stopAll(ended.ferret, 'it could not be woken')) > 0)
        return await this.trouble(
          step,
          'the wake of the builder',
          `it still runs and cannot be stopped: ${woken.error}`,
        );
      return await this.waitsFor(step, 'builder', `its login has to start again first (${woken.error})`);
    }
    // The words went out: what ends next is a real end of this builder, counted as one.
    seen.failed = false;
    if (!(await this.deps.seats.resumed(row, ended.ferret, this.deps.nowMs())))
      await this.deps.ferrets.stopAll(ended.ferret, 'the loop ended while it was woken');
    return 'waits';
  }

  /** The round's try: its base is written down once, after the folder stands there. `undefined`: that was just done. */
  private async standing(step: Step): Promise<Result<Standing | undefined, string>> {
    const { run, round, book } = step;
    const held = book.tries.find(each => each.generation === run.generation && each.round === round.n);
    if (held !== undefined) {
      const folder = await this.deps.tries.open(tryRunOf(run), held.base);
      return folder.ok ? ok({ attempt: held, folder: folder.value }) : folder;
    }
    if (!(await this.holds(step))) return ok(undefined);
    // A reviewer of the round before may still test in this folder: nothing is put back, and nobody builds, under its feet.
    if (!(await this.stopLeft(run.task)))
      return err('a ferret of the round before still works in it and cannot be stopped');
    // Every try of a run starts from the same commit: the one the lead's folder was on when the run began.
    const first = book.tries.find(each => each.generation === run.generation)?.base;
    const base = first === undefined ? await this.deps.git.head(run.lead, run.config.folder) : ok(first);
    if (!base.ok) return base;
    if (first === undefined) {
      const files = await this.deps.leadFolder.uncommitted(run.lead, run.config.folder);
      if (files > 0)
        await this.tell(
          step,
          'uncommitted',
          `${String(files)} ${files === 1 ? 'file' : 'files'} in your folder ${files === 1 ? 'is' : 'are'} not committed, so ${files === 1 ? 'it is' : 'they are'} NOT in what this loop builds on (${base.value.slice(0, 10)}). If the build needs ${files === 1 ? 'it' : 'them'}: stop the loop, commit, start it again.`,
        );
    }
    const folder = await this.deps.tries.open(tryRunOf(run), base.value);
    if (!folder.ok) return folder;
    const clean = await folder.value.reset(round.n);
    if (!clean.ok) return clean;
    await this.deps.books.putTry(run.task, at(step), { base: base.value }, this.deps.nowMs());
    return ok(undefined);
  }

  /** The builder's turn: the first is a start; a later one wakes the same ferret, or gives a fresh one its place when it cannot be woken. */
  private async turn(step: Step, { folder, attempt }: Standing, turn: number, rows: readonly SeatRow[]) {
    const { run, round, settings } = step;
    const mine = rows.filter(row => row.slot === BUILDER_SEAT);
    const place = this.place(step, folder.path);
    const seat = {
      slot: BUILDER_SEAT,
      role: 'builder',
      runtime: run.config.runtimes.builder,
      sha: attempt.base,
    } as const;
    let row = mine.find(each => each.visit === turn);
    if (row === undefined) {
      const facts = {
        ...this.seatFacts(step, folder, attempt.base, settings.minutes.builder),
        review: await this.history.review(run.task, await this.needFacts(step, round.n - 1)),
      };
      const prompt =
        turn === 1
          ? await this.deps.words.builder(facts)
          : await this.deps.words.sentBack({
              ...facts,
              red: redOf(checkpointOf(round)),
              leftovers: await folder.leftovers(),
              last: turn > settings.sentBack,
            });
      row = await this.keeper.save(place, seat, turn, prompt);
      if (row === undefined) return { kind: 'moved' } as const;
    }
    if (row.ferret !== null)
      return await this.keeper.look(
        row,
        row.ferret,
        // A woken builder's clock began when it was woken; a fresh one's when it left the start line; one somebody else brought back (the owner
        // after the limit, the Warden) began when that happened, never at the first start.
        await this.clockOf(row, row.ferret),
        settings.minutes.builder - (this.limitStops.get(this.stopKey(step, turn))?.ranMs ?? 0) / 60_000,
      );
    const before = mine.findLast(each => each.visit < turn && each.ferret !== null)?.ferret;
    if (before !== undefined && before !== null) {
      // A fresh start already asked for this row (its answer may not have come home) is never beside a wake of the old builder: the same
      // request id finds the same ferret. What cannot be read is no "nothing": no wake and no start in this look, and it is asked again.
      const held = await this.deps.ferrets.reserved(row.requestId);
      if (held === 'unreadable') return { kind: 'moved' } as const;
      if (held === 'held') return await this.keeper.launch(place, row);
      const words = await this.deps.ledger.promptOf(row);
      if (words === undefined || !(await this.holds(step))) return { kind: 'moved' } as const;
      // A halt of all loops stops a wake as it stops a start.
      const shut = await place.shut(before);
      if (shut !== undefined) return { kind: 'waits', why: shut } as const;
      // One that still runs is stopped first: Ferrets would say the wake went out and type nothing.
      if (
        (await this.deps.ferrets.look(before)).standing === 'live' &&
        (await this.deps.ferrets.stopAll(before, 'it is woken for a further turn')) > 0
      )
        return { kind: 'fails', why: 'the builder still runs and cannot be stopped before it is woken' } as const;
      const woken = await this.deps.ferrets.wake(before, words);
      if (woken.ok) {
        // The run ended while it was woken: the builder runs on in a folder nobody looks after, so it is stopped here.
        if (!(await this.deps.seats.woken(row, before, this.deps.nowMs()))) {
          await this.deps.ferrets.stopAll(before, 'the loop ended while it was woken');
          return { kind: 'moved' } as const;
        }
        return { kind: 'runs', ferret: before } as const;
      }
      this.deps.warn('a builder could not be woken, a fresh one goes on', { task: run.task, why: woken.error });
      // Ferrets leaves a ferret alive when its words cannot be typed: a fresh builder starts only when nobody is left in the folder.
      if ((await this.deps.ferrets.stopAll(before, 'it could not be woken')) > 0)
        return {
          kind: 'fails',
          why: `the builder could not be woken and could not be stopped: ${woken.error}`,
        } as const;
    }
    return await this.keeper.launch(place, row);
  }

  /** The plan's commands on exactly this commit, in a clean copy of it. `undefined`: the round moved on while they ran. */
  private async check(step: Step, folder: TryFolder, sha: string, visit: number): Promise<Checkpoint | undefined> {
    return await runCheckpoint({
      checks: step.plan.checks,
      lead: step.run.lead,
      folder: folder.path,
      head: sha,
      commands: this.deps.commands,
      nowMs: this.deps.nowMs,
      visit,
      commandMs: ROUND_TIMES.commandMs,
      mayRun: async () => await this.holds(step),
      openIssues: [],
    });
  }

  // ── reviewing ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

  private async reviewing(step: Step): Promise<Went> {
    const { round, book } = step;
    const stood = await this.standing(step);
    if (!stood.ok) return await this.trouble(step, 'the work folder', stood.error);
    const sha = round.headSha;
    if (stood.value === undefined || sha === null)
      return await this.unfinished(step, 'the build is not there any more');
    if (weighed(step) === undefined) {
      const reviewed = await this.reviews(step, stood.value, sha);
      if (reviewed !== undefined) return reviewed;
    }
    return await this.quickFix(step, stood.value, sha, book);
  }

  /** Every review seat at once, then the weighing. `undefined`: there is nothing left to wait for and the book holds the weighing. */
  private async reviews(step: Step, { folder, attempt }: Standing, sha: string): Promise<Went | undefined> {
    const { run, round, settings } = step;
    // A task nobody weighed is read as a risky one; a tiny one is safe by the word of who called it tiny.
    const size = step.facts.size ?? 'medium';
    const risk = step.facts.risk ?? (size === 'tiny' ? 'low' : 'high');
    const plan = reviewPlanOf({ ...step.facts, size, risk });
    if (!plan.ok) return await this.end(run, 'stopped', plan.error);
    const named = run.config.runtimes.reviewers;
    const wanted = reviewSeats({
      size,
      risk,
      lenses: plan.value.lenses,
      settings,
    });
    const seats = wanted.filter(seat => seat.maker < named.length);
    if (seats.length < wanted.length)
      await this.tell(
        step,
        'makers',
        `Only ${String(named.length)} reviewer runtime(s) were named, so each area is read by that many. The result says so.`,
      );
    const needs = await this.needFacts(step, round.n - 1);
    const old = openNeeds(needs);
    const rows = await this.deps.seats.seats(run.task, round.n);
    // The reviewers' verbs close only what this view names, so it stands before the first of them starts.
    if (!rows.some(row => row.role === 'reviewer')) await this.deps.ledger.noteNeeds(run, needView(step.book, old));
    const place = this.place(step, folder.path);
    const facts = this.seatFacts(step, folder, attempt.base, settings.minutes.reviewer);
    const issues = [...new Set(needs.rounds.flatMap(each => each.findings.map(finding => finding.issue)))];
    const seatOf = (seat: ReviewSeat, runtime: string): Seat => ({
      slot: seat.slot,
      role: 'reviewer',
      runtime,
      minutes: settings.minutes.reviewer,
      attempts: SEAT_ATTEMPTS,
      sha,
      prompt: async () => await this.deps.words.reviewer({ ...facts, sha, seat, needs: old, openIssues: issues }),
      answered: async ferret =>
        (await this.deps.rounds.verdictOf(run.task, round.n, ferret, sha))?.visit === round.visit,
    });
    const states = await Promise.all(
      seats.flatMap(seat => {
        const runtime = named[seat.maker];
        return runtime === undefined ? [] : [this.keeper.fill(place, seatOf(seat, runtime), rows)];
      }),
    );
    const went = await this.settle(step, 'reviewer', states);
    if (went !== undefined) return went;

    // They have all spoken: whoever still runs is asked to stop, so nothing new arrives while it is weighed.
    for (const state of states)
      if (state.kind === 'answered') await this.deps.ferrets.stopAll(state.ferret, 'the review is in');
    const { findings, unsettled: left } = await this.history.toWeigh(run, round);
    if (findings.length === 0 && left.length === 0) {
      const nothing = { sha, places: [], earlier: [], keep: [] };
      await this.deps.books.record(
        run.task,
        { ...at(step), at: this.deps.nowMs() },
        { kind: 'weighing', by: null, answer: nothing },
      );
      return 'on';
    }
    return await this.ask(step, folder, {
      slot: DAMPENER_SEAT,
      role: 'dampener',
      sha,
      prompt: async other =>
        await this.deps.words.dampener({ ...other, sha, findings, unsettled: left, quickFix: settings.quickFix }),
      done: book => weighed({ ...step, book }) !== undefined,
    });
  }

  /** What tools alone put right: a new commit whose reviews still speak for it, written down only when every check is green on it. */
  private async quickFix(step: Step, { folder, attempt }: Standing, sha: string, book: Book): Promise<Went> {
    const { run, round, settings, plan } = step;
    const places = weighed({ ...step, book })?.places ?? [];
    const mechanical = places.some(place => place.place === 'need' && place.mechanical === true);
    let green: Checkpoint | undefined;
    if (attempt.tidiedFrom === undefined && mechanical && settings.quickFix.length > 0) {
      if (!(await this.holds(step))) return 'waits';
      const tidy = await folder.tidy(
        sha,
        settings.quickFix,
        `${plan.title}\n\nBuilt for ${run.task} in round ${String(round.n)}.`,
      );
      if (!tidy.ok) this.deps.warn('the named tools could not run', { task: run.task, error: tidy.error });
      else if (tidy.value.kind === 'commit') {
        const checkpoint = await this.check(step, folder, tidy.value.sha, round.visit);
        if (checkpoint === undefined) return 'waits';
        if (redOf(checkpoint).length === 0) {
          green = checkpoint;
          await this.deps.books.putTry(run.task, at(step), { sha: tidy.value.sha, tidiedFrom: sha }, this.deps.nowMs());
        }
      }
    }
    // Read again: a tidied commit is only what the book says it is, whoever wrote it before a cut.
    const stands = (await this.deps.books.read(run.task)).tries.find(isAt(step));
    if (stands?.tidiedFrom === undefined || stands.sha === null || stands.sha === sha)
      return await this.write(step, 'weighed', { state: 'judging' });
    const checkpoint = green ?? (await this.check(step, folder, stands.sha, round.visit));
    if (checkpoint === undefined) return 'waits';
    return await this.write(step, 'weighed', { state: 'judging', headSha: stands.sha, checkpoint });
  }

  // ── judging ───────────────────────────────────────────────────────────────────────────────────────────────────────────────

  private async judging(step: Step): Promise<Went> {
    const { run, round, settings, facts } = step;
    const sha = round.headSha;
    if (sha === null) return await this.unfinished(step, 'the build is not there any more');
    const { faults, ...verdict } = await this.verdict(step, sha);
    if (verdict.pass) {
      if (!(await this.holds(step))) return 'waits';
      await this.deps.books.putTry(run.task, at(step), { passed: true }, this.deps.nowMs());
      return 'on';
    }
    const played = await this.history.played(run);
    const failed = played.failed + 1;
    const limit = evaluateLimits({
      settings,
      failed,
      unfinished: played.unfinished,
      deadlineMs: facts.deadlineMs,
      nowMs: this.deps.nowMs(),
    });
    if (limit !== null)
      return await this.trip(run, round, limit.reasons, limitStop(limit.message, faults, verdict.others), step);
    if (thinksNow(settings, failed)) return await this.write(step, 'think', { state: 'designing' });
    return await this.nextRound(step, sha, verdict.reasons);
  }

  private async verdict(step: Step, sha: string): Promise<Judged> {
    const { plan, round } = step;
    const ran = (checkpointOf(round)?.commands ?? []).filter(command => command.sha === sha);
    const passed = new Set(ran.filter(command => command.status === 'pass').map(command => command.name));
    const faults = openNeeds(await this.needFacts(step, round.n)).length;
    const facts = {
      sha,
      checks: plan.checks.map(check => ({
        name: check.command,
        result: ran.find(command => command.name === checkName(check))?.status ?? ('missing' as const),
      })),
      goals: goalsShown(plan, passed),
      // A round is judged only after every seat has answered, or after red checks that no review was asked for.
      waiting: [],
    };
    const reasonsOf = (openNeeds: number): readonly string[] => {
      const verdict = judgeBuild({ ...facts, openNeeds });
      return verdict.pass ? [] : verdict.reasons;
    };
    const reasons = reasonsOf(faults);
    return { pass: reasons.length === 0, reasons, faults, others: reasonsOf(0) };
  }

  private async nextRound(step: Step, sha: string, reasons: readonly string[]): Promise<Went> {
    const landed = await this.deps.ledger.advance(epochOf(step), this.deps.nowMs(), [], {
      head: sha,
      reasons: [...reasons],
    });
    this.deps.changed(step.run.task);
    return landed ? 'on' : 'waits';
  }

  /** The round of a run that was judged good and only has to be handed over, read from the book: a restart knows it too. */
  private async passedOf(run: RoundRunRow, round: RoundRecord | undefined): Promise<Passed | undefined> {
    if (round?.generation !== run.generation || round.state !== 'judging') return undefined;
    const { headSha: sha, specDigest: spec } = round;
    if (sha === null || spec === null) return undefined;
    const { tries } = await this.deps.books.read(run.task);
    return tries.find(isAt({ run, round }))?.passed === true ? { round, sha, spec } : undefined;
  }

  /** The end of a passed loop. Its branch and its result item share ONE clock: when it is over the loop passes without them and says so. */
  private async pass(run: RoundRunRow, { round, sha, spec }: Passed): Promise<Went> {
    const { ledger, tries, results, warn, nowMs } = this.deps;
    const epoch = epochOf({ run, round, plan: { digest: spec } });
    if (!(await ledger.holds(epoch))) return 'waits';
    const landed = await tries.land(tryRunOf(run), sha).catch((error: unknown) => err(String(error)));
    const unshown = await results.passed(run, sha).then(
      () => undefined,
      (error: unknown) => String(error),
    );
    const failing = [
      ...(landed.ok ? [] : [`its branch: ${landed.error}`]),
      ...(unshown === undefined ? [] : [`the result item: ${unshown}`]),
    ];
    if (failing.length > 0) {
      const what = 'the end of the passed loop';
      if (!this.overdue(keyOf(run), what))
        return await this.troubleOf({ run, round }, what, failing.join('; '), 'the loop passes without it');
      // The words of the pass name where the commit is kept when its branch does not hold it (`start.ts`).
      warn('a passed loop ends without its branch or its result item', { task: run.task, error: failing.join('; ') });
    }
    const told = { round: round.n, visit: round.visit, terminal: true, recipient: run.lead } as const;
    const missing: OutboxEntry[] = [];
    if (unshown !== undefined) {
      const text = `The loop passed, but the result item could not be shown to the owner: tell them yourself. ${unshown}`;
      missing.push({ ...told, kind: 'no-result', message: { type: 'text', text, note: true, wake: true } });
    }
    await ledger.decide(run, epoch, { state: 'passed', reason: `passed on ${sha}`, at: nowMs() }, [
      { ...told, kind: 'pass', message: { type: 'pass', sha, spec, unverified: 0, pr: null } },
      ...missing,
      ...(await this.helpersLine(run, { round: round.n, visit: round.visit })),
    ]);
    await this.deps.family.look();
    await this.clear();
    this.deps.changed(run.task);
    return 'on';
  }

  // ── the two late checks ───────────────────────────────────────────────────────────────────────────────────────────────────

  /**
   * First whether the goal can still be reached and is worth it, then whether the way there is wrong: two ferrets, because they answer to
   * two different aims. One that never answers does not stop the loop: the limits still hold it.
   */
  private async designing(step: Step): Promise<Went> {
    const { run, round, book } = step;
    const sha = round.headSha;
    const stood = await this.standing(step);
    if (!stood.ok) return await this.trouble(step, 'the work folder', stood.error);
    if (sha === null || stood.value === undefined)
      return await this.unfinished(step, 'the build is not there any more');
    const { folder } = stood.value;
    const facts = await this.needFacts(step, round.n);
    const rounds = await this.history.story(run.task, facts);
    const checked = book.checkpoints.find(isAt(step))?.answer;
    if (checked === undefined) {
      const went = await this.ask(step, folder, {
        slot: CHECKPOINTER_SEAT,
        role: 'checkpointer',
        sha,
        prompt: async other => await this.deps.words.checkpointer({ ...other, rounds }),
        done: now => now.checkpoints.some(isAt(step)),
        optional: true,
      });
      if (went !== undefined) return went;
    } else {
      const stop = checkpointStop(checked);
      // No stored reason fits; the nearest is that nothing gets better. What people read is only what the checkpointer said.
      if (stop !== undefined) return await this.trip(run, round, ['same-needs-open'], stop, step);
    }
    if (!book.redesigns.some(isAt(step))) {
      const went = await this.ask(step, folder, {
        slot: REDESIGN_SEAT,
        role: 'redesign',
        sha,
        prompt: async other =>
          await this.deps.words.redesign({ ...other, sha, rounds, design: designOf(book, facts.rounds) }),
        done: now => now.redesigns.some(isAt(step)),
        optional: true,
      });
      if (went !== undefined) return went;
    }
    return await this.nextRound(step, sha, (await this.verdict(step, sha)).reasons);
  }

  // ── seats ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────

  /** One seat whose answer stands in the book. `undefined` only for an optional one nobody could fill: the loop goes on without it. */
  private async ask(
    step: Step,
    folder: TryFolder,
    seat: Pick<Seat, 'slot' | 'role' | 'sha'> & {
      readonly prompt: (facts: SeatFacts) => Promise<string>;
      readonly done: (book: Book) => boolean;
      readonly optional?: true;
    },
  ): Promise<Went | undefined> {
    const { run, round, settings } = step;
    const { runtimes } = run.config;
    const base = step.book.tries.find(isAt(step))?.base ?? seat.sha;
    const state = await this.keeper.fill(
      this.place(step, folder.path),
      {
        slot: seat.slot,
        role: seat.role,
        sha: seat.sha,
        runtime: runtimes.verifier ?? runtimes.reviewers[0] ?? runtimes.builder,
        minutes: settings.minutes.other,
        attempts: SEAT_ATTEMPTS,
        prompt: async () => await seat.prompt(this.seatFacts(step, folder, base, settings.minutes.other)),
        answered: async () => seat.done(await this.deps.books.read(run.task)),
      },
      await this.deps.seats.seats(run.task, round.n),
    );
    if (state.kind === 'lost' && seat.optional === true) {
      await this.tell(
        step,
        `lost:${seat.role}`,
        `Round ${String(round.n)}: the ${seat.role} never answered (${state.why}). The loop goes on without it.`,
      );
      return undefined;
    }
    return (await this.settle(step, seat.role, [state])) ?? 'on';
  }

  /** What a group of seats came to: somebody missing for good ends the round, somebody waiting is told once. `undefined`: all answered. */
  private async settle(step: Step, role: Seat['role'], states: readonly SeatState[]): Promise<Went | undefined> {
    this.deps.changed(step.run.task);
    const lost = states.find(state => state.kind === 'lost');
    if (lost !== undefined) return await this.unfinished(step, `the ${role} is missing: ${lost.why}`);
    if (states.some(state => state.kind === 'moved')) return 'waits';
    const failing = states.find(state => state.kind === 'fails');
    if (failing !== undefined) return await this.trouble(step, `the start of the ${role}`, failing.why);
    const waiting = states.flatMap(state => (state.kind === 'waits' ? [state.why] : []));
    if (waiting[0] !== undefined) return await this.waitsFor(step, role, waiting[0]);
    await this.runsAgain(step, role);
    return states.every(state => state.kind === 'answered') ? undefined : 'waits';
  }

  private place(step: Step, folder: string): SeatPlace {
    return {
      epoch: epochOf(step),
      lead: step.run.lead,
      folder,
      // `leaveOut`: the ferret that is about to be woken is not counted against itself.
      shut: async leaveOut => {
        const gate = await this.deps.limits.gate(step.run.project);
        return gate.open ? await this.full(step.run.project, leaveOut) : gate.reason;
      },
      holds: async () => await this.holds(step),
      note: () => this.noteStart(step.run.project),
    };
  }

  /** The starts that are under way and not yet recorded, by project: each costs one place until it answers (or fails). */
  private readonly underWay = new Map<symbol, string>();

  private noteStart(project: string): () => void {
    const key = Symbol('start');
    this.underWay.set(key, project);
    return () => {
      this.underWay.delete(key);
    };
  }

  /**
   * The owner's cap on living loop ferrets (`concurrentRuns`), counted before EVERY start and every wake: each role that still lives on the
   * machine and in the project. Full = the seat waits with these words and no round is used up.
   */
  private async full(project: string, leaveOut?: string): Promise<string | undefined> {
    const ceiling = this.deps.limits.ceiling(project);
    const live: string[] = [];
    for (const role of await this.deps.rounds.unendedRoles()) {
      // Only counted, never crossed off: the sweep of closed rounds finds a seat by its open row, and it is what stops the helpers the seat started.
      if (role.ferret !== leaveOut && (await this.deps.ferrets.look(role.ferret)).standing === 'live')
        live.push(role.project);
    }
    live.push(...this.underWay.values());
    if (live.length >= ceiling.machine) return 'the machine is at its limit of live loop ferrets';
    if (live.filter(each => each === project).length >= ceiling.project)
      return `project ${project} is at its limit of live loop ferrets`;
    return undefined;
  }

  private seatFacts(step: Step, folder: TryFolder, base: string, minutes: number): SeatFacts {
    const { run, round, plan } = step;
    return {
      task: run.task,
      generation: run.generation,
      round: round.n,
      of: Math.max(round.n, step.of),
      folder: folder.path,
      base,
      minutes,
      plan,
    };
  }

  /** What the rounds up to `upTo` left, of every run built on this plan. */
  private async needFacts({ run, plan }: Step, upTo: number): Promise<NeedFacts> {
    return await this.history.facts(run, plan.digest, upTo);
  }

  // ── telling the lead ──────────────────────────────────────────────────────────────────────────────────────────────────────

  /** Once per round and key, by the outbox: a line about a moment goes with the moment. */
  private async tell({ run, round }: Pick<Step, 'run' | 'round'>, kind: string, text: string): Promise<void> {
    await this.deps.ledger.enqueue(
      run,
      {
        round: round.n,
        visit: round.visit,
        kind,
        terminal: false,
        recipient: run.lead,
        message: { type: 'text', text, note: true, wake: true },
      },
      this.deps.nowMs(),
    );
  }

  /** What the open seat of a run waits for; nothing after a restart, until the next look. */
  whyWaits(run: Pick<RoundRunRow, 'task' | 'generation'>): string | undefined {
    return this.putOff.get(keyOf(run));
  }

  private async waitsFor(step: Step, role: string, why: string): Promise<Went> {
    const key = keyOf(step.run);
    const isNew = this.putOff.get(key) !== why;
    this.putOff.set(key, why);
    if (isNew) this.deps.changed(step.run.task);
    const noRoom = busyCauseOf(why);
    if (noRoom !== undefined) {
      this.stands.add(key);
      await this.deps.still.busy(step.run, noRoom);
    }
    await this.tell(
      step,
      `waits:${role}`,
      `Round ${String(step.round.n)}: the ${role} waits: ${why}. It goes on by itself, and the wait costs it no time.`,
    );
    return 'waits';
  }

  /** The clock of this one thing begins now, unless it runs already. */
  private troubleSince(key: string, what: string): void {
    this.troubled.add(key);
    this.putOff.delete(key);
    const clocks = this.troubles.get(key) ?? new Map<string, number>();
    if (!clocks.has(what)) clocks.set(what, this.deps.nowMs());
    this.troubles.set(key, clocks);
  }

  /** The same thing has gone wrong for as long as it may. */
  private overdue(key: string, what: string): boolean {
    const since = this.troubles.get(key)?.get(what);
    return since !== undefined && this.deps.nowMs() - since >= TROUBLE_MS;
  }

  /** Something is wrong that waiting may not cure: told once, tried again at every look, and after {@link TROUBLE_MS} the loop stops. */
  private async trouble(step: Step, what: string, why: string): Promise<Went> {
    return this.overdue(keyOf(step.run), what)
      ? await this.end(step.run, 'stopped', `${what}: ${why}`)
      : await this.troubleOf(step, what, why, 'the loop stops');
  }

  /** `then`: what the caller does when the time is over. */
  private async troubleOf(at: Pick<Step, 'run' | 'round'>, what: string, why: string, then: string): Promise<Went> {
    this.troubleSince(keyOf(at.run), what);
    this.stands.add(keyOf(at.run));
    await this.deps.still.failed(at.run);
    await this.tell(
      at,
      `trouble:${what}`,
      `Round ${String(at.round.n)}: trouble with ${what}. It is tried again for ${String(TROUBLE_MS / 60_000)} minutes, then ${then}: ${why}`,
    );
    return 'waits';
  }

  /** Said only after a wait was said: the lead hears that it goes on. */
  private async runsAgain(step: Step, role: string): Promise<void> {
    const { run, round } = step;
    if (this.putOff.delete(keyOf(run))) this.deps.changed(run.task);
    if (await this.deps.seats.told(run, round, `waits:${role}`))
      await this.tell(step, `runs:${role}`, `Round ${String(round.n)}: the ${role} runs now.`);
  }

  // ── ends ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────

  /** Whether another round follows an unfinished one: not when this was the last the run may have, and the stop that follows says so itself. */
  private async goesOn({ run, settings, facts }: Step): Promise<boolean> {
    const { failed, unfinished } = await this.history.played(run);
    const limit = evaluateLimits({
      settings,
      failed,
      unfinished: unfinished + 1,
      deadlineMs: facts.deadlineMs,
      nowMs: this.deps.nowMs(),
    });
    return limit === null;
  }

  /**
   * Somebody never came back: the round ends without a judgement. It counts against no round limit, and two of them stop the loop. The lead
   * hears that the loop goes on by itself, so nobody starts a second builder. When the OWNER stopped the builder the lead is woken for it,
   * with the way to end the whole loop: a person who presses Stop thinks that it has stopped. (The Warden asks the lead about its own stops.)
   * What the lead has to know stands first and the place of the work last: what is typed to a lead is cut at 300 letters (`forLead`).
   * `wrote`: a builder left work behind. The next round saves it as the try of this one; when none follows, the end of the run names its place.
   */
  private async unfinished(
    step: Step,
    why: string,
    { wrote = false, byOwner = false }: { readonly wrote?: boolean; readonly byOwner?: boolean } = {},
  ): Promise<Went> {
    const { run, round } = step;
    const goesOn = await this.goesOn(step);
    const text = [
      `Round ${String(round.n)} was not finished: ${why}.`,
      ...(goesOn ? [`Round ${String(round.n + 1)} begins by itself with a new builder.`] : []),
      ...(goesOn && byOwner
        ? [`If the owner meant the whole loop, end it: \`${SHOWN_COMMANDS.roundStop(run.task)}\`.`]
        : []),
      ...(wrote
        ? [
            `What the builder wrote is kept${goesOn ? ` as \`${tryRef(tryRunOf(run), round.n, 1)}\`` : ''}, unreviewed.`,
          ]
        : []),
    ].join(' ');
    return await this.write(step, 'unfinished', { state: 'closed', missed: true, endedAt: this.deps.nowMs() }, [
      {
        round: round.n,
        visit: round.visit,
        kind: 'missed',
        terminal: true,
        recipient: run.lead,
        message: { type: 'text', text, note: true, wake: goesOn && byOwner },
      },
    ]);
  }

  private async afterUnfinished(step: Step): Promise<Went> {
    const { run, round, settings, facts, plan } = step;
    const limit = evaluateLimits({
      settings,
      ...(await this.history.played(run)),
      deadlineMs: facts.deadlineMs,
      nowMs: this.deps.nowMs(),
    });
    if (limit !== null) return await this.trip(run, round, limit.reasons, limit.message);
    await this.deps.ledger.open(run, round.n + 1, this.deps.nowMs(), plan.digest);
    this.deps.changed(run.task);
    return 'on';
  }

  /** The loop stops and the owner is asked (a passed deadline fails the task instead, which is the Board's to say). */
  private async trip(
    run: RoundRunRow,
    round: Pick<RoundRecord, 'n' | 'visit'> | undefined,
    reasons: readonly BreakerReason[],
    text: string,
    step?: Step,
  ): Promise<Went> {
    if (step !== undefined && !(await this.holds(step))) return 'waits';
    const entry: OutboxEntry = {
      round: round?.n ?? 0,
      visit: round?.visit ?? 0,
      kind: 'trip',
      terminal: true,
      recipient: run.lead,
      message: {
        type: 'trip',
        stage: reasons.includes('deadline-passed') ? 'failed' : 'stalled',
        text,
        reasons: [...reasons],
        choices: [...OWNER_CHOICES],
      },
    };
    return await this.decided(run, step, { state: 'tripped', reason: text }, entry);
  }

  private async end(run: RoundRunRow, state: 'completed' | 'stopped', reason: string, wake = true): Promise<Went> {
    const round = await this.deps.rounds.latestRoundMeta(run.task);
    return await this.decided(
      run,
      undefined,
      { state, reason },
      {
        round: round?.n ?? 0,
        visit: round?.visit ?? 0,
        kind: `end:${state}`,
        terminal: true,
        recipient: run.lead,
        message: { type: 'text', text: `The loop ended (${state}): ${reason}.`, note: true, wake },
      },
    );
  }

  /** Decided first, so nothing new can start; then everybody it started is stopped. A cut in between is made good by the next look. */
  private async decided(
    run: RoundRunRow,
    step: Step | undefined,
    outcome: { readonly state: 'completed' | 'stopped' | 'tripped'; readonly reason: string },
    entry: OutboxEntry,
  ): Promise<Went> {
    const epoch = step === undefined ? undefined : epochOf(step);
    await this.deps.ledger.decide(run, epoch, { ...outcome, at: this.deps.nowMs() }, [
      entry,
      ...(await this.helpersLine(run, entry)),
    ]);
    await this.deps.family.look();
    await this.clear();
    this.troubles.delete(keyOf(run));
    this.putOff.delete(keyOf(run));
    this.deps.still.forget(run);
    this.deps.changed(run.task);
    return 'on';
  }

  private async helpersLine(
    run: RoundRunRow,
    at: Pick<OutboxEntry, 'round' | 'visit'>,
  ): Promise<readonly OutboxEntry[]> {
    return helpersLines(run, at, await this.deps.family.helpersOf(run));
  }

  /** The lead's or the owner's stop. The lead who asked is not woken about it. */
  async stop(run: RoundRunRow, reason: string): Promise<void> {
    await this.end(run, 'stopped', reason, false);
  }

  /** One sweep after another, never two at once; one that fails is made good by the next look. */
  private clear(): Promise<void> {
    const mine = (this.sweeping ?? Promise.resolve())
      .then(async () => await this.sweep())
      .catch((error: unknown) => this.deps.warn('a finished loop could not be cleared', { error: String(error) }))
      .then(() => {
        if (this.sweeping === mine) this.sweeping = undefined;
      });
    this.sweeping = mine;
    return mine;
  }

  /**
   * Every ferret a finished round of a running loop left, and the helpers it started, is asked to stop and then forgotten. The rows say who is left, so a
   * restart finds them. The lead is no seat and is never touched. Answers whether everybody did.
   */
  private async stopLeft(only?: string): Promise<boolean> {
    const { seats, ferrets, nowMs } = this.deps;
    let all = true;
    for (const seat of await seats.leftOver()) {
      if (only !== undefined && seat.task !== only) continue;
      // One that does not answer never holds up the others.
      const left = await ferrets.stopAll(seat.ferret, 'its round of the loop is over').catch(() => 1);
      if (left > 0) all = false;
      else await seats.ended(seat, nowMs());
    }
    return all;
  }

  /** Whoever is left of a finished round is stopped; when nobody of a finished run is left its folder goes too. */
  private async sweep(): Promise<void> {
    const { seats, runs, nowMs } = this.deps;
    await this.stopLeft();
    // The first look of a daemon goes back to the beginning: it may have been off for days since the end it did not finish clearing.
    const since = this.lookedBack ? nowMs() - FOLDER_LOOK_MS : 0;
    const finished = [...(await seats.finishedSince(since)), ...this.later.values()].map(
      run => [keyOf(run), run] as const,
    );
    for (const [key, { task, generation }] of new Map(finished)) {
      // A step of this very run may still be at work in its folder, also when a newer run has begun.
      if (this.driving.get(task)?.generation === generation || this.emptied.has(key)) continue;
      const run = await runs.get(task);
      if (run === undefined || (await this.isEmptied(run, generation))) {
        this.emptied.add(key);
        this.later.delete(key);
      } else this.later.set(key, { task, generation });
    }
    this.lookedBack = true;
  }

  /** Whether nothing of that run's folder is left to take away; `run` is the task's newest one. */
  private async isEmptied(run: RoundRunRow, generation: number): Promise<boolean> {
    // How an earlier run ended is not known any more, only whether its folder is there.
    if (generation !== run.generation)
      return (
        !(await this.deps.tries.stands(tryRunOf({ ...run, generation }))) ||
        (await this.givesBack({ ...run, generation }, true))
      );
    return run.state === 'active' || !RebuildEngine.owns(run) || (await this.givesBack(run, false));
  }

  /** The folder of a finished run is saved and removed, and the lead hears where a build that did not pass is kept. `false`: ask again. */
  private async givesBack(run: RoundRunRow, isEarlier: boolean): Promise<boolean> {
    const { tries, seats, ferrets, nowMs, warn } = this.deps;
    const key = keyOf(run);
    const stuck = this.stays.get(key);
    if (stuck !== undefined && nowMs() - stuck.since > FOLDER_LOOK_MS && nowMs() - stuck.tried < STAYS_LOOK_MS)
      return false;
    // One that could not be stopped, or that somebody woke again after the end, still works in it.
    for (const ferret of await seats.ferretsOf(run.task, run.generation))
      if ((await ferrets.living(ferret)) > 0) return false;
    const closed = await tries.close(tryRunOf(run));
    const isNews =
      isEarlier || (run.state !== 'passed' && (this.later.has(key) || nowMs() - (run.endedAt ?? 0) <= FOLDER_LOOK_MS));
    const whose = isEarlier ? 'From an earlier loop of this task: ' : '';
    if (!closed.ok) {
      if (stuck === undefined)
        warn('the folder of a finished loop still stands', { task: run.task, error: closed.error });
      this.stays.set(key, { since: stuck?.since ?? nowMs(), tried: nowMs() });
      if (isNews)
        await seats.tellAfter(
          run,
          'stays',
          `${whose}What was built last could not be saved, so the loop’s folder stays where it is: ${closed.error}`,
          nowMs(),
        );
    } else if (isNews && closed.value.kept !== undefined)
      await seats.tellAfter(run, 'kept', `${whose}What was built so far is kept: ${closed.value.kept}`, nowMs());
    return closed.ok;
  }
}

const at = ({ run, round }: Pick<Step, 'run' | 'round'>): { readonly generation: number; readonly round: number } => ({
  generation: run.generation,
  round: round.n,
});
const isAt =
  (step: Pick<Step, 'run' | 'round'>) =>
  (row: { readonly generation: number; readonly round: number }): boolean =>
    row.generation === step.run.generation && row.round === step.round.n;
const weighed = (step: Pick<Step, 'run' | 'round' | 'book'>) => step.book.weighings.find(isAt(step))?.weighing;
