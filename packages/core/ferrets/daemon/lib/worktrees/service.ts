import type {
  BranchDeletionConfirmation,
  CreatedWorktree,
  CreateWorktreeRequest,
  ManagedWorktreeView,
  RemovedWorktree,
  WorktreeListResponse,
  WorktreeRemovalDecision,
  WorktreeRemovalRequest,
  ManagedWorktreeSummary,
  RepoWorktreeActivity,
} from '../../../contract/index.ts';
import type { SessionStatus } from '../protocol/session-base.ts';
import { WorktreeError, WorktreeRemovalRefusal } from './errors.ts';
import { isWithinDirectory, sharingSessionIds } from './policy.ts';
import { type FolderMove, sessionsAfterMoves } from './session-moves.ts';
import type { WorktreeClock } from './ports.ts';
import {
  findManagedWorktree,
  isRegistrySettled,
  isRemovalInterrupted,
  type ManagedWorktreeRegistry,
  type ManagedWorktreeRegistryState,
  withFolderMoved,
  withManagedWorktree,
  withManagedWorktreeIntent,
  withoutManagedWorktreeIntent,
  withRemovalAbandoned,
  withRemovalStarted,
  withRemovedManagedWorktree,
} from './registry.ts';
import type {
  CheckManagedWorktreeRemovalInput,
  CreatedManagedWorktree,
  CreateManagedWorktreeInput,
  ManagedWorktree,
  ManagedWorktreeAdoption,
  ManagedWorktreeInspection,
  ManagedWorktreeIntent,
  ManagedWorktreePlan,
  ManagedWorktreePresence,
  RemovedManagedWorktree,
  RemoveManagedWorktreeInput,
  WorktreeAdoptionIdentity,
  RecordRemovalIdentity,
} from './types.ts';

/**
 * The managed-worktree surface: the registry, the live Git refresh, and the safety decisions between.
 *
 * IT LIVES IN THE DOMAIN AND TALKS TO PORTS, so every branch below — every refusal, every piece of
 * missing evidence, every ordering — is decided from values rather than from a repository on disk.
 * The Git work itself is one port, because the expensive, hard-to-drive part of this feature is
 * running Git, and the part that is easy to get wrong is deciding what to do with what Git said.
 *
 * A LIST IS A REFRESH, NOT A REPLAY. Every row is re-inspected against live Git and live host state
 * on every read. Replaying the registry would report a checkout somebody deleted by hand as present,
 * a branch somebody switched as unchanged, and a dirty tree as safe to remove — and the last of
 * those is the one that destroys work.
 *
 * AND EVERY READ RECONCILES FIRST. Both mutations are two steps — declare, then ask Git — so both
 * have a window where the daemon can die holding half an answer. `#settled` is where the disk gets
 * to decide what actually happened; it does no Git work at all when the registry has nothing
 * outstanding, which is every ordinary read.
 */

/**
 * Whether a session is FINISHED, keyed exhaustively so a new status cannot default to the safe-
 * looking answer.
 *
 * Two conditions, both required, and they are the same two the daemon's own pane reaper demands: a
 * terminal status AND the instant it finished. A status with no `finishedAt` is incomplete evidence
 * about a session that may still be holding the checkout, and this surface refuses on incomplete
 * evidence rather than deleting somebody's working tree on the strength of a half-written document.
 */
const SESSION_TERMINAL_STATUS = {
  created: false,
  starting: false,
  running: false,
  thinking: false,
  tool_running: false,
  awaiting_question: false,
  awaiting_user: false,
  interrupted: false,
  rate_limited: false,
  login_ended: false,
  retrying: false,
  waiting: false,
  kill_failed: true,
  completed: true,
  failed: true,
  stalled: true,
  stopped: true,
} as const satisfies { readonly [K in SessionStatus]: boolean };

