/**
 * THE BOARD SERVICE: every read and write of the project boards (`board-design.md` §2), over injected ports only.
 *
 * A write is one task's read-decide-write inside that task's serial section ({@link BoardStore.write}). Dependency
 * writes are also serialized board-wide, because a cycle can be closed by two writes to two different tasks at once.
 *
 * What happens AFTER a write commits (the session's focus, `board.changed`) can no longer undo it,
 * so a failure there goes to {@link BoardDiagnostics} and the caller still gets the task it changed.
 */
import {
  type TaskActor,
  type BoardIdsResponse,
  type BoardMergeGateResponse,
  type BoardProjectId,
  type BoardQuery,
  type BoardResponse,
  type BoardSkipRequest,
  type BoardSkipResponse,
  type Task,
  type TaskActionRequest,
  type TaskCreateRequest,
  type TaskId,
  type TaskResponse,
  CardSchema,
  formatTaskRef,
  type TaskKind,
  type TaskRef,
  UNFILED_PROJECT_ID,
  unreadOf,
} from '../../../contract/index.ts';
import { helperRefusal, isHelper, NO_HELPERS, type HelperDirectory } from './helper-limits.ts';
import type { FerretLivenessGuard, FerretRoster } from './activity.ts';
import { type AdoptionHold, orphanedOwnerOf } from './orphaned-owner.ts';
import {
  type BoardCaller,
  type BoardStanding,
  claimableFrom,
  effectiveAssignee,
  leadsTask,
  mayDo,
  mayHandDown,
  standingOf,
} from './authority.ts';
import {
  admitQuickStart,
  applyAction,
  type TaskOutcome,
  newTask,
  requireLocalTask,
  requireStanding,
} from './task-actions.ts';
import { type DoneStays, doneStays, leadDone, type LeadDonePorts } from '../work/lead-done.ts';
import { RecordedDones } from '../work/recorded-done.ts';
import { backAtWork } from '../work/slot-wait.ts';
import { queueBehindClashes } from './clash-queue.ts';
import { settleBoard } from './clash-settler.ts';
import { requireHandable } from './hand-over-rules.ts';
import { queueMoved } from './queue-view.ts';
import { type FollowUps, heldThenFollowed, leftOrRun } from './section-followups.ts';
import { deriveView, gatherDerivation, neighbourhoodOf, type SweepScope } from './derive.ts';
import { gateAfterReconcile, readMergeGate, type GateReads, type StackReconciler } from './merge-gate.ts';
import { BoardError, BoardUnavailableError } from './errors.ts';
import { blockedBy, BoardIndex, restCategory, taskCategory } from './graph.ts';
import { ancestorsOf } from './lineage.ts';
import { dropperOf } from '../work/who-dropped.ts';
import { requireLicence } from './licence.ts';
import { decideAskedBy } from './origin.ts';
import { WORK_OFF_REFUSAL } from './work-off.ts';
import type {
  ActivityDeriver,
  TaskAskLinkSource,
  BoardChangeSink,
  BoardClock,
  BoardDiagnostics,
  BoardOptIn,
  BoardScope,
  BoardStore,
  WriteStamp,
  BoardThreads,
  BoardWrite,
  WriteOptions,
  ProjectBoards,
  OwnerWords,
  ProjectAdopter,
  FerretFocus,
  FerretNames,
  FerretParents,
} from './ports.ts';
import { heldInNewIn, type NewHold } from '../work/triage-first.ts';
import { githubUpdated, prUpdateRequestName } from '../work/github-moves.ts';
import type { PrBatch, PrUpdate, PrUpdateOutcome } from './pr-cache.ts';
import { countsOf, inScope, pageOf, passesFilters } from './query.ts';
import { returnTask, returnLead } from './return-to-lead.ts';
import { doneNote } from './signal-done.ts';
import { isHeldReady, shown } from './held-ready.ts';
import { isOnlyNoted } from './missed-done.ts';
import { defaultVisibility, visibilityVerdict } from './visibility.ts';
import { linkThread, requireThread } from '../work/threads.ts';
import type { ReviewMarks } from '../work/review-marks.ts';
import {
  closedScopeOf,
  daemonStamp,
  historyCursor,
  type NewTaskFacts,
  namedByAction,
  namedByCreate,
  openWorking,
  readsOpenBoard,
  writesDependencyGraph,
  workingIndex,
  writeStamp,
} from './working-index.ts';
import { type ArchivedBoards, isArchivedBoard, refuseArchived, skipArchived } from './archived.ts';
import { BoardReads, type Snapshot } from './board-reads.ts';
import { holderOnly, subFerretDoing, subFerretMay } from './sub-ferret-rules.ts';

/** How a daemon write treats an archived board: refused, written anyway (upkeep), or skipped quietly when its decision refuses it. */
type DaemonArchived = 'refuse' | 'maintain' | 'skip';

/** Runs work one at a time per key; work under different keys runs together (the kernel's keyed serial). */
interface BoardSerial {
  run<T>(key: string, work: () => Promise<T>): Promise<T>;
}

export interface BoardServiceDependencies {
  readonly store: BoardStore;
  readonly projects: ProjectBoards;
  readonly parents: FerretParents;
  /** The name a ferret's act is recorded by (`TaskActor`), looked up once per act. */
  readonly names: FerretNames;
  readonly focus: FerretFocus;
  readonly activity: ActivityDeriver;
  /**
   * Which sessions are alive, so a live lead may ADOPT a task whose owner ferret and assignee have both ended (docs/board.md
   * § An orphaned task is adopted). The adoption is judged INSIDE a hold on the sessions it rests on (the owner ferret, the
   * assignee and the adopter), against a roster read after the hold was taken, so none can end or resume before the task
   * lands. Absent, nothing can be shown to be orphaned and every adoption is refused.
   */
  readonly liveness?: FerretLivenessGuard;
  readonly asks: TaskAskLinkSource;
  /** Which rounds passed a task, so the views can say a built task nobody else looked at. Absent: they say nothing of it. */
  readonly reviews?: Pick<ReviewMarks, 'standing' | 'snapshot' | 'unseen'>;
  /** What a lead's done asks of the task beyond its own row (`lead-done.ts`). */
  readonly asksOwner?: LeadDonePorts['asksOwner'];
  readonly lacking?: LeadDonePorts['lacking'];
  /** Told of a Discovery that is done, after every write of it (`AnswerService.judgeAgain`). Never rejects. */
  readonly answered?: (task: Task) => Promise<unknown>;
  /** Told of a dropped task, after every write of it: what still asks for a yes to it is taken back (`DroppedAsks`). Never rejects. */
  readonly dropped?: (task: Task) => Promise<unknown>;
  /** Told of a dropped task a person brought back, once: what waited for a yes is asked again, and its ferret hears it. Never rejects. */
  readonly broughtBack?: (task: Task) => Promise<unknown>;
  /** Told that another ferret leads the task now: only an adoption gives it one. Its open question goes with it (`NotShown`). Never rejects. */
  readonly adopted?: () => Promise<unknown>;
  /** Which tasks have a round run now (`round-runs.ts`), so the views read them under Doing. Absent: none is known. */
  readonly rounds?: { has(id: TaskId): boolean; settling?(): boolean };
  /** Whether a ferret came to the task with another one that was joined into it (`merge/service.ts`): it notes and links there, and its done ends nothing. Absent: none did. */
  readonly cameAlong?: (id: TaskId, ferret: string) => Promise<boolean>;
  /** Whether the task stands joined into another (`merge/service.ts`): a ferret does not bring it back, only the Undo of its join does. Absent: none is. */
  readonly joined?: (id: TaskId) => Promise<boolean>;
  readonly changes: BoardChangeSink;
  readonly clock: BoardClock;
  readonly diagnostics: BoardDiagnostics;
  /** This daemon's id, once its identity is open; a write before then is refused as unavailable. */
  readonly machineId: () => string | undefined;
  /** The board-wide section dependency writes share. */
  readonly serial: BoardSerial;
  /** Moves a ferret on the Unfiled board onto the board of the repository it stands in, at its first task. */
  readonly adoption?: ProjectAdopter;
  /** Who started whom: a helper may only note and link PRs on its own task. Absent, every caller is a lead. */
  readonly helpers?: HelperDirectory;
  /** What the owner said to a session, for deciding whether a task's ask is theirs. Absent, no ask matches. */
  readonly ownerWords?: OwnerWords;
  /** Whether work is on for a ferret (its own switch; a helper follows its lead). Off: its own new task is refused. Absent, work is on. */
  readonly workOn?: (ferret: string) => Promise<boolean>;
  /**
   * Whether a ferret may make a task where its board is off (`opt-in.ts`). Absent, every
   * board reads as on, as it did before the switch.
   */
  readonly optIn?: BoardOptIn;
  /** The caller's open agenda threads a task may be made for (`--thread`). Absent, a task naming one is refused. */
  readonly threads?: BoardThreads;
  /**
   * `card.moving` (the decide hook Board offers): asked inside the write of EVERY lane change, whatever made it — an
   * stage move, the watcher or the sweep — so a no leaves the task where it is.
   * Absent, every move is allowed.
   */
  readonly moving?: (
    input: TaskMoveInput,
  ) => Promise<{ readonly allow: true } | { readonly allow: false; readonly reason: string }>;
  /** Told once a lane change landed (`board.card-moved`). Total in spirit: never fails the write. */
  readonly moved?: (input: Omit<TaskMoveInput, 'by'>) => void;
  /** Which boards are archived, so read-only (`archived.ts`). */
  readonly archived?: ArchivedBoards;
  /** Whether dispatch is on (`work.dispatch`): only then does the scheduler own the holder of a Work task at work. Absent: off. */
  readonly schedulerOwns?: () => boolean;
  /** Whether the GitHub watch is on: with it off a just-linked PR (`unknown`) never resolves, so it holds no done. Absent: on. */
  readonly githubWatching?: () => boolean;
  readonly stack?: StackReconciler;
}