/** One session, reduced to the two things a worktree decision may consider. */
export interface WorktreeSessionFact {
  readonly mode?: 'auto' | 'interactive';
  readonly birth?: 'person' | 'agent' | 'daemon';
  readonly machine?: string;
  readonly id: string;
  readonly cwd: string;
  readonly status: SessionStatus;
  readonly finishedAt?: string;
  /** What the ferret is doing right now (the registry's state, what `fy ps` shows). Absent is not proven either way. */
  readonly activity?: 'working' | 'starting' | 'idle';
}

/** The sentence for who stands in a checkout, worst first: working, starting, not proven, and only then idle. */
export function ferretOccupancy(activities: readonly (RepoWorktreeActivity | undefined)[]): string | undefined {
  if (activities.length === 0) return undefined;
  if (activities.includes('working')) return 'a ferret is working in this checkout';
  if (activities.includes('starting')) return 'a ferret is starting in this checkout';
  if (activities.some(activity => activity === undefined || activity === 'unknown'))
    return 'a live ferret is in this checkout';
  return 'an idle ferret is still in this checkout';
}

/** Whether this session may still be working in a checkout. Unproven-finished counts as active. */
export function isWorktreeSessionActive(session: WorktreeSessionFact): boolean {
  return !(SESSION_TERMINAL_STATUS[session.status] && session.finishedAt !== undefined);
}

/**
 * Which sessions the daemon holds, and whether each is still alive.
 *
 * `undefined` means the directory could not be read AT ALL — which is not the same as holding no
 * sessions, and must never be read as one. See {@link managedWorktreeRemovalContext}.
 */
export interface WorktreeSessionEvidence {
  sessions(): Promise<readonly WorktreeSessionFact[] | undefined>;
}

/**
 * The working directory of every shell this daemon has open.
 *
 * ROOTS RATHER THAN TERMINALS, because containment is the only question asked of them, and handing
 * the domain a terminal record would hand it an id it could be tempted to act on. Removing a
 * checkout out from under a live shell is the one loss no override clears, so this evidence must
 * exist for that refusal to be anything but decorative.
 *
 * `undefined` means the host's terminals could not be listed — a tmux server that will not answer,
 * for one — and it is emphatically not an empty list. This distinction is not theoretical: the
 * end-to-end journey that first drove a real CLI against a real daemon found this port throwing and
 * taking the whole surface down with a 500, and the shape one line up from that bug is a surface
 * that answers cheerfully while its live-terminal refusal can never fire.
 */
export interface WorktreeTerminalEvidence {
  roots(): Promise<readonly string[] | undefined>;
  withRemoval?<T>(path: string, remove: () => Promise<T>): Promise<T>;
}

/** Opaque ids for ownership tokens and for the destination key of an unowned checkout. */
export interface WorktreeIdSource {
  next(): string;
}

/**
 * Running Git for one managed checkout.
 *
 * `examine` is deliberately one operation rather than two: the list needs live state and the check
 * needs a removal verdict, and they are read from the same Git answers. Two calls would run Git
 * twice and could return two accounts of one checkout, which is the staleness this surface exists to
 * remove. `adopt` and `presence` are the two questions reconciliation asks of the disk.
 */
export interface ManagedWorktreeOperations {
  create(input: CreateManagedWorktreeInput): Promise<CreatedManagedWorktree>;
  examine(input: CheckManagedWorktreeRemovalInput): Promise<ManagedWorktreeInspection>;
  remove(input: RemoveManagedWorktreeInput): Promise<RemovedManagedWorktree>;
  /** What became of a declared creation: is it there, is it ours, or was it never made. */
  adopt(intent: ManagedWorktreeIntent): Promise<ManagedWorktreeAdoption>;
  /** Whether the exact checkout incarnation a record names is still at its path. */
  presence(entry: ManagedWorktree, recordRemovalIdentity?: RecordRemovalIdentity): Promise<ManagedWorktreePresence>;
}