/** One lane change, as `card.moving` is asked about it: the task, the lanes and who moves it. */
interface TaskMoveInput {
  readonly card: TaskId;
  readonly from: string;
  readonly to: string;
  readonly by: TaskActor;
}

/** Who held a task when a start judged it: what the assignment write must still find, or nothing is assigned. */
export interface TaskHolders {
  readonly owner: string;
  readonly assignee: string | null;
}

/** What `fy signal done` did to the ferret's focus task. */
export interface SignalDoneOutcome {
  /** The task as written. */
  readonly task: Task;
  /** The name of the helper that said it: its done is a report to its lead, and moved nothing. Absent: a lead's own word. */
  readonly reportOf?: string;
  /** Its lead's own done moved nothing and is not kept: why, and what moves the task. */
  readonly stays?: DoneStays;
}

/** The serial key every dependency write shares. */
export const DEPENDENCY_SECTION = 'board:dependencies';

/** How many of a card's newest events its view carries; the rest are the child page. */
const VIEW_EVENTS = 50;
/** The same while something on the task waits to be read by the owner. */
const UNREAD_EVENTS = 300;
/**
 * The board actor a caller is recorded as: the owner (with `via: 'admin-token'` for the host's token with no
 * ferret's credential, so no surface shows it as the owner), a ferret by the name Ferrets knows it by now, or
 * the daemon, with the ferret whose session caused the act when the act carried one.
 */
export const actorOf = async (caller: BoardCaller, names: FerretNames): Promise<TaskActor> => {
  if (caller.kind === 'owner') return caller.via === undefined ? { kind: 'owner' } : { kind: 'owner', via: caller.via };
  if (caller.kind === 'ferret')
    return { kind: 'ferret', name: await names.nameOf(caller.ferret), ferret: caller.ferret };
  return caller.ferret === undefined ? { kind: 'daemon' } : { kind: 'daemon', ferret: caller.ferret };
};

const ferretOf = (caller: BoardCaller): string | undefined => (caller.kind === 'owner' ? undefined : caller.ferret);

/** Refuses to store a task the protocol would refuse to read back: sizes, counts, coherence. */
export const requireValidTask = (task: Task): Task => {
  const parsed = CardSchema.safeParse(task);
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  const where = issue === undefined || issue.path.length === 0 ? '' : `${issue.path.join('.')}: `;
  throw new BoardError(
    'invalid',
    `that would leave ${formatTaskRef(task)} invalid (${where}${issue?.message ?? 'unknown problem'})`,
  );
};

export class BoardService {
  private readonly reads: BoardReads;
  private readonly recorded: RecordedDones;
  /** A write inside the dependency section left the clash queue to a settle that has not succeeded yet: the next queue-dependent admission settles FIRST ({@link settlePending}). */
  private pending = false;

  constructor(private readonly ports: BoardServiceDependencies) {
    this.reads = new BoardReads(ports);
    this.recorded = new RecordedDones(this, ports, message => ports.diagnostics.warn(message));
  }

  /** THE one write of a task: the store's read-decide-write; `card.moving` is asked of a lane change inside it (a no stores nothing), `board.card-moved` told once it landed. `options.archived`: a person's or a ferret's write refuses an archived board, the daemon's upkeep says `maintain`. */
  async write<T>(
    id: TaskId,
    decide: (current: Task | undefined, reserved: readonly TaskId[]) => Promise<BoardWrite<T>>,
    stamp?: WriteStamp,
    options?: WriteOptions,
    inSection = false,
  ): Promise<T> {
    let landed: Omit<TaskMoveInput, 'by'> | undefined;
    let changed = false;
    const result = await this.ports.store.write(
      id,
      async (current, reserved) => {
        if (current !== undefined && options?.archived !== 'maintain')
          await refuseArchived(this.ports.archived, current.projectId);
        const decided = await decide(current, reserved);
        const decision =
          decided.task === null || options?.keepsSight === true
            ? decided
            : { ...decided, task: shown(current, decided.task) };
        const next = decision.task;
        landed = undefined;
        changed = next !== null && queueMoved(current, next);
        if (next === null || current === undefined || next.laneId === current.laneId) return decision;
        const move = { card: id, from: current.laneId, to: next.laneId };
        const by = next.history.at(-1)?.actor ?? { kind: 'daemon' as const };
        const verdict = (await this.ports.moving?.({ ...move, by })) ?? { allow: true as const };
        if (!verdict.allow) throw new BoardError('forbidden', verdict.reason);
        landed = move;
        return decision;
      },
      stamp,
      options,
    );
    if (landed !== undefined) {
      try {
        this.ports.moved?.(landed);
      } catch (error) {
        this.ports.diagnostics.warn(`board: the move of ${id} could not be announced: ${String(error)}`);
      }
    }
    // THE one place the clash queue's invariant is triggered: from what this write changed, whichever path made it.
    if (changed && inSection) this.pending = true;
    if (changed && !inSection) await this.settleAfterWrite();
    return result;
  }

  /** Settles the whole board's clash queue, one at a time board-wide (a write that moved what the queue judges; an archive). */
  async settleAfterWrite(): Promise<void> {
    await heldThenFollowed(this.ports.serial, DEPENDENCY_SECTION, async follow => await this.settleBoard(follow));
  }

  /** Settles the queue inside the dependency section when a write there left it owed: a queue-dependent admission asks this first and is refused if it fails. */
  async settlePending(follow: FollowUps): Promise<void> {
    if (this.pending) await this.settleBoard(follow);
  }

  /**
   * One write of several tasks (a merge and its undo) inside the dependency section, the clash queue settled after it in the same section. What was
   * written stands whatever the settle does: one that fails is owed, and the next admission makes it first.
   */
  async together<T>(write: () => Promise<T>): Promise<T> {
    return await heldThenFollowed(this.ports.serial, DEPENDENCY_SECTION, async follow => {
      await this.settlePending(follow);
      const result = await write();
      this.pending = true;
      await this.settleBoard(follow).catch((error: unknown) =>
        this.warn('the queue was not settled after a join', error),
      );
      return result;
    });
  }

  /** The clash settler (`clash-settler.ts`) on this service's ports; call it inside the dependency section. */
  private async settleBoard(follow: FollowUps): Promise<void> {
    await settleBoard({
      store: this.ports.store,
      machineId: this.requireMachine(),
      now: () => this.ports.clock.now(),
      // archived: 'maintain' — the settler keeps the machine's clash queue whole on every board, so no write answers about another project's task.
      write: async (id, settle) =>
        await this.write<Task | null>(
          id,
          async current => {
            if (current !== undefined && (await isArchivedBoard(this.ports.archived, current.projectId)))
              return { task: null, result: null };
            const next = await settle(current);
            return next === null ? { task: null, result: null } : { task: requireValidTask(next), result: next };
          },
          undefined,
          { archived: 'maintain' },
          true,
        ),
      written: async task =>
        void follow.push(async () => await this.afterWrite({ kind: 'daemon' }, task, [task.projectId])),
    });
    this.pending = false;
  }

  // -------------------------------------------------------------------------------------------------
  // Reads
  // -------------------------------------------------------------------------------------------------

  /** One page of a board, or of every board. Closed and dropped tasks only when the query asks. */
  async board(query: BoardQuery): Promise<BoardResponse> {
    const open = query.state === 'open' && query.query === undefined;
    const snapshot = open ? await openWorking(this.ports.store) : await this.ports.store.read();
    const index = await this.reads.indexOf(snapshot.cards, open);
    const derivation = await gatherDerivation(snapshot.cards, index, this.ports);
    const scoped = snapshot.cards
      .map(task => ({ view: deriveView(task, derivation), category: taskCategory(task) }))
      .filter(entry => inScope(query, entry));
    const page = pageOf(
      query,
      scoped.filter(entry => passesFilters(query, entry)).map(entry => entry.view),
    );
    const counts = countsOf(query, scoped);
    return {
      projectId: query.project ?? null,
      cards: [...page.cards],
      counts: open
        ? {
            ...counts,
            closedHidden: await this.ports.store.closedCount(closedScopeOf(query)),
          }
        : counts,
      nextCursor: page.nextCursor,
      quarantined: [...snapshot.quarantined],
    };
  }
  /** The reads the daemon's own automation makes (stored cards with their boards' lanes, the sweep's views): see {@link BoardReads}. */
  async snapshot(scope: BoardScope = 'all'): Promise<Snapshot> {
    return await this.reads.snapshot(scope);
  }

  async snapshotOf(ids: readonly TaskId[]): Promise<Snapshot> {
    return await this.reads.snapshotOf(ids);
  }

  /** Whether the task is still in Triage (before work), why and what to do: {@link heldInNewIn}, read from the store. */
  async heldInNew(id: TaskId): Promise<NewHold | undefined> {
    const [task] = await this.ports.store.many([id]);
    return task === undefined ? undefined : await heldInNewIn(this.ports.store, task);
  }

  async snapshotAround(id: TaskId): Promise<Snapshot> {
    return await this.reads.snapshotAround(id);
  }

  /** Whether the scheduler owns the holder of a Work task at work: the effective `work.dispatch` switch, read afresh. */
  schedulerOwns(): boolean {
    return this.ports.schedulerOwns?.() === true;
  }

  async sweepBoard(signal?: AbortSignal, scope: SweepScope = 'open') {
    return await this.reads.sweepBoard(signal, scope);
  }

  async orphanedCards() {
    return await this.reads.orphanedCards();
  }

  /**
   * Hands a task whose ferret (`from`) ended to `lead`, the nearest live lead above that ferret (the board sweep found
   * it): assigned as the daemon, with `returned to <lead>: <ferret> finished` in its history. The decision is made
   * again INSIDE the task's write, against the task and the sessions as they are now: `settle` holds the standing of the
   * sessions the return rests on (the ferret, the ended ones above it, the lead) and hands the write a roster of exactly
   * those, read after the hold was taken, so none can end or resume before the task lands. A task that moved, was
   * reassigned, dropped or closed, whose ferret is back, or whose nearest live lead is no longer `lead`, is left
   * alone; the next sweep plans it afresh. The journal and notices run after the hold. `true` when it moved.
   */
  async returnToLead(
    id: TaskId,
    plan: { readonly lead: string; readonly from: string },
    settle: <T>(work: (fresh: FerretRoster) => Promise<T>) => Promise<T>,
    cause?: string,
  ): Promise<boolean> {
    const caller: BoardCaller = { kind: 'daemon' };
    // archived: 'maintain' at the write; the decision itself still refuses an archived board below (Projects: the card stays with its ferret until unarchive).
    const returned = await settle(
      async fresh =>
        await this.daemonWrite(
          id,
          cause === undefined ? undefined : `return-to-lead:${id}:${plan.from}>${plan.lead}:${cause}`,
          null,
          null,
          async current => {
            if (current === undefined || current.dropped !== null || effectiveAssignee(current) !== plan.from) {
              return { task: null, result: null };
            }
            await refuseArchived(this.ports.archived, current.projectId);
            const context = await this.context(current, caller);
            const lead = returnLead(current, restCategory(current), fresh, this.schedulerOwns());
            if (lead !== plan.lead) return { task: null, result: null };
            const task = requireValidTask(returnTask(current, plan.lead, plan.from, context));
            return { task, result: task };
          },
          'maintain',
        ),
    );
    if (returned === null) return false;
    await this.afterWrite(caller, returned, [returned.projectId]);
    return true;
  }

  /** Every readable task id on this machine, closed and dropped included (archived ones are not read): one store scan, nothing derived. */
  async ids(): Promise<BoardIdsResponse> {
    const { cards: tasks } = await this.ports.store.read();
    return { ids: tasks.map(task => task.id) };
  }

  /** Whether a PR may merge as far as the queue goes (`mergeGateOf`, docs/design/clash-queue.md): one read of the open board (a shipped or dropped task holds nothing), unreadable tasks named. */
  async mergeGate(pr: string): Promise<BoardMergeGateResponse> {
    const reads: GateReads = { ...this.ports, machineId: this.requireMachine() };
    return await gateAfterReconcile(async () => await readMergeGate(pr, reads), this.ports.stack);
  }

  /** One task, in full. */
  async card(id: TaskId): Promise<TaskResponse> {
    return await this.view(id);
  }

  // -------------------------------------------------------------------------------------------------
  // Writes
  // -------------------------------------------------------------------------------------------------

  /**
   * A new task (§3.1): a counter id, the caller as owner (or the assignee the owner named), the board of
   * the caller's project unless one is named, born at stage `triage`. `first` is a caller's own look before anything is made: a repeat
   * was answered before it, a caller who may make no task was refused before it, and it refuses by throwing.
   */
  async create(
    request: TaskCreateRequest,
    caller: BoardCaller,
    requestId?: string,
    first?: () => Promise<void>,
  ): Promise<TaskResponse> {
    await this.refuseSubFerret(caller, 'create tasks');
    // A retried create (the same request id and body) answers the first one's task before anything is judged again.
    const stamp = requestId === undefined ? undefined : writeStamp(caller, requestId, { create: request });
    const made = stamp === undefined ? undefined : await this.ports.store.answered(stamp);
    if (made !== undefined) return await this.view(made);
    // After the look for the first answer: a repeat of a task that was made already is answered, never refused.
    if (caller.kind === 'ferret' && !((await this.ports.workOn?.(caller.ferret)) ?? true))
      throw new BoardError('forbidden', WORK_OFF_REFUSAL);
    await first?.();
    // One Yes makes one task: two creates on the same approval are decided one after the other.
    if (caller.kind === 'ferret' && request.approval !== undefined) {
      const key = `board:approval:${caller.ferret}:${request.approval}`;
      return await this.ports.serial.run(key, async () => await this.createLicensed(request, caller, stamp));
    }
    return await this.createLicensed(request, caller, stamp);
  }