/** The intent a plan describes, which is everything about the checkout except the directory Git makes. */
function managedWorktreeIntent(
  plan: ManagedWorktreePlan,
  declaredAt: string,
  ownerSessionId: string | undefined,
): ManagedWorktreeIntent {
  return {
    version: 1,
    path: plan.path,
    branch: plan.branch,
    repositoryRoot: plan.repositoryRoot,
    commonDir: plan.commonDir,
    ownershipToken: plan.ownershipToken,
    declaredAt,
    initialHead: plan.startOid,
    branchPreexisted: plan.branchPreexisted,
    sourceCwd: plan.sourceCwd,
    relativeCwd: plan.relativeCwd,
    ...(ownerSessionId === undefined ? {} : { ownerSessionId }),
  };
}

/**
 * The removal question for one checkout, assembled from host evidence rather than from a caller.
 *
 * Every collected fact can only ever ADD a refusal. That asymmetry is what makes it safe to collect
 * some of it optimistically: a session list this daemon could not read yields fewer blockers, never
 * a wrongly granted removal, because nothing here is an authorization.
 */
export function managedWorktreeRemovalContext(input: {
  readonly managed: ManagedWorktree;
  readonly managedRoot: string;
  readonly sessions: readonly WorktreeSessionFact[] | undefined;
  readonly terminalRoots: readonly string[] | undefined;
  readonly currentWorkingDirectory?: string;
  readonly confirmations?: readonly BranchDeletionConfirmation[];
}): CheckManagedWorktreeRemovalInput {
  const active = (input.sessions ?? []).filter(isWorktreeSessionActive);
  const owner = input.managed.ownerSessionId;
  const undetermined = [
    input.sessions === undefined
      ? 'the session directory could not be read, so an agent working in the checkout cannot be ruled out'
      : '',
    input.terminalRoots === undefined
      ? "the host's terminals could not be listed, so a live shell rooted in the checkout cannot be ruled out"
      : '',
  ].filter(reason => reason !== '');
  return {
    managed: input.managed,
    managedRoot: input.managedRoot,
    ownerActive: owner !== undefined && active.some(session => session.id === owner),
    ...(input.currentWorkingDirectory === undefined ? {} : { currentWorkingDirectory: input.currentWorkingDirectory }),
    otherSessions: active
      .filter(session => session.id !== owner)
      .map(session => ({ id: session.id, cwd: session.cwd })),
    liveTerminals: (input.terminalRoots ?? []).filter(root => isWithinDirectory(input.managed.path, root)).length,
    ...(undetermined.length === 0 ? {} : { undeterminedEvidence: undetermined }),
    ...(input.confirmations === undefined ? {} : { confirmations: input.confirmations }),
  };
}

/**
 * The list order: live checkouts first, newest first within each group.
 *
 * A tombstone beside a live checkout reads as something still on disk, and the first thing anyone
 * does with this list is decide what to clean up — so the rows that still exist come first and the
 * ones that do not are visibly a second group.
 */
export function orderManagedWorktreeViews(views: readonly ManagedWorktreeView[]): readonly ManagedWorktreeView[] {
  return [...views].sort((left, right) => {
    const removed = Number(left.removedAt !== undefined) - Number(right.removedAt !== undefined);
    return removed === 0 ? right.createdAt.localeCompare(left.createdAt) : removed;
  });
}

export class ManagedWorktreeService {
  /**
   * The tail of the complete lifecycle chain.
   *
   * Registry writes are individually atomic, but an intent/stamp followed by Git followed by its
   * settled record is ONE state machine. Serializing only each write lets a concurrent list
   * reconcile the middle of that state machine and erase its recovery evidence.
   */
  private lifecycle: Promise<unknown> = Promise.resolve();
  /** The project folders that moved since this daemon started: a live ferret's recorded folder is carried by them. */
  private readonly moves: FolderMove[] = [];