  private async createLicensed(
    request: TaskCreateRequest,
    caller: BoardCaller,
    stamp: WriteStamp | undefined,
  ): Promise<TaskResponse> {
    const machineId = this.requireMachine();
    const owner = ferretOf(caller) ?? request.assignee;
    if (owner === undefined || owner === null) {
      throw new BoardError('invalid', 'a task needs a ferret to own it: name its assignee, who owns it too');
    }
    const projectId = request.projectId ?? (await this.projectOf(caller));
    await refuseArchived(this.ports.archived, projectId);
    const index = await workingIndex(this.ports.store, this.requireMachine(), undefined, namedByCreate(request));
    const parent = request.parent === null ? undefined : requireLocalTask(index, request.parent, 'parent');
    if (parent !== undefined) requireStanding('adopt', await this.standing(caller, parent), parent);
    const approval = await requireLicence(this.ports.optIn, task => this.live(task), caller, projectId, {
      parent,
      named: request.approval,
      cards: async () => (await this.ports.store.read()).cards,
    });
    const thread = await requireThread(this.ports.threads, caller, request.thread);
    // The counter and the insert are ONE mutation under the stamp (no second task, no second id on a retry).
    const build = async () =>
      await this.ports.store.create(
        request.kind,
        async newId => {
          const ready = await this.prepare(newId, request, {
            machineId,
            caller,
            owner,
            projectId,
            index,
            approval,
            ...(thread?.topic === undefined ? {} : { topic: thread.topic }),
          });
          return { task: ready, result: ready };
        },
        stamp,
      );
    // A task born with claims settles the board in the section that made it; one born without waits settles after (the same trigger).
    const created =
      request.files.length > 0
        ? await heldThenFollowed(this.ports.serial, DEPENDENCY_SECTION, async follow => {
            const made = await build();
            if (!made.replayed && made.result !== undefined) await this.settleBoard(follow);
            return made;
          })
        : await build();
    const id = created.id;
    if (created.replayed || created.result === undefined) return await this.view(id);
    const task = created.result;
    if (request.files.length === 0 && queueMoved(undefined, task)) await this.settleAfterWrite();
    // After the insert: a failed create never leaves a thread linked to a task that does not exist.
    const unlinked = await linkThread(this.ports.threads, thread, { id, machineId }).then(
      () => undefined,
      (error: unknown) => error,
    );
    await this.afterWrite(caller, task, [task.projectId], true);
    if (unlinked !== undefined) throw unlinked;
    return await this.view(id);
  }

  /** The next id of a kind from the machine-wide counter, for a task a caller must name before it exists. */
  async reserve(kind: TaskKind): Promise<TaskId> {
    this.requireMachine();
    return await this.ports.store.allocateId(kind);
  }

  /**
   * A task the daemon makes for a session it is starting (§3.1), under the id {@link reserve} gave the start to name in
   * the brief. The daemon decided who owns it, so no caller's standing is asked; the parent must still be a task on this
   * machine. `by` is the session it is recorded as made from (the lead of a `fy new`, else the session itself), and
   * `focus` is the session that will work on it.
   */
  async spawn(
    id: TaskId,
    request: TaskCreateRequest,
    spawn: { readonly owner: string; readonly by: string; readonly focus: string; readonly projectId: BoardProjectId },
  ): Promise<Task> {
    const machineId = this.requireMachine();
    await refuseArchived(this.ports.archived, spawn.projectId);
    const index = await workingIndex(this.ports.store, this.requireMachine(), undefined, namedByCreate(request));
    if (request.parent !== null) requireLocalTask(index, request.parent, 'parent');
    const caller: BoardCaller = { kind: 'daemon', ferret: spawn.by };
    const task = await this.insert(id, request, {
      machineId,
      caller,
      owner: spawn.owner,
      projectId: spawn.projectId,
      index,
    });
    await this.afterWrite(caller, task, [task.projectId]);
    if (
      !(await this.ports.focus.setFocus(spawn.focus, { id: task.id }, task.title, { anchor: true }).catch(() => false))
    ) {
      this.ports.diagnostics.warn(`could not focus ${spawn.focus} on ${formatTaskRef(task)}`);
    }
    return task;
  }

  /**
   * May the lead (none: the owner) hand an EXISTING task to a new session (`new/start --task`)? Throws the refusal, writes nothing.
   */
  async requireHandOver(id: TaskId, lead?: string): Promise<Task> {
    this.requireMachine();
    const task = await this.ports.store.get(id);
    if (task === undefined)
      throw new BoardError('not-found', `there is no task ${formatTaskRef({ id })} on this machine`);
    await refuseArchived(this.ports.archived, task.projectId);
    if (task.dropped !== null) {
      throw new BoardError(
        'invalid',
        `${formatTaskRef(task)} is dropped: a finished task is not handed on (a new task is a new task)`,
      );
    }
    // The assignee may hand it down; the child does not exist yet, and `handOver` proves it is the lead's own.
    const caller: BoardCaller = lead === undefined ? { kind: 'owner' } : { kind: 'ferret', ferret: lead };
    const standing = await this.standing(caller, task);
    if (standing !== 'assignee') requireStanding('assign', standing, task);
    admitQuickStart(task, await this.context(task, caller));
    return task;
  }

  /**
   * `fy new --task`, once the helper's session exists: the lead's existing task is assigned to it — its owner
   * and parent stay — and becomes the session's focus and delegation anchor. Never makes a second task. The
   * assignment is recorded as the lead's; the lead's own focus is not touched.
   */
  async handOver(id: TaskId, lead: string, session: string, held: TaskHolders): Promise<Task> {
    const outcome = await this.assignTo(id, { kind: 'ferret', ferret: lead }, session, 'hand it to a helper', held);
    await this.afterWrite({ kind: 'daemon', ferret: lead }, outcome, [outcome.projectId]);
    return await this.focusOn(outcome, session);
  }

  /**
   * The owner's "start a ferret on it" (`startOnTask`), once the new session exists: the task is assigned to it
   * as the owner's act and becomes the session's focus and anchor. Refused, with nothing changed, when the task
   * was dropped in the meantime — the same write that assigns it reads that, so a drop and this cannot both win.
   */
  async assignForOwner(id: TaskId, session: string, held: TaskHolders): Promise<Task> {
    const outcome = await this.assignTo(id, { kind: 'owner' }, session, 'start a ferret on it', held);
    await this.afterWrite({ kind: 'owner' }, outcome, [outcome.projectId]);
    return await this.focusOn(outcome, session);
  }

  private async assignTo(
    id: TaskId,
    caller: BoardCaller,
    session: string,
    doing: string,
    held: TaskHolders,
  ): Promise<Task> {
    // archived: refuse (default) — a person or a ferret starting work on a task of an archived board is turned away.
    // The handover is also the work starting: admitted (the quick-start dependency rule) and assigned in ONE write of the dependency section.
    return await heldThenFollowed(this.ports.serial, DEPENDENCY_SECTION, async follow => {
      await this.settlePending(follow);
      const assigned = await this.write(
        id,
        async current => {
          const boardTask = this.requireCard(current, id);
          await refuseArchived(this.ports.archived, boardTask.projectId);
          requireHandable(boardTask, held, doing);
          const context = await this.context(boardTask, caller, session);
          admitQuickStart(boardTask, context);
          const task = requireValidTask(
            applyAction(boardTask, { action: 'assign', assignee: session }, context).task as Task,
          );
          return { task, result: task };
        },
        undefined,
        undefined,
        true,
      );
      await this.settlePending(follow);
      return assigned;
    });
  }

  private async focusOn(task: Task, session: string): Promise<Task> {
    if (!(await this.ports.focus.setFocus(session, { id: task.id }, task.title, { anchor: true }).catch(() => false))) {
      this.ports.diagnostics.warn(`could not focus ${session} on ${formatTaskRef(task)}`);
    }
    return task;
  }

  /**
   * `fy signal done` on the ferret's focus task (§3.1 item 5): the message as the ferret's note. The done of the ferret that LEADS the task ends it
   * (`lead-done.ts`); a helper's moves nothing, its lead reads it (`reportOf`). `null` when the session has no focus task here.
   */
  async signalDone(
    ferret: string,
    message: string | undefined,
    /** A done the board missed (`missed-done.ts`): written only while this says so of the task as it is stored now. */
    still?: (task: Task) => boolean,
  ): Promise<SignalDoneOutcome | null> {
    const machineId = this.requireMachine();
    const focus = await this.ports.focus.focusOf(ferret);
    if (focus === null || (focus.machineId !== undefined && focus.machineId !== machineId)) return null;
    const caller: BoardCaller = { kind: 'ferret', ferret };
    let before: Task | undefined;
    // A lead's done is admitted like a stage move to done: it reads the STORED clash waits, so it takes the dependency section
    // every queue-dependent admission takes, and settles first when a write there left the queue owed.
    const outcome = await heldThenFollowed(this.ports.serial, DEPENDENCY_SECTION, async follow => {
      await this.settlePending(follow);
      const written = await this.ports.store.write<SignalDoneOutcome | null>(focus.id, async current => {
        before = current;
        // A question was answered: a task held ready for work that never came is no task, so nothing is said of it.
        if (current === undefined || isHeldReady(current)) return { task: null, result: null };
        if (still !== undefined && !still(current)) return { task: null, result: null };
        await refuseArchived(this.ports.archived, current.projectId);
        const own = await this.context(current, caller);
        // One that came with a task that was joined into this one says here what it did: a lead there is none here.
        const along = own.standing === 'reader' && (await this.ports.cameAlong?.(current.id, ferret)) === true;
        const context = along ? { ...own, standing: 'assignee' as const } : own;
        const leads = !along && (await leadsTask(own.standing, async () => own.helper));
        // The done of an older Board stands there already, as a note that moved nothing: it is not written twice.
        const isNoted = still !== undefined && isOnlyNoted(current, ferret);
        if (!leads && isNoted) return { task: null, result: null };
        // Its lead says done while the planner lets it wait for a slot: it is judged as the task at work that it is.
        const task = leads ? backAtWork(current) : current;
        const noted = isNoted
          ? task
          : (applyAction(task, { action: 'note', text: doneNote(message) }, context).task as Task);
        if (!leads)
          return {
            task: requireValidTask(noted),
            result: { task: noted, reportOf: await this.ports.names.nameOf(ferret) },
          };
        const waiting = blockedBy(noted, context.index).map(ref => ({ ref }));
        const finished = await leadDone(noted, context, waiting, this.ports, message);
        const stays = finished === noted ? doneStays(noted) : undefined;
        if (stays === undefined) return { task: requireValidTask(finished), result: { task: finished } };
        const text = `its done moved nothing: ${stays.why} (next: ${stays.next})`;
        const told = applyAction(noted, { action: 'note', text }, context).task as Task;
        return { task: requireValidTask(told), result: { task: told, stays } };
      });
      // A done may close the task: its claims stop holding merges (the same trigger as every write: what it changed).
      if (written !== null && queueMoved(before, written.task)) await this.settleBoard(follow);
      return written;
    });
    if (outcome === null) return null;
    await this.afterWrite(caller, outcome.task, [outcome.task.projectId]);
    return outcome;
  }

  /** One action on one task. */
  async act(id: TaskId, request: TaskActionRequest, caller: BoardCaller, requestId?: string): Promise<TaskResponse> {
    // An assign is judged inside the write: a helper that is the task's assignee may hand it down (`decide`).
    // A drop and an assign are judged inside the write (`decide`): a helper that leads a subtree may plan it.
    // A holder-only action is judged in the write against the task's current holder (`decide`).
    // A bring back is a person's: no lead can do it for a helper either, so the refusal names the owner (`decide`).
    const judged = request.action === 'assign' || request.action === 'drop' || request.action === 'bring-back';
    if (!subFerretMay(request) && !holderOnly(request) && !judged) {
      await this.refuseSubFerret(caller, subFerretDoing(request));
    }
    if (request.action === 'focus' && caller.kind !== 'ferret') {
      throw new BoardError('invalid', 'focus is for a ferret: it names the task its session works on');
    }
    // A retried request (same id and body) is answered from the first write: nothing is decided or done twice.
    let replayed = false;
    const stamp =
      requestId === undefined ? undefined : writeStamp(caller, requestId, { id, request }, () => (replayed = true));
    // archived: refuse (default) — a person's or a ferret's act on an archived board is turned away, inside this write.
    const write = async (hold?: AdoptionHold, inSection = false) =>
      await this.write(
        id,
        async current => {
          const task = this.requireCard(current, id);
          const outcome = await this.decide(task, request, caller, hold);
          const next = outcome.task === null ? null : requireValidTask(outcome.task);
          return { task: next, result: { card: task, outcome } };
        },
        stamp,
        undefined,
        inSection,
      );
    // A claim may start a task nobody triaged (the quick path), which the stage rules admit against the STORED waits: it takes the section too.
    const claiming = request.action === 'claim';
    const written =
      writesDependencyGraph(request) || claiming
        ? await heldThenFollowed(this.ports.serial, DEPENDENCY_SECTION, async follow => {
            if (claiming) await this.settlePending(follow);
            const done = await write(undefined, true);
            // The queue's invariant holds for every task the write reaches, inside the same section.
            if (!replayed && done.outcome.task !== null && queueMoved(done.card, done.outcome.task)) {
              await this.settleBoard(follow);
            }
            return done;
          })
        : request.action === 'adopt'
          ? await this.holdingAdopters(id, caller, write)
          : await write();
    if (replayed) return await this.view(id);
    const { card: task, outcome } = written;
    if (request.action === 'focus') {
      if (
        !(await this.ports.focus.setFocus((caller as { ferret: string }).ferret, { id: task.id }, task.title, {
          anchor: true,
        }))
      ) {
        throw new BoardError('not-found', 'there is no session to focus');
      }
    }
    if (outcome.task !== null) {
      await this.afterWrite(caller, outcome.task, [...new Set([task.projectId, outcome.task.projectId])]);
      if (request.action === 'bring-back') await this.ports.broughtBack?.(outcome.task);
      if (request.action === 'adopt') await this.ports.adopted?.();
    }
    return await this.view(id);
  }

  /**
   * `fy task skip "<why>"` (§3.4): the calling ferret records why its work needs no task — chit-chat, or the
   * owner said not to track it — so the turn-end check stays quiet until it takes one. It is a decision about
   * the ferret's own session, so only a ferret makes it, and only for itself.
   */
  async skip(request: BoardSkipRequest, caller: BoardCaller): Promise<BoardSkipResponse> {
    if (caller.kind !== 'ferret') {
      throw new BoardError('invalid', 'skip is for a ferret: it records why its own session has no task');
    }
    await refuseArchived(this.ports.archived, await this.ports.projects.projectOf(caller.ferret));
    const skip = { reason: request.reason, at: this.ports.clock.now() };
    if (!(await this.ports.focus.skip(caller.ferret, skip))) {
      throw new BoardError('not-found', 'there is no session to record the skip on');
    }
    return { ferret: caller.ferret, skip };
  }

  /**
   * What the GitHub watcher learned of a task's PRs (`pr-cache.ts`): the cache, the automatic links, the
   * notes and the moves they trigger, as ONE daemon write. The nudges are handed back for the watcher to
   * send, because who hears them is not the board's to decide.
   */
  async recordPullRequests(id: TaskId, update: PrUpdate, seen?: number): Promise<PrUpdateOutcome> {
    return await this.recordWithin(id, update, seen, false);
  }

  /**
   * The watcher's batch: its PR-cache writes, the ONE clash settle and the build checks run as ONE dependency section, the one every
   * other queue-dependent write takes, so nothing is admitted on waits not yet stored. The GitHub reads happen before it starts.
   */
  async githubBatch<T>(work: (batch: PrBatch) => Promise<T>): Promise<T> {
    return await heldThenFollowed(
      this.ports.serial,
      DEPENDENCY_SECTION,
      async follow =>
        await work({
          recordPullRequests: async (id, update, seen, cacheOnly) =>
            await this.recordWithin(id, update, seen, cacheOnly, follow),
          settle: async () => await this.settleBoard(follow),
        }),
    );
  }

  /** One task's update. `follow`: the caller holds the dependency section, settles the queue itself and runs what is left there. `cacheOnly`: no stage move, no build check. */
  private async recordWithin(
    id: TaskId,
    update: PrUpdate,
    seen: number | undefined,
    cacheOnly: boolean,
    follow?: FollowUps,
  ): Promise<PrUpdateOutcome> {
    const caller: BoardCaller = { kind: 'daemon' };
    // Named by the edge: the update built from the task as read (`seen` = its revision), applied twice, is one write.
    // archived: skip — a task's stage change waits for the unarchive (the typed skip; a later poll tries again).
    const outcome = await this.daemonWrite(
      id,
      seen === undefined ? undefined : prUpdateRequestName(id, seen, update),
      update,
      { task: null },
      async current => {
        const boardTask = this.requireCard(current, id);
        await refuseArchived(this.ports.archived, boardTask.projectId);
        const context = await this.context(boardTask, caller, undefined, [], false);
        const applied = await githubUpdated(boardTask, update, context, this.ports, cacheOnly);
        const task = applied.task === null ? null : requireValidTask(applied.task);
        const queue = task !== null && queueMoved(boardTask, task);
        return { task, result: { ...applied, task, ...(queue ? { queueMoved: true as const } : {}) } };
      },
      'skip',
      follow !== undefined,
    );
    const task = outcome.task;
    if (task !== null) await leftOrRun(follow, async () => await this.afterWrite(caller, task, [task.projectId]));
    return outcome;
  }

  // -------------------------------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------------------------------