  constructor(
    private readonly registry: ManagedWorktreeRegistry,
    private readonly operations: ManagedWorktreeOperations,
    private readonly sessions: WorktreeSessionEvidence,
    private readonly terminals: WorktreeTerminalEvidence,
    private readonly clock: WorktreeClock,
    private readonly ids: WorktreeIdSource,
    /** Where managed checkouts live. Absent means this daemon cannot host one at all. */
    private readonly managedRoot: string | undefined,
    private readonly adoptExisting?: (
      folder: string,
      token: string,
      onPlanned: (record: ManagedWorktree, identity: WorktreeAdoptionIdentity) => Promise<void>,
    ) => Promise<ManagedWorktree>,
  ) {}

  async list(): Promise<WorktreeListResponse> {
    return await this.runExclusive(async () => await this.#list());
  }

  /**
   * The registry's durable facts, for a reader that maps a checkout to its project (Ferrets' `managedWorktrees()`):
   * the same rows {@link list} answers (records, then interrupted creations), after the same settling, without the
   * Git inspection, the session evidence or the owner, which only the worktrees surface needs. Runs no Git when the
   * registry is settled, which is every ordinary read.
   */
  async records(): Promise<readonly ManagedWorktreeSummary[]> {
    return await this.runExclusive(async () => {
      const state = await this.#settled();
      const rows: ManagedWorktreeSummary[] = state.worktrees.map(managed => ({
        ...(managed.origin === undefined ? {} : { origin: managed.origin }),
        path: managed.path,
        branch: managed.branch,
        repositoryRoot: managed.repositoryRoot,
        commonDirectory: managed.commonDir,
        relativeCwd: managed.relativeCwd,
        createdAt: managed.createdAt,
        initialHead: managed.initialHead,
        branchPreexisted: managed.branchPreexisted,
        ...(managed.removedAt === undefined ? {} : { removedAt: managed.removedAt }),
      }));
      for (const intent of state.intents) {
        const view = unresolvedView(intent);
        rows.push({
          path: view.path,
          branch: view.branch,
          repositoryRoot: view.repositoryRoot,
          commonDirectory: view.commonDirectory,
          relativeCwd: view.relativeCwd,
          createdAt: view.createdAt,
          initialHead: view.initialHead,
          branchPreexisted: view.branchPreexisted,
          ...(view.origin === undefined ? {} : { origin: view.origin }),
          ...(view.unresolved === undefined ? {} : { unresolved: view.unresolved }),
        });
      }
      return rows;
    });
  }

  /**
   * A project's folder moved: every record and unfinished creation under the old folder follows it, so the checkouts of a
   * moved project stay tracked (Tidy offers them, a move names them, a removal reads them). Only paths change; the
   * ownership token and the checkout's identity are what proved the record before and still do. Runs no Git: the checkout's
   * own back-pointer is the project move's repair.
   */
  async relocate(from: string, to: string): Promise<void> {
    await this.runExclusive(async () => {
      await this.registry.write(state => withFolderMoved(state, from, to));
      this.moves.push({ from, to });
    });
  }

  async #sessionFacts(): Promise<readonly WorktreeSessionFact[] | undefined> {
    return sessionsAfterMoves(await this.sessions.sessions(), this.moves);
  }

  async #list(): Promise<WorktreeListResponse> {
    const [state, sessions, terminalRoots] = await Promise.all([
      this.#settled(),
      this.#sessionFacts(),
      this.terminals.roots(),
    ]);
    const views: ManagedWorktreeView[] = [];
    for (const entry of state.worktrees) {
      views.push(await this.#view(entry, sessions, terminalRoots));
    }
    for (const intent of state.intents) views.push(unresolvedView(intent));
    return {
      worktrees: [...orderManagedWorktreeViews(views)],
      ...(this.managedRoot === undefined ? {} : { managedRoot: this.managedRoot }),
    };
  }

  async checkRemoval(
    path: string,
    currentWorkingDirectory?: string,
    readOnly = false,
    automaticTrash = false,
  ): Promise<WorktreeRemovalDecision> {
    return await this.runExclusive(
      async () => await this.#checkRemoval(path, currentWorkingDirectory, readOnly, automaticTrash),
    );
  }