  /**
   * A new task never fails for want of the owner's words; the backfill lets it, so the task waits for the next boot.
   * A caller that needs the answer settled (a ferret's choice to hide a task) asks for it strictly: not knowing is
   * an unavailable board, never a guess that a later boot would have to take back.
   */
  private async askedByOf(
    task: Pick<Task, 'createdBy' | 'ask'>,
    ownerApp: boolean,
    options: { readonly lenient?: boolean; readonly strict?: boolean } = {},
  ) {
    return await decideAskedBy(task, ownerApp, async ferret => {
      try {
        if (options.strict && this.ports.ownerWords === undefined) throw new Error('owner words are unavailable');
        return (await this.ports.ownerWords?.said(ferret, { strict: options.strict })) ?? [];
      } catch (error) {
        if (!options.lenient) throw error;
        this.ports.diagnostics.warn(
          `board: could not read what the owner said to ${ferret}: ${error instanceof Error ? error.message : String(error)}`,
        );
        return [];
      }
    });
  }

  /** A new task under a reserved id: prepared, then stored (a start names the id in the brief before it exists). */
  private async insert(id: TaskId, request: TaskCreateRequest, facts: NewTaskFacts): Promise<Task> {
    // With claims it runs in the dependency section and settles there itself (`write` would wait for the section it is in).
    const claiming = request.files.length > 0;
    const persist = async (follow: FollowUps): Promise<Task> => {
      const ready = await this.prepare(id, request, facts);
      // archived: refuse (default) — moot for a NEW row (nothing to read), `create` has already refused an archived project above.
      await this.write(
        id,
        async current => {
          if (current !== undefined)
            throw new BoardUnavailableError(`the counter issued ${id}, which a task already holds`);
          return { task: ready, result: undefined };
        },
        undefined,
        undefined,
        claiming,
      );
      if (claiming) await this.settleBoard(follow);
      return ready;
    };
    // A task born with claims queues behind clashes (docs/design/clash-queue.md), inside the dependency section.
    return claiming ? await heldThenFollowed(this.ports.serial, DEPENDENCY_SECTION, persist) : await persist([]);
  }

  /** The task a request makes, ready to store: its lane, its asker, its visibility and its place in the clash queue. */
  private async prepare(id: TaskId, request: TaskCreateRequest, facts: NewTaskFacts): Promise<Task> {
    const made = newTask(request, {
      id,
      machineId: facts.machineId,
      now: this.ports.clock.now(),
      actor: await actorOf(facts.caller, this.ports.names),
      standing: facts.caller.kind === 'owner' ? 'owner-human' : 'owner',
      owner: facts.owner,
      projectId: facts.projectId,
      index: facts.index,
    });
    // A ferret's explicit private is only as good as the asker it rests on: an owner's ask it cannot yet tell from
    // an agent's must not be hidden for good, so that lookup may not fail softly here.
    const hides = request.visibility === 'private' && facts.caller.kind !== 'owner';
    const ownerApp = facts.caller.kind === 'owner' && facts.caller.via === undefined;
    const askedBy = hides
      ? await this.settledAskedBy(made, ownerApp)
      : await this.askedByOf(made, ownerApp, { lenient: true });
    const visibility = request.visibility ?? defaultVisibility({ ...made, askedBy });
    const visibilitySource = request.visibility === undefined ? 'default' : 'chosen';
    if (request.visibility !== undefined) {
      const standing = facts.caller.kind === 'owner' ? 'owner-human' : 'owner';
      const refusal = visibilityVerdict({ ...made, askedBy }, request.visibility, standing);
      if (refusal !== null) throw new BoardError('forbidden', refusal.message, refusal.allowed);
    }
    const task = requireValidTask({
      ...made,
      askedBy,
      visibility,
      visibilitySource,
      ...(facts.approval === undefined ? {} : { approval: facts.approval }),
      ...(facts.topic === undefined ? {} : { topic: facts.topic }),
    });
    if (task.files.length === 0) return task;
    const open = new BoardIndex((await this.ports.store.read('open')).cards, facts.machineId);
    return requireValidTask(queueBehindClashes(task, task.files, { index: open, now: task.createdAt }));
  }

  /**
   * Runs an adoption's task write inside a hold on the sessions it rests on: the task's owner ferret, its assignee and the
   * adopter, named from the task as it is read now. The write re-judges them against the task as it is stored then
   * (`orphanedOwner`), so a task that changed hands in the gap is refused rather than adopted. The order is the one
   * `returnToLead` keeps: the sessions settle outside, the write inside. With no hold (no port, nothing to hold) it
   * runs bare and `orphanedOwner` refuses.
   */
  private async holdingAdopters<T>(
    id: TaskId,
    caller: BoardCaller,
    write: (hold?: AdoptionHold) => Promise<T>,
  ): Promise<T> {
    const guard = this.ports.liveness;
    const task = await this.ports.store.get(id);
    if (guard === undefined || task === undefined || caller.kind !== 'ferret') return await write();
    const held = [...new Set([task.owner, effectiveAssignee(task), caller.ferret])];
    return await guard.settled(held, async fresh => await write({ fresh, held }));
  }

  private async decide(
    task: Task,
    request: TaskActionRequest,
    caller: BoardCaller,
    hold?: AdoptionHold,
  ): Promise<TaskOutcome> {
    // The task's current holder may stage-move it, focus on it and link a commit or doc to it; claiming a task is how a
    // helper becomes the holder of one its lead holds, so the refusal says that and nothing else is offered.
    if (holderOnly(request) && caller.kind === 'ferret' && caller.ferret !== effectiveAssignee(task)) {
      await this.refuseSubFerret(caller, subFerretDoing(request), async () => await this.claimCommand(caller, task));
    }
    const adoptedFrom =
      request.action === 'adopt'
        ? await orphanedOwnerOf(caller, task, hold, async ferret => await this.ports.projects.projectOf(ferret))
        : undefined;
    const known = await this.context(
      task,
      caller,
      request.action === 'assign' ? request.assignee : undefined,
      // Its waits may lead through tasks that are over: the whole way is read, or a loop would go unseen.
      request.action === 'bring-back' ? [task.id] : namedByAction(request),
      readsOpenBoard(request),
    );
    // A note of a ferret its owner or its holder started is taken: a reviewer on the side reports like any helper. One that came with a task that
    // was joined into this one notes and links here what it did there, and stands on it.
    const reports =
      (request.action === 'note' && known.standing === 'reader' && (await this.startedBy(caller, task))) ||
      ((request.action === 'note' || request.action === 'link' || request.action === 'focus') &&
        caller.kind === 'ferret' &&
        !mayDo(request.action, known.standing) &&
        (await this.ports.cameAlong?.(task.id, caller.ferret)) === true);
    const context = reports ? { ...known, standing: 'assignee' as const } : known;
    const plans = request.action === 'drop' || (request.action === 'assign' && context.handsDown !== true);
    if (plans && !(await this.inSubtree(caller, task))) {
      await this.refuseSubFerret(
        caller,
        subFerretDoing(request),
        request.action === 'assign'
          ? async () => await this.claimThenAssign(caller, task, request.assignee)
          : undefined,
      );
    }
    const claimedFrom = await this.claimedFrom(caller, task, request, context.standing);
    const refiled = request.action === 'refile' && request.projectId !== task.projectId ? request.projectId : null;
    if (refiled !== null) await refuseArchived(this.ports.archived, refiled);
    if (refiled !== null) await this.requireRefileLicence(task, refiled, caller, context.index);
    const parentStanding =
      request.action === 'reparent' && request.parent !== null
        ? await this.parentStanding(request.parent, caller, context.index)
        : null;
    const hidden = await this.settledForHiding(task, request, context.standing);
    // A ferret that dropped the task, or a lead above it, brings it back: the act is judged as a person's, and the story names the ferret.
    const lifted = request.action === 'bring-back' && caller.kind === 'ferret' && task.dropped !== null;
    if (lifted) {
      const refused = await this.dropRefusal(caller, task);
      if (refused !== undefined) throw new BoardError('forbidden', refused);
    }
    try {
      return applyAction(
        hidden,
        request,
        {
          ...context,
          ...(lifted ? { standing: 'owner-human' as const } : {}),
          ...(claimedFrom === undefined ? {} : { claimedFrom }),
          ...(adoptedFrom === undefined ? {} : { adoptedFrom }),
        },
        parentStanding,
      );
    } catch (error) {
      // A refusal to a ferret that could take the task first says so: claim it, rather than ask the lead that holds it.
      // An assign is not offered this here: whether a claim would let it through is judged above (`claimThenAssign`).
      if (
        claimedFrom !== undefined &&
        request.action !== 'claim' &&
        request.action !== 'assign' &&
        request.action !== 'bring-back' &&
        error instanceof BoardError &&
        error.code === 'forbidden'
      ) {
        throw new BoardError(
          error.code,
          `${error.message}; your lead holds it: claim it first: fy task claim ${task.id}`,
          error.allowed,
        );
      }
      throw error;
    }
  }

  /**
   * WHETHER A FERRET MAY TAKE THIS TASK OUT OF ITS DROP, as the sentence that refuses it (`undefined`: it may). ONE function for both doors, the bring back and
   * the stage move of a lead, so that the two never say different things. The ferret that dropped it, a lead above that one, or who leads the task now may (not when the dropper is a lead ABOVE the caller: that one is asked by name). What the OWNER dropped,
   * only the owner brings back; so does a drop nobody can name any more (the row is missing and the story no longer holds the drop: it may be one the owner made
   * before the row was kept). A drop of the daemon's own is brought back by a ferret that leads the task. A task that was JOINED into another does not come
   * back by this door at all: only the Undo of its join does. Who dropped it is read from where it is kept for good, and only then from the story.
   */
  async dropRefusal(caller: BoardCaller, task: Task): Promise<string | undefined> {
    if (caller.kind !== 'ferret' || task.dropped === null) return undefined;
    const ref = formatTaskRef(task);
    if ((await this.ports.joined?.(task.id)) === true)
      return `${ref} was joined into another task: only the Undo of the join takes it back (fy task merge --undo ${task.id})`;
    const dropper = dropperOf(task, await this.ports.store.droppedBy(task.id));
    switch (dropper.kind) {
      case 'owner':
        return `${ref} was dropped by the owner: only the owner brings it back (on its page, or fy task bring-back ${task.id})`;
      case 'unknown':
        return `${ref} was dropped and nothing says by whom any more: only the owner brings it back (on its page, or fy task bring-back ${task.id})`;
      case 'ferret': {
        if (dropper.ferret === caller.ferret) return undefined;
        const name = await this.ports.names.nameOf(dropper.ferret);
        // A lead ABOVE the caller dropped it: that one is asked, even by a ferret that leads the task now.
        if ((await ancestorsOf(caller.ferret, this.ports.parents)).includes(dropper.ferret))
          return `${ref} was dropped by ${name}, a lead above you: ask ${name}`;
        if ((await ancestorsOf(dropper.ferret, this.ports.parents)).includes(caller.ferret)) return undefined;
        // Whoever leads the task NOW may too (its lead may have changed since the drop).
        const standing = await this.standing(caller, task);
        const helpers = this.ports.helpers ?? NO_HELPERS;
        if (await leadsTask(standing, async () => await isHelper(helpers, caller.ferret))) return undefined;
        return `${ref} was dropped by ${name}: only ${name}, a lead above them, a lead of the task or the owner brings it back`;
      }
      case 'daemon': {
        const standing = await this.standing(caller, task);
        const helpers = this.ports.helpers ?? NO_HELPERS;
        if (await leadsTask(standing, async () => await isHelper(helpers, caller.ferret))) return undefined;
        return `${ref} was dropped by the board itself: only a lead of the task or the owner brings it back`;
      }
    }
  }

  /**
   * Whom the caller may claim the task from: its own lead that holds it (`claimableFrom`, read from the session registry's lineage), or, for who leads the
   * task and could assign it to itself, whoever holds it. Asked only for a claim, and for a ferret with no standing on the task, whose refusal can then name
   * the claim.
   */
  private async claimedFrom(
    caller: BoardCaller,
    task: Task,
    request: TaskActionRequest,
    standing: BoardStanding,
  ): Promise<string | undefined> {
    if (caller.kind !== 'ferret' || (request.action !== 'claim' && standing !== 'reader')) return undefined;
    const holder = effectiveAssignee(task);
    if (caller.ferret !== holder && mayDo('assign', standing)) return holder;
    return claimableFrom(caller, task, await ancestorsOf(caller.ferret, this.ports.parents));
  }

  /** The claim to offer a refused assign: only when claiming WOULD let it through (a hand-down to a descendant the daemon's lineage proves); nobody, upward or sideways stays the lead's. */
  private async claimThenAssign(caller: BoardCaller, task: Task, assignee: string | null): Promise<string | undefined> {
    if (caller.kind !== 'ferret' || assignee === null || assignee === caller.ferret) return undefined;
    if (!(await ancestorsOf(assignee, this.ports.parents)).includes(caller.ferret)) return undefined;
    return await this.claimCommand(caller, task);
  }

  /** `fy task claim F12` when the caller may claim the task; `undefined` when it may not. */
  private async claimCommand(caller: BoardCaller, task: Task): Promise<string | undefined> {
    if (caller.kind !== 'ferret') return undefined;
    const from = claimableFrom(caller, task, await ancestorsOf(caller.ferret, this.ports.parents));
    return from === undefined ? undefined : `fy task claim ${task.id}`;
  }

  /**
   * The task as a ferret's choice to make it private must judge it: with who asked for it settled, because an
   * unsettled agent-asked task may be the owner's. Any other request, and the owner, judge the task as stored.
   */
  private async settledForHiding(task: Task, request: TaskActionRequest, standing: BoardStanding) {
    const hides = (request.action === 'edit' || request.action === 'visibility') && request.visibility === 'private';
    if (!hides || standing === 'owner-human' || task.askedBy === 'person') return task;
    return { ...task, askedBy: await this.settledAskedBy(task, false) };
  }