  async #checkRemoval(
    path: string,
    currentWorkingDirectory?: string,
    readOnly = false,
    automaticTrash = false,
  ): Promise<WorktreeRemovalDecision> {
    const { managed, managedRoot } = await this.#live(path, !readOnly);
    const [sessions, terminalRoots] = await Promise.all([this.#sessionFacts(), this.terminals.roots()]);
    const examined = await this.operations.examine({
      ...managedWorktreeRemovalContext({
        managed,
        managedRoot,
        sessions,
        terminalRoots,
        ...(currentWorkingDirectory === undefined ? {} : { currentWorkingDirectory }),
      }),
      reviewIdentity: readOnly,
      automaticTrash,
    });
    return examined.decision;
  }

  /**
   * Removes one checkout, and only with consent for each class of loss it would cause.
   *
   * THE INTENT IS STAMPED BEFORE GIT IS ASKED, and cleared again the moment the answer is known. A
   * refusal clears it here; a crash leaves it for the next read to settle against the disk. Marking
   * the record removed only afterwards used to mean a crash left a row pointing at a directory that
   * was already gone, and every retry then refused with `missing_worktree` forever.
   */
  async remove(request: WorktreeRemovalRequest): Promise<RemovedWorktree> {
    return await this.runExclusive(async () => await this.#remove(request));
  }

  async #remove(request: WorktreeRemovalRequest): Promise<RemovedWorktree> {
    const { managed, managedRoot } = await this.#live(request.path);
    if (
      request.expectedIdentity !== undefined &&
      (request.expectedIdentity.recordId !== managed.ownershipToken ||
        request.expectedIdentity.branchRef !== `refs/heads/${managed.branch}` ||
        request.expectedIdentity.head !== request.expectedHead)
    )
      throw new WorktreeRemovalRefusal('the reviewed registry row or branch changed', [
        { code: 'undetermined_evidence', message: 'refresh and review this worktree again' },
      ]);
    const remove = async () => await this.#removeHeld(request, managed, managedRoot);
    return this.terminals.withRemoval === undefined
      ? await remove()
      : await this.terminals.withRemoval(managed.path, remove);
  }

  async #removeHeld(
    request: WorktreeRemovalRequest,
    managed: ManagedWorktree,
    managedRoot: string,
  ): Promise<RemovedWorktree> {
    const refreshEvidence = async (): Promise<CheckManagedWorktreeRemovalInput> => {
      const [sessions, terminalRoots] = await Promise.all([this.#sessionFacts(), this.terminals.roots()]);
      return managedWorktreeRemovalContext({
        managed,
        managedRoot,
        sessions,
        terminalRoots,
        confirmations: request.confirmations,
        ...(request.currentWorkingDirectory === undefined
          ? {}
          : { currentWorkingDirectory: request.currentWorkingDirectory }),
      });
    };
    const context = await refreshEvidence();
    const startedAt = this.clock.nowIso();
    await this.registry.write(state => withRemovalStarted(state, managed.path, startedAt));
    let removed: RemovedManagedWorktree;
    try {
      removed = await this.operations.remove({
        ...context,
        overrides: request.overrides,
        expectedHead: request.expectedHead,
        expectedIdentity: request.expectedIdentity,
        deleteBranch: request.deleteBranch,
        refreshEvidence,
        recordRemovalIdentity: async identity =>
          await this.registry.write(state => withRemovalStarted(state, managed.path, startedAt, identity)),
      });
    } catch (error) {
      if (error instanceof WorktreeRemovalRefusal) {
        await this.registry.write(state => withRemovalAbandoned(state, managed.path));
      } else {
        await this.#reconcileFailedRemoval(managed);
      }
      throw error;
    }
    await this.registry.write(state => withRemovedManagedWorktree(state, managed.path, removed.removedAt));
    return {
      path: removed.path,
      branch: removed.branch,
      branchRetained: removed.branchRetained,
      removedAt: removed.removedAt,
      branchBlockers: [...removed.branchBlockers],
    };
  }

  /**
   * Forks a new checkout and files the record that makes it manageable.
   *
   * THE INTENT IS DECLARED FROM THE PLAN, which the operations port hands back after it has decided
   * the destination and before it asks Git for anything. Filing only the finished record used to
   * mean a crash mid-checkout left a directory on disk that nothing knew about — unlistable,
   * unremovable, and holding a branch.
   */
  async create(request: CreateWorktreeRequest): Promise<CreatedWorktree> {
    return await this.runExclusive(async () => await this.#create(request));
  }

  /** {@link create} for a source this daemon looks up itself: `locate` runs INSIDE the lock, and the repository it names must be the one found there. */
  async createLocated(
    locate: () => Promise<CreateWorktreeRequest & { readonly commonDir: string }>,
  ): Promise<CreatedWorktree> {
    return await this.runExclusive(async () => {
      const { commonDir, ...request } = await locate();
      return await this.#create(request, commonDir);
    });
  }

  async adopt(path: string): Promise<CreatedWorktree> {
    return await this.runExclusive(async () => {
      this.#managedRoot();
      const state = await this.#settled();
      const existing = state.worktrees.find(row => row.path === path && row.removedAt === undefined);
      if (state.intents.some(row => row.path === path) || (existing !== undefined && isRemovalInterrupted(existing)))
        throw new WorktreeError(
          'destination_exists',
          'the path has an unresolved ownership or removal intent; only recovery may act on it',
        );
      if (existing?.origin === 'adopted' && (await this.operations.presence(existing)).kind === 'owned')
        return {
          worktree: await this.#view(existing, await this.#sessionFacts(), await this.terminals.roots()),
          cwd: path,
        };
      if (
        state.worktrees.some(row => row.path === path && row.removedAt === undefined) ||
        state.intents.some(row => row.path === path)
      )
        throw new WorktreeError(
          'destination_exists',
          'the path is already tracked or has an unresolved ownership intent',
        );
      if (this.adoptExisting === undefined)
        throw new WorktreeError('no_managed_root', 'this daemon cannot adopt worktrees');
      const adopted = await this.adoptExisting(path, this.ids.next(), async (record, adoptionIdentity) => {
        const { createdAt, removedAt: _removed, removalStartedAt: _started, ...intent } = record;
        await this.registry.write(current =>
          withManagedWorktreeIntent(current, { ...intent, adoptionIdentity, declaredAt: createdAt }),
        );
      });
      const sessions = await this.#sessionFacts();
      const owner = sessions?.find(
        session => isWorktreeSessionActive(session) && isWithinDirectory(adopted.path, session.cwd),
      );
      const managed = owner === undefined ? adopted : { ...adopted, ownerSessionId: owner.id };
      await this.registry.write(current => withManagedWorktree(current, managed));
      return { worktree: await this.#view(managed, sessions, await this.terminals.roots()), cwd: managed.path };
    });
  }

  async #create(request: CreateWorktreeRequest, commonDir?: string): Promise<CreatedWorktree> {
    const managedRoot = this.#managedRoot();
    const owner = request.sessionId;
    const created = await this.operations.create({
      sourceCwd: request.sourcePath,
      branch: request.branch,
      sessionId: owner ?? `unowned-${this.ids.next()}`,
      ...(owner === undefined ? {} : { ownerSessionId: owner }),
      ownershipToken: this.ids.next(),
      managedRoot,
      ...(request.group === undefined ? {} : { group: request.group }),
      ...(commonDir === undefined ? {} : { commonDir }),
      base: request.base,
      onPlanned: async plan => {
        if ((await this.registry.read()).worktrees.some(row => row.path === plan.path && !row.removedAt))
          throw new WorktreeError('destination_exists', 'a live or trashed checkout already reserves this path');
        await this.registry.write(state =>
          withManagedWorktreeIntent(state, managedWorktreeIntent(plan, this.clock.nowIso(), owner)),
        );
      },
    });
    await this.registry.write(state => withManagedWorktree(state, created.managed));
    const [sessions, terminalRoots] = await Promise.all([this.#sessionFacts(), this.terminals.roots()]);
    return {
      worktree: await this.#view(created.managed, sessions, terminalRoots),
      cwd: created.cwd,
    };
  }

  /**
   * The registry, with every outstanding intent settled against the disk first.
   *
   * IT COSTS NOTHING WHEN THERE IS NOTHING OUTSTANDING — the common case reads the document, sees a
   * settled registry, and runs no Git at all. When there IS something, the disk decides: a checkout
   * that exists and proves it is ours becomes a record, one that was never made drops its intent,
   * one that exists and cannot be proved ours is KEPT and reported, and a removal that never
   * happened goes back to being a live row.
   */
  async #settled(): Promise<ManagedWorktreeRegistryState> {
    const current = await this.registry.read();
    if (isRegistrySettled(current)) return current;

    for (const intent of current.intents) {
      const adoption = await this.operations.adopt(intent);
      if (adoption.kind === 'adopted') {
        await this.registry.write(state => withManagedWorktree(state, adoption.managed));
      } else if (adoption.kind === 'absent') {
        await this.registry.write(state => withoutManagedWorktreeIntent(state, intent.path));
      }
    }
    for (const entry of current.worktrees.filter(isRemovalInterrupted)) {
      const presence = await this.operations.presence(
        entry,
        async identity =>
          await this.registry.write(state =>
            withRemovalStarted(state, entry.path, entry.removalStartedAt ?? this.clock.nowIso(), identity),
          ),
      );
      if (presence.kind === 'owned') {
        await this.registry.write(state => withRemovalAbandoned(state, entry.path));
      } else if (presence.kind === 'absent') {
        await this.registry.write(state => withRemovedManagedWorktree(state, entry.path, this.clock.nowIso()));
      }
    }
    return await this.registry.read();
  }

  /**
   * Settles an error that may have happened after mutation, without destroying the stamp on a guess.
   *
   * The exact owned incarnation proves the checkout still exists and abandons the removal. Absence
   * proves it was removed and writes the tombstone. A foreign incarnation or failed probe proves
   * neither, so the stamp stays for the next read.
   */
  async #reconcileFailedRemoval(managed: ManagedWorktree): Promise<void> {
    managed = (await this.registry.read()).worktrees.find(entry => entry.path === managed.path) ?? managed;
    const presence = await this.operations
      .presence(
        managed,
        async identity =>
          await this.registry.write(state =>
            withRemovalStarted(state, managed.path, managed.removalStartedAt ?? this.clock.nowIso(), identity),
          ),
      )
      .catch(() => undefined);
    if (presence?.kind === 'owned') {
      await this.registry.write(state => withRemovalAbandoned(state, managed.path));
    } else if (presence?.kind === 'absent') {
      await this.registry.write(state => withRemovedManagedWorktree(state, managed.path, this.clock.nowIso()));
    }
  }

  async runExclusive<Result>(operation: (cooperate?: () => Promise<void>) => Promise<Result>): Promise<Result> {
    // Only the durable purging phase yields: ordinary intent/Git/record lifecycles keep one uninterrupted lease.
    let release!: () => void;
    const acquire = async () => {
      const previous = this.lifecycle;
      this.lifecycle = new Promise<void>(resolve => {
        release = resolve;
      });
      await previous;
    };
    await acquire();
    try {
      return await operation(async () => {
        release();
        await acquire();
      });
    } finally {
      release();
    }
  }

  async #live(path: string, settle = true): Promise<{ managed: ManagedWorktree; managedRoot: string }> {
    const state = settle ? await this.#settled() : await this.registry.read();
    const managed = findManagedWorktree(state.worktrees, path);
    if (managed === undefined) {
      const pending = state.intents.find(intent => intent.path === path);
      throw new WorktreeError(
        'unknown_worktree',
        pending === undefined
          ? `no managed worktree at ${path}`
          : `the checkout at ${path} is an unfinished creation this daemon cannot prove it made`,
      );
    }
    if (managed.removedAt !== undefined) {
      throw new WorktreeError(
        'unknown_worktree',
        `the worktree at ${path} was already removed at ${managed.removedAt}`,
      );
    }
    if (
      managed.trash !== undefined ||
      isRemovalInterrupted(managed) ||
      state.intents.some(intent => intent.path === path)
    )
      throw new WorktreeError(
        'unsafe_remove',
        'the path has an unresolved ownership or removal intent; only recovery may act on it',
      );
    return { managed, managedRoot: this.#managedRoot() };
  }

  #managedRoot(): string {
    if (this.managedRoot === undefined) {
      throw new WorktreeError('no_managed_root', 'this daemon has no managed worktree root, so it hosts no checkouts');
    }
    return this.managedRoot;
  }

  /** One record as the wire sees it: the durable facts, live Git, and who is standing in it. */
  async #view(
    managed: ManagedWorktree,
    sessions: readonly WorktreeSessionFact[] | undefined,
    terminalRoots: readonly string[] | undefined,
  ): Promise<ManagedWorktreeView> {
    const active = (sessions ?? []).filter(isWorktreeSessionActive);
    const owner = managed.ownerSessionId;
    const shared = sharingSessionIds(
      managed.path,
      active.filter(session => session.id !== owner),
    );
    const inspection =
      managed.removedAt === undefined && this.managedRoot !== undefined
        ? await this.operations.examine(
            managedWorktreeRemovalContext({
              managed,
              managedRoot: this.managedRoot,
              sessions,
              terminalRoots,
            }),
          )
        : undefined;
    return {
      path: managed.path,
      ...(managed.origin === undefined ? {} : { origin: managed.origin }),
      branch: managed.branch,
      repositoryRoot: managed.repositoryRoot,
      commonDirectory: managed.commonDir,
      relativeCwd: managed.relativeCwd,
      createdAt: managed.createdAt,
      initialHead: managed.initialHead,
      branchPreexisted: managed.branchPreexisted,
      ...(managed.removedAt === undefined ? {} : { removedAt: managed.removedAt }),
      ...(owner === undefined ? {} : { ownerSessionId: owner }),
      ownerActive: owner !== undefined && active.some(session => session.id === owner),
      sharedWith: [...shared],
      // `projectId` (the Projects label) is not filled: Ferrets is core and cannot read Projects (§2.1).
      ...(inspection === undefined ? {} : { live: inspection.live, removal: inspection.decision }),
    };
  }
}

/**
 * An interrupted creation, reported rather than hidden.
 *
 * It carries no live state and no removal verdict, because neither can be read from something this
 * daemon cannot prove is its own checkout. What it carries is the path and the reason, which is what
 * an operator needs in order to go and look.
 */
function unresolvedView(intent: ManagedWorktreeIntent): ManagedWorktreeView {
  return {
    ...(intent.origin === undefined ? {} : { origin: intent.origin }),
    path: intent.path,
    branch: intent.branch,
    repositoryRoot: intent.repositoryRoot,
    commonDirectory: intent.commonDir,
    relativeCwd: intent.relativeCwd,
    createdAt: intent.declaredAt,
    initialHead: intent.initialHead,
    branchPreexisted: intent.branchPreexisted,
    ...(intent.ownerSessionId === undefined ? {} : { ownerSessionId: intent.ownerSessionId }),
    ownerActive: false,
    sharedWith: [],
    unresolved: `declared at ${intent.declaredAt} and never finished; the daemon cannot prove the directory at this path is its own`,
  };
}