  /** Who asked for the task, or an unavailable board when that cannot be read: a guess here would hide a task for good. */
  private async settledAskedBy(task: Pick<Task, 'createdBy' | 'ask'>, ownerApp: boolean) {
    // Strict (F-0001): the owner's words come from Conversation (the queue, the send ledger and who wrote each turn). A
    // read that cannot be made, Conversation being off included, is an unavailable board, never a guess.
    try {
      return await this.askedByOf(task, ownerApp, { strict: true });
    } catch (error) {
      throw new BoardUnavailableError(
        `who asked for this task cannot be settled right now: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /** The caller's standing on the task a re-parent would put a task under; `null` when that task is not here. */
  private async parentStanding(parent: TaskRef, caller: BoardCaller, index: BoardIndex) {
    const found = index.isLocal(parent) ? index.get(parent) : undefined;
    return found === undefined ? null : await this.standing(caller, found);
  }

  /**
   * `assignee` is the session an assign would name: when the caller is the task's assignee and that session is one of
   * its own descendants, the context says the task is handed down.
   */
  private async context(
    task: Task,
    caller: BoardCaller,
    assignee?: string | null,
    named: readonly TaskId[] = [],
    openBoard = true,
  ) {
    const index = await workingIndex(this.ports.store, this.requireMachine(), task.id, named, openBoard);
    const standing = await this.standing(caller, task);
    const handsDown =
      assignee !== undefined &&
      assignee !== null &&
      standing === 'assignee' &&
      mayHandDown(caller, standing, assignee, await ancestorsOf(assignee, this.ports.parents));
    return {
      now: this.ports.clock.now(),
      actor: await actorOf(caller, this.ports.names),
      standing,
      ...(handsDown ? { handsDown } : {}),
      index,
      helper: caller.kind === 'ferret' && (await isHelper(this.ports.helpers ?? NO_HELPERS, caller.ferret)),
    };
  }

  /** The caller's standing on a task; the lineages of its owner and assignee are walked only for a ferret that is neither. */
  async standing(caller: BoardCaller, task: Task) {
    if (caller.kind === 'ferret' && caller.ferret === task.owner) return standingOf(caller, task, [], []);
    const [owners, assignees] = await this.lineages(caller, task);
    return standingOf(caller, task, owners, assignees);
  }

  /**
   * Whether the task is in the caller's subtree: the caller owns it, or its owner or its assignee is a descendant of
   * the caller. A lead that owns a task is the root of its own subtree, so a task returned to it (assignee = owner)
   * can still be dropped or handed to a replacement.
   */
  private async inSubtree(caller: BoardCaller, task: Task): Promise<boolean> {
    if (caller.kind !== 'ferret') return false;
    if (caller.ferret === task.owner) return true;
    const [owners, assignees] = await this.lineages(caller, task);
    return owners.includes(caller.ferret) || assignees.includes(caller.ferret);
  }

  private async startedBy(caller: BoardCaller, task: Task): Promise<boolean> {
    if (caller.kind !== 'ferret') return false;
    const above = await ancestorsOf(caller.ferret, this.ports.parents);
    return above.includes(task.owner) || above.includes(effectiveAssignee(task));
  }

  /** The leads above the task's owner and above its assignee; empty for the caller that is that very ferret. */
  private async lineages(caller: BoardCaller, task: Task): Promise<readonly [readonly string[], readonly string[]]> {
    if (caller.kind !== 'ferret') return [[], []];
    const assignee = effectiveAssignee(task);
    return [
      caller.ferret === task.owner ? [] : await ancestorsOf(task.owner, this.ports.parents),
      caller.ferret === assignee || assignee === task.owner ? [] : await ancestorsOf(assignee, this.ports.parents),
    ];
  }

  private requireCard(current: Task | undefined, id: TaskId): Task {
    if (current === undefined) throw new BoardError('not-found', `there is no task &${id} on this machine`);
    return current;
  }

  /**
   * A refile onto another board is a task arriving there, so it asks what a create asks: a task made where the board
   * is on is not moved onto one that is off unless its parent there is one the ferret holds, or it rests on a Yes.
   */
  private async requireRefileLicence(
    task: Task,
    projectId: BoardProjectId,
    caller: BoardCaller,
    index: BoardIndex,
  ): Promise<void> {
    const parent = task.parent === null ? undefined : index.get(task.parent);
    const held = parent !== undefined && mayDo('adopt', await this.standing(caller, parent)) ? parent : undefined;
    await requireLicence(this.ports.optIn, task => this.live(task), caller, projectId, {
      parent: held,
      carried: task.approval !== undefined,
      cards: async () => [],
    });
  }

  /** Whether a task is still work: neither dropped nor done. */
  private live(task: Task): boolean {
    return task.dropped === null && taskCategory(task) !== 'closed';
  }

  /**
   * Whether `ferret` may put a new task under `id`: the task is on this machine, still work, and the session's
   * standing on it admits a child. `fy new` asks it before it makes a helper's task under the task a brief names.
   */
  async mayAdoptUnder(ferret: string, id: TaskId): Promise<boolean> {
    const task = await this.ports.store.get(id);
    if (task === undefined || !this.live(task)) return false;
    return mayDo('adopt', await this.standing({ kind: 'ferret', ferret }, task));
  }

  /** A helper reports to its lead instead of writing the board: the refusal says whom to tell. */
  private async refuseSubFerret(
    caller: BoardCaller,
    doing: string,
    claim?: () => Promise<string | undefined>,
  ): Promise<void> {
    if (caller.kind !== 'ferret') return;
    const directory = this.ports.helpers ?? NO_HELPERS;
    const refusal = await helperRefusal(directory, caller.ferret, doing);
    if (refusal === null) return;
    // A task its lead holds is the helper's to claim: say that instead of sending it back to the lead.
    const command = await claim?.().catch(() => undefined);
    const claimable =
      command === undefined ? null : await helperRefusal(directory, caller.ferret, doing, undefined, command);
    throw new BoardError('forbidden', claimable ?? refusal);
  }

  private requireMachine(): string {
    const machineId = this.ports.machineId();
    if (machineId === undefined) throw new BoardUnavailableError('the daemon identity is not open yet');
    return machineId;
  }

  /**
   * The board a caller's new task goes on: its session's, where a ferret on the Unfiled board standing in a repository
   * first has it registered and its board taken (`ProjectAdoption`). A failed adoption leaves the task Unfiled.
   */
  private async projectOf(caller: BoardCaller): Promise<BoardProjectId> {
    const session = ferretOf(caller);
    if (session === undefined) return UNFILED_PROJECT_ID;
    const projectId = await this.ports.projects.projectOf(session);
    if (projectId !== UNFILED_PROJECT_ID || this.ports.adoption === undefined) return projectId;
    const adopted = await this.ports.adoption.adopt(session).catch((error: unknown) => {
      this.ports.diagnostics.warn(
        `could not register the repository of ${session}: ${error instanceof Error ? error.message : String(error)}`,
      );
      return null;
    });
    return adopted?.projectId ?? projectId;
  }

  async view(id: TaskId, after: readonly Task[] = []): Promise<TaskResponse> {
    // `after` is what a write in flight will store: the view reads those tasks, not the rows they will replace.
    const read = await this.ports.store.neighbourhood(id, { tail: VIEW_EVENTS });
    // What the owner has not read yet stands in the story, and is shown however much was written after it.
    const unread = read.some(task => task.id === id && unreadOf(task) !== undefined);
    const stored = unread ? await this.ports.store.neighbourhood(id, { tail: UNREAD_EVENTS }) : read;
    const around = [...stored.filter(task => !after.some(next => next.id === task.id)), ...after];
    const task = around.find(candidate => candidate.id === id);
    if (task === undefined) throw new BoardError('not-found', `there is no task &${id} on this machine`);
    const index = new BoardIndex(around, this.ports.machineId() ?? '');
    const derivation = await gatherDerivation(neighbourhoodOf(task, index), index, this.ports);
    return { card: { ...deriveView(task, derivation), ...historyCursor(task, VIEW_EVENTS) } };
  }

  /**
   * What follows a committed write: a ferret's write focuses its session on the task (§3.3), and the
   * fleet feed hears `board.changed`, journalled on the writer's session — the task's owner ferret's
   * when the owner or the daemon wrote it, because a feed event always belongs to a session.
   */
  async afterWrite(
    caller: BoardCaller,
    task: Task,
    projects: readonly BoardProjectId[],
    anchor = false,
  ): Promise<void> {
    if (caller.kind === 'ferret') {
      await this.ports.focus
        .setFocus(caller.ferret, { id: task.id }, task.title, { anchor })
        .catch((error: unknown) => this.warn(`could not focus ${caller.ferret} on ${formatTaskRef(task)}`, error));
    }
    const session = ferretOf(caller) ?? task.owner;
    for (const projectId of projects) {
      await this.ports.changes
        .changed(session, { projectId, taskIds: [task.id] })
        .catch((error: unknown) => this.warn(`could not publish board.changed for ${formatTaskRef(task)}`, error));
    }
    await this.recorded.settled(task);
    // A Discovery that ended (by its answer, a plain done or a move) may say that the tiny task it was made for is not tiny.
    if (task.work.kind === 'find-out' && task.work.stage === 'done') await this.ports.answered?.(task);
    if (task.dropped !== null) await this.ports.dropped?.(task);
  }

  /**
   * The task's row is written again unchanged, so the change counter moves and a reader of the board's changes (the page) reads the card afresh: the
   * line of its loop changed. The fleet hears `board.changed`. A task that is gone is left alone.
   */
  async relane(id: TaskId): Promise<void> {
    const held = await this.ports.store.write(
      id,
      async current => ({ task: current ?? null, result: current }),
      undefined,
      {
        archived: 'maintain',
      },
    );
    if (held !== undefined) await this.afterWrite({ kind: 'daemon' }, held, [held.projectId]);
  }

  /** A daemon write named by its cause `key`: the same event twice is ONE write (the second answers `ifReplayed`). */
  private async daemonWrite<T>(
    id: TaskId,
    key: string | undefined,
    asked: unknown,
    ifReplayed: T,
    decide: (current: Task | undefined) => Promise<BoardWrite<T>>,
    archived: DaemonArchived,
    inSection = false,
  ): Promise<T> {
    // 'refuse': the write is turned away. 'maintain': it lands. 'skip': it lands, but a refusal `decide` raises is the typed skip, answered `ifReplayed`.
    const options: WriteOptions = { archived: archived === 'refuse' ? 'refuse' : 'maintain' };
    const attempt = async (): Promise<T> => {
      if (key === undefined) return await this.write(id, decide, undefined, options, inSection);
      let replayed = false;
      const stamp = daemonStamp(key, asked, () => (replayed = true));
      const result = await this.write(id, decide, stamp, options, inSection);
      return replayed ? ifReplayed : result;
    };
    return archived === 'skip' ? await skipArchived(attempt, ifReplayed) : await attempt();
  }

  private warn(what: string, error: unknown): void {
    this.ports.diagnostics.warn(`${what}: ${error instanceof Error ? error.message : String(error)}`);
  }
}
