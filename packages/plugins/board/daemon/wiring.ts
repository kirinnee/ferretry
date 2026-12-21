import type { ApplyingAnswer, AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import {
  FerretIdSchema,
  type FerretsApi,
  type FerretStartedPayload,
  PERSON_ORIGIN,
  type SitrepLine,
} from '@ferretry/core-ferrets/contract';
import { ProjectIdSchema, type ProjectId } from '@ferretry/plugin-projects/contract';
import type { ConversationApi } from '@ferretry/plugin-conversation/contract';
import type { Archivable, ConfigFileDef, KernelPorts, StateFileDef } from '@ferretry/kernel/contract';
import {
  type BoardChangedEvent,
  type BoardConfig,
  type BoardFileSchema,
  BoardChanged,
  type Task,
  type TaskId,
  type TaskRef,
  type BoardProjectId,
  UNFILED_PROJECT_ID,
  type TaskView,
  type FocusTask,
  type LaneSet,
  type OrphanedTasks,
  BoardQuerySchema,
  parseGateReference,
  type SweepFile,
  type AnswersFile,
} from '../contract/index.ts';
import { milliseconds } from '@ferretry/std';
import type { z } from 'zod';
import {
  AsksTaskObligations,
  allRows,
  entryOfKey,
  gateAnswerOf,
  AsksTaskAskReader,
  AsksOptIn,
  AsksThreads,
  isBoardKey,
  isGateEffect,
} from './adapters/asks.ts';
import { AnswerFeed, type FeedOutcome } from './adapters/answer-feed.ts';
import { assembleTopics, type BoardTopics, topicAttached, topicsWiring } from './topics-wiring.ts';
import type { TopicsService } from './lib/work/topics-service.ts';
import { KernelAnswerLog } from './adapters/store/answer-log.ts';
import { FerretsHelpers, FerretsLiveness, FerretsNames, FerretsParents } from './adapters/ferrets.ts';
import { GhSpawnRunner, GitSpawnCopies } from './adapters/github.ts';
import {
  BoardFiles,
  BoardSwitchFiles,
  FerretProjectStamps,
  FerretsProjectFacts,
  GitProjectFacts,
  GitRepositoryProbe,
  LaneSetFiles,
  UsedProjects,
  AsksLaneProposals,
} from './adapters/lanes/index.ts';
import { ConversationMessages } from './adapters/messages.ts';
import { ConversationOwnerWords } from './adapters/owner-words.ts';
import { BoardWorkSource } from './adapters/work-source.ts';
import { SqliteFerretFocus } from './adapters/store/focus-store.ts';
import { SqliteRequestReceipts } from './adapters/store/request-receipts.ts';
import { SqliteRetentionStore } from './adapters/store/retention-db.ts';
import {
  archiveStepsOnFerretArchive,
  boardTaskArchivable,
  kickingAfterArchive,
  settlingSteps,
} from './lib/retention/index.ts';
import { lazyBoardDb } from './adapters/store/lazy-db.ts';
import { SqliteTaskStore } from './adapters/store/sqlite-task-store.ts';
import { TaskSearch } from './adapters/store/task-search.ts';
import { WaitingTasks } from './adapters/store/waiting-tasks.ts';
import { CountsReader, FindReader, ProjectHistoryReader } from './find/index.ts';
import { readProjectHistory } from './adapters/store/project-history.ts';
import { KernelSweepMemory } from './adapters/store/sweep-memory.ts';
import {
  actorOf,
  BoardService,
  type BoardCaller,
  BoardSweep,
  requireValidTask,
  TaskAskLinks,
  type TaskObligations,
  TaskStartRefused,
  type DoneNotifier,
  DoneDeliveryLadder,
  type FerretRoster,
  GateItems,
  gateTasksOf,
  LivenessActivityDeriver,
  ReopenDeliveryLadder,
  type ReopenNotifier,
  stageGateLanes,
  startOnTask,
  walkLadder,
  rungsOf,
  type StartOnTaskPorts,
  type GateBoard,
  type GateTask,
  BoardError,
  BoardIndex,
  isOpenOnBoard,
  taskCategory,
  storedCategory,
  stillBuilding,
  ownerDelegation,
  BoardGateCheck,
  FindViews,
  BoardTurnCheck,
  FerretTasks,
  type GateCheckItem,
  type TranscriptEvent,
} from './lib/board/index.ts';
import type { ArchivedBoards } from './lib/board/archived.ts';
import { prOf } from './lib/board/task-pr.ts';
import { writeStamp } from './lib/board/working-index.ts';
import { ProveService } from './lib/work/prove-service.ts';
import { StackKeeper } from './lib/work/index.ts';
import { WorkService } from './lib/work/stage-service.ts';
import { specWiring } from './spec-wiring.ts';
import { githubWatchJob, type GithubWatch } from './lib/github/index.ts';
import {
  BoardSwitchService,
  FerretBoardResolver,
  FerretProjects,
  InferredLaneProposer,
  KeyedSerial,
  LaneSetService,
  SCRATCH_ROOTS,
  ProjectAdoption,
  expandProjectRoots,
  LaneProposalAcceptance,
} from './lib/lanes/index.ts';
import { prHistory } from '../contract/pr-selection.ts';

/** The state files and config this half reads, from the manifest's own declarations. */
export interface BoardDefs {
  readonly boards: StateFileDef<string, z.infer<typeof BoardFileSchema>>;
  readonly sweep: StateFileDef<string, SweepFile>;
  readonly answers: StateFileDef<string, AnswersFile>;
  readonly config: ConfigFileDef<BoardConfig>;
}

export interface BoardWiringNeeds {
  readonly kernel: KernelPorts;
  readonly asks: AsksApiV2;
  readonly ferrets: FerretsApi;
  readonly projects: () => import('@ferretry/plugin-projects/contract').ProjectsApi | undefined;
  /** Conversation, when it is on (optional `uses`, D2 #12): Board's messages, alerts and transcript reads go through it. */
  readonly conversation: () => ConversationApi | undefined;
  /** Decides `card.moving` inside every lane change's write, by any path: the first no wins. */
  readonly moving: NonNullable<import('./lib/board/index.ts').BoardServiceDependencies['moving']>;
  /** Publishes `board.card-moved` once a lane change landed. */
  readonly moved: NonNullable<import('./lib/board/index.ts').BoardServiceDependencies['moved']>;
  readonly product: string;
  readonly version: string;
  readonly defs: BoardDefs;
  /** Told after every board write that published `board.changed`: the planner is kicked to look again. */
  readonly onChanged?: () => void;
}

/** Everything the plugin assembles, so `index.ts` stays a table of what is provided. */
export interface BoardWorld {
  /** The board's topics: a topic's tree and to-do list, a split's move and the ranked decisions (Work wiring E7b). */
  readonly topics: TopicsService;
  readonly topicHooks: BoardTopics;
  readonly service: BoardService;
  readonly store: import('./lib/board/index.ts').BoardStore;
  /** Triage and stage moves of a Work task. */
  readonly work: WorkService;
  /** A Work task's spec, its yes and a change of mind (E3'). */
  readonly spec: ReturnType<typeof specWiring>['service'];
  /** What the end of a watch window does to a task (E14). */
  readonly prove: ProveService;
  /** The board's Find (pages, deltas, history) and its counts: what the app paints from. */
  readonly find: FindReader;
  readonly counts: CountsReader;
  /** What happened to tasks across a project or a topic, newest first (E20b). */
  readonly projectHistory: ProjectHistoryReader;
  /** Board's tasks as work, for Conversation's `search.sources`: `fy search` and `search_work` find them. */
  readonly workSource: BoardWorkSource;
  /** Starts the task index job (never waited for): once when the plugin starts, so marks left from before a restart are taken with no write and no search. */
  readonly kickSearchIndex: () => void;
  /** Stops the search index job's retry timer and waits for the job in flight, on shutdown. */
  readonly closeSearchIndex: () => Promise<void>;
  readonly lanes: LaneSetService;
  /** Asks' link from an ask to its task, and what a ferret's project is resolved from: what the project-needs read shares. */
  readonly askLinks: TaskAskLinks;
  readonly waiting: WaitingTasks;
  readonly laneFacts: {
    readonly ferrets: FerretsProjectFacts;
    readonly registry: UsedProjects;
    readonly probe: GitRepositoryProbe;
  };
  readonly switches: BoardSwitchService;
  readonly gates: GateItems;
  readonly obligations: TaskObligations;
  readonly focus: SqliteFerretFocus;
  readonly watch: GithubWatch;
  readonly sweep: BoardSweep;
  readonly start: (
    id: TaskId,
    caller: import('./lib/board/index.ts').BoardCaller,
    key?: string,
  ) => ReturnType<typeof startOnTask>;
  readonly proposalAcceptance: import('./lib/lanes/index.ts').LaneProposalAcceptance;
  readonly helpers: FerretsHelpers;
  readonly liveness: FerretsLiveness;
  readonly parents: FerretsParents;
  readonly watchEnabled: () => boolean;
  readonly gateReconcile: (signal?: AbortSignal) => Promise<void>;
  /** The owner's answer to an ask the board raised (a gate, a lane proposal): applied once by its answer id, however often it arrives. */
  readonly applyAnswer: (answer: ApplyingAnswer) => Promise<'applied' | { readonly refused: string }>;
  /** Reads the owner's answers after the durable cursor and applies each once; run at boot, on `asks.v2.answered` and in each sweep. */
  readonly drainAnswers: (signal?: AbortSignal) => Promise<void>;
  readonly sweepTick: (signal?: AbortSignal) => Promise<void>;
  /** What the board offers retention for the `task` kind (`Archivable`): `build` offers it to the kernel, and CORE-20's runner takes it from there. */
  readonly archivable: Archivable;
  /** `ferret.changed`: a ferret archive or removal archives its steps and drops its focus row; a revive gives back its open steps. */
  readonly ferretArchived: (payload: unknown) => Promise<number>;
  readonly lines: (ferret: string) => Promise<readonly SitrepLine[]>;
  readonly heldBy: (ferret: string) => Promise<readonly TaskView[]>;
  /** The lane set of every project that has a task (`BoardApi.laneSets`). */
  readonly laneSets: () => Promise<readonly LaneSet[]>;
  /** Every open orphaned task with every board's lanes, from one snapshot (`BoardApi.orphanedCards`). */
  readonly orphanedCards: () => Promise<OrphanedTasks>;
  /** The task a ferret works on with its lane set, when it is on this machine (`BoardApi.focusOf`). Not-found is `undefined`. */
  readonly focusCard: (ferret: string) => Promise<FocusTask | undefined>;
  /** `turn.ended` (Conversation): the turn-end check and the gate check, each failure said, never thrown. */
  readonly turnEnded: (ferret: string) => Promise<void>;
  /** `asks.v2.changed` (Asks): the tasks' asks are read again on the next derivation, not on every one. */
  readonly asksChanged: () => void;
  /** `ferret.started` (Ferrets): the started ferret's task (today's `SessionCards`). Never rejects. */
  readonly ferretStarted: (started: FerretStartedPayload) => Promise<void>;
}

/**
 * The machine a task is made on: the daemon's id from the kernel's read-only identity port {daemonId, daemonName}
 * (lead decisions DECISIONS-1 #1, D2 #13; today's `attachmentDaemonId`). GAP: that port is the kernel porter's and is
 * not on 5.0 yet, so until it merges this reads nothing — and a task is then refused ("the daemon identity is not
 * open yet") rather than stamped with a made-up id that a stored task would keep for good. Board stays in
 * `ports-pending.json` until it lands.
 */
export const machineIdOf = (kernel: KernelPorts): string | undefined => {
  const identity = (kernel as KernelPorts & { readonly identity?: { readonly daemonId?: unknown } }).identity;
  return typeof identity?.daemonId === 'string' && identity.daemonId !== '' ? identity.daemonId : undefined;
};

const KEPT_START_KEYS = 256;

/** The labels of the ferrets the daemon starts for itself (today's `ordinaryFerret`): no task is made for them. */
const DAEMON_WORKER_LABELS: ReadonlySet<string> = new Set(['ferretry-learning', 'ferretry-guide-builder']);

export const assemble = (needs: BoardWiringNeeds): BoardWorld => {
  const { kernel, asks, ferrets, defs } = needs;
  const machineId = (): string | undefined => machineIdOf(kernel);
  const diagnostics = { warn: (message: string): void => kernel.log.warn(message) };
  const clock = { now: (): string => kernel.clock.now() as string };
  const serial = new KeyedSerial();

  // ── state ─────────────────────────────────────────────────────────────────────────────────────────────────────
  // The cards live in `board.sqlite` on a worker, opened by the first call that needs it: boot reads no card.
  const cardsDb = lazyBoardDb({ workers: kernel.workers, clock: kernel.clock });
  kernel.lifecycle.onStop(async () => await cardsDb.close());
  const focus = new SqliteFerretFocus(cardsDb, ferrets, serial, diagnostics);
  const retention = new SqliteRetentionStore(cardsDb);
  const receipts = new SqliteRequestReceipts(cardsDb);
  const sweepMemory = new KernelSweepMemory(kernel.state, defs.sweep, diagnostics);

  // ── ferrets ───────────────────────────────────────────────────────────────────────────────────────────────────
  const parents = new FerretsParents(ferrets);
  const helpers = new FerretsHelpers(ferrets);
  const liveness = new FerretsLiveness(ferrets, focus, serial);

  // ── boards and lanes ──────────────────────────────────────────────────────────────────────────────────────────
  const files = new BoardFiles(kernel.state, defs.boards, serial);
  const stamps = new FerretProjectStamps();
  const facts = new FerretsProjectFacts(ferrets, stamps);
  const probe = new GitRepositoryProbe(kernel.spawn);
  const gitFacts = new GitProjectFacts(kernel.spawn, probe);
  const registry = new UsedProjects(needs.projects);
  const ferretProjects = new FerretProjects(facts, registry, probe, SCRATCH_ROOTS);
  // An archived project's board is read-only (Projects, "Archived"): the project record says so. The board, Work, the switch and the refiler all ask it.
  const archived: ArchivedBoards = async projectId => {
    const found = await needs.projects()?.find(projectId as unknown as ProjectId);
    return found?.archivedAt === undefined ? undefined : found.name;
  };
  const switches = new BoardSwitchService(new BoardSwitchFiles(files), clock, archived);

  // The lane service moves tasks through the board service, which reads the lane service: bound late.
  let board: BoardService | undefined;
  const boardService = (): BoardService => {
    if (board === undefined) throw new Error('the board service is not built yet');
    return board;
  };
  const lanes = new LaneSetService(
    new LaneSetFiles(files),
    registry,
    ferretProjects,
    new AsksLaneProposals(asks),
    {
      relocate: async (project, moves, by) => {
        await boardService().relocate(project, moves, undefined, by);
      },
    },
    parents,
    archived,
  );
  const store = new SqliteTaskStore({
    db: cardsDb,
    serial,
    diagnostics,
    machineId,
    now: clock.now,
    attached: topicAttached(asks),
    // The lane's category is stored with the card so a lane page reads it from an index (B4 re-reads it on a lane edit). A Work
    // card's comes from its stage alone: a damaged lane file never stops a write to one (a deadline fail among them).
    categoryOf: async task => await storedCategory(task, async project => await lanes.laneSet(project)),
  });
  const proposer = new InferredLaneProposer(lanes, gitFacts);
  const adoption = new ProjectAdoption({
    ferrets: facts,
    repositories: probe,
    registry,
    lanes,
    proposer,
    stamp: stamps,
    places: async () => {
      const config = kernel.config.file(defs.config);
      const roots = (config?.projectRoots ?? []).filter(root => !root.startsWith('~'));
      return {
        projectRoots: expandProjectRoots(roots, '/'),
        home: '/',
        scratchRoots: SCRATCH_ROOTS,
      };
    },
    serial,
  });
  const boards = new FerretBoardResolver(facts, ferretProjects, adoption);

  // ── talking to ferrets: through Conversation when it is on, held with a warning when it is off (messages.ts) ───
  const messages = new ConversationMessages(needs.conversation, ferrets, helpers, diagnostics);
  const reopen: ReopenNotifier = new ReopenDeliveryLadder(messages, diagnostics);
  const done: DoneNotifier = new DoneDeliveryLadder(messages, diagnostics);

  // ── the search index: a trigger only MARKS a written task; this job (never waited for) masks and indexes it ────
  // The job masks every field's whole text with the vault's SAVED-secrets redaction before it writes it, and a search reads that set's durable version.
  const taskSearch = new TaskSearch(cardsDb, {
    clock: kernel.clock,
    warn: message => diagnostics.warn(message),
    // read-scoped: none — the job opens each read itself and writes only text the vault already masked
    mask: kernel.redaction.saved ?? kernel.redaction,
  });

  // A write that landed starts the job, so the next search finds what was written (a search never waits for it).
  const indexed = (): void => taskSearch.kick();

  // ── the service ───────────────────────────────────────────────────────────────────────────────────────────────
  const answerLog = new KernelAnswerLog(kernel.state, defs.answers, diagnostics);
  const obligations = new AsksTaskObligations(asks, async () => await answerFeed.answered());
  const optIn = new AsksOptIn(asks).with({
    isOn: async project => await switches.isOn(project),
    nameOf: async project => (await lanes.project(project))?.name ?? project,
  });
  const homeOf = async (ferret: string): Promise<string> => {
    let current = ferret;
    for (let step = 0; step < 16; step += 1) {
      const parent = await parents.parentOf(current);
      if (parent === undefined) return current;
      current = parent;
    }
    return current;
  };
  // gates are told after every committed write of a task; bound late for the same reason as the lanes.
  let gateItems: GateItems | undefined;
  // the stack keeper writes through the service, so the service reaches it late (the merge gate asks it before it answers).
  let stackKeeper: StackKeeper | undefined;
  const askLinks = new TaskAskLinks(new AsksTaskAskReader(obligations, asks), diagnostics);
  const activity = new LivenessActivityDeriver({ sessions: liveness, clock });
  const names = new FerretsNames(ferrets);
  const service = new BoardService({
    store,
    lanes,
    parents,
    names,
    focus,
    reopen,
    done,
    activity,
    liveness,
    asks: askLinks,
    changes: {
      changed: async (_ferret: string, event: BoardChangedEvent) => {
        // The job is started first: a publication that fails must not leave a written task unindexed.
        indexed();
        kernel.events.publish(BoardChanged, event);
        needs.onChanged?.();
      },
    },
    clock,
    diagnostics,
    machineId,
    serial,
    adoption: { adopt: async (ferret, proposed) => await adoption.adopt(ferret, proposed) },
    helpers,
    optIn,
    // What the owner said to a ferret, read through Conversation (strict for a ferret's private choice, F-0001).
    ownerWords: new ConversationOwnerWords(needs.conversation),
    threads: new AsksThreads(asks),
    gates: { written: async id => await gateItems?.written(id) },
    moving: needs.moving,
    moved: needs.moved,
    archived,
    stack: { reconcile: async (id, index) => await stackKeeper?.reconcile(id, index) },
    schedulerOwns: () => kernel.config.file(defs.config)?.work.dispatch === 'on',
  });
  board = service;
  // Work (E2): triage and stage moves, over the same ports and the board service's own task write.
  const workPorts = {
    store,
    lanes,
    clock,
    names,
    machineId,
    helpers,
    serial,
    archived,
    valid: requireValidTask,
    actorOf: (caller: BoardCaller) => actorOf(caller, names),
  };
  // The spec (E3'): its three writes, the asks they raise and what the owner's answer to them comes to.
  const specs = specWiring({
    ports: workPorts,
    host: service,
    asks,
    projectName: async project => (await lanes.project(project))?.name ?? project,
  });
  // Work starting on a topic asks the topic's word once, whichever way the task got there (the spec path asks it itself).
  const work = new WorkService(workPorts, service, (task, caller) => specs.service.topicWord(task, caller));
  // E14: what a watch window's end does to a task (the loops plugin tells it through the board port).
  const prove = new ProveService(workPorts, service);

  // ── gates: the card's entry into a gate lane is an obligation Asks shows; answering it moves the task ─────────
  const gateTask = async (stored: Task, view?: TaskView): Promise<GateTask> => {
    const response = await service.card(stored.id);
    const name = (await lanes.project(stored.projectId))?.name;
    // What it is still building is read off its own neighbourhood, never the whole board.
    const around = await store.neighbourhood(stored.id);
    const index = new BoardIndex(around, machineId() ?? '');
    const found = await Promise.all(
      [...new Set(around.map(card => card.projectId))].map(
        async project => [project, await lanes.laneSet(project)] as const,
      ),
    );
    const laneSets = new Map(
      found.flatMap(([project, laneSet]) => (laneSet === null ? [] : [[project, laneSet] as const])),
    );
    return {
      task: stored,
      laneSet: response.laneSet,
      audience: await service.audienceOf(stored),
      blockedBy: (view ?? response.card).blockedBy,
      building: stillBuilding(stored, index, laneSets),
      ...(name === undefined ? {} : { projectName: name }),
    };
  };
  const gateBoard: GateBoard = {
    card: async id => {
      const stored = await store.get(id);
      return stored === undefined ? undefined : await gateTask(stored);
    },
    // One sweep and one snapshot for the whole board; every task is built from them (v4's one-sweep shape), with no
    // per-card derivation.
    cards: async () => {
      // The open board and what it reaches, read ONCE: the views and the stored tasks they were derived from.
      const { views, laneSets, cards } = await service.sweepBoard();
      return await gateTasksOf({
        views,
        cards,
        // The gates walk the open tasks: a closed task has no gate, and its stray ask is found by the asks it holds.
        only: cards.filter(task => isOpenOnBoard(taskCategory(task, laneSets), task.dropped !== null)),
        laneSets,
        machineId: machineId() ?? '',
        projectName: async project => (await lanes.project(project))?.name,
        audienceOf: async task => await service.audienceOf(task),
        blockedByOf: async task => (await service.card(task.id)).card.blockedBy,
      });
    },
    act: async (id, request, caller, expect, requestId) => {
      await service.act(id, request, caller, expect, requestId);
    },
    answered: async (caller, requestId) =>
      await receipts.requested(writeStamp(caller, requestId, null).caller, requestId),
    closeNothingToTry: async (id, expect, reason) => await service.closeWhereNothingToTry(id, expect, reason),
  };
  const gates = new GateItems({
    obligations,
    board: gateBoard,
    lanes: stageGateLanes,
    words: {
      told: async (task, message, key) => {
        await walkLadder(messages, diagnostics, rungsOf(task), message, key);
      },
    },
    homes: { of: homeOf },
    diagnostics,
    // A pass over the board gives the loop a turn between asks (bs-M).
    yieldToLoop: async () => await kernel.clock.sleep(milliseconds(0)),
  });
  gateItems = gates;

  // ── starting a ferret on a task ───────────────────────────────────────────────────────────────────────────────
  const stack = new StackKeeper({
    store,
    machineId: () => machineId() ?? '',
    act: async (id, request, requestId) => await service.act(id, request, { kind: 'daemon' }, undefined, requestId),
    diagnostics,
  });
  stackKeeper = stack;
  const startResults = new Map<string, import('../contract/index.ts').TaskStartResponse>();
  const startPorts: StartOnTaskPorts = {
    card: async id => await service.card(id),
    mergeTargetOf: async id => await stack.mergeTarget(id),
    folderOf: async task => {
      const project = ProjectIdSchema.safeParse(task.projectId);
      return project.success ? (await needs.projects()?.find(project.data))?.path : undefined;
    },
    live: async () => {
      const all = await ferrets.list();
      const out = new Map<string, TaskId | null>();
      for (const each of all)
        if (each.state !== 'stopped') out.set(each.id, (await focus.focusOf(each.id))?.id ?? null);
      return out;
    },
    // Ferrets has no `kill_failed` state: a pane that would not stop reads as stopped (GAP).
    stuck: async () => new Map(),
    exclusive: async (id, work) => await serial.run(`board:start:${id}`, work),
    start: async ({ card: task, folder, name, prompt }) => {
      // Only the owner reaches this (`startOnTask` refuses any other caller before the port is asked), so it is a person's start.
      const started = await ferrets.start({ folder, name, prompt, by: 'board' }, PERSON_ORIGIN);
      if (!started.ok) throw new TaskStartRefused(started.error.reason);
      const ferret = started.value;
      // The new ferret holds the task from the first turn: assigned as the owner's act, and its focus.
      await service.assignForOwner(
        task.id,
        ferret,
        ownerDelegation(task).held ?? { owner: task.owner, assignee: task.assignee },
      );
      await focus.setFocus(ferret, { id: task.id } as TaskRef, task.title, { anchor: true });
      return { ferret, status: 'started' as const };
    },
    recall: key => startResults.get(key),
    remember: (key, result) => {
      startResults.set(key, result);
      if (startResults.size > KEPT_START_KEYS) startResults.delete(startResults.keys().next().value as string);
    },
    stop: async (ferret, reason) => {
      kernel.log.warn(`stopping ferret ${ferret}: ${reason}`);
      await ferrets.stop(FerretIdSchema.parse(ferret), 'now');
    },
    bin: 'fy',
  };

  // ── the GitHub watch and the sweep ────────────────────────────────────────────────────────────────────────────
  let seed = kernel.clock.nowMs() % 2147483647 || 1;
  const random = (): number => {
    seed = (seed * 48271) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  const roster = async (): Promise<FerretRoster> => await liveness.roster();
  // ONE working-copies instance for the refile and the watcher, so a refile inside a tick reuses that tick's answers.
  const workingCopies = new GitSpawnCopies(kernel.spawn, kernel.clock);
  const watch = githubWatchJob({
    alerts: {
      mode: async ferret => await messages.mode(ferret),
      send: async (ferret, message) => {
        await messages.send(ferret, message, `board-alert-${kernel.ids.mint('alert')}`);
      },
      withheld: async (ferret, message) => await messages.withheld(ferret, message),
    },
    surface: {
      around: async id => await service.snapshotAround(id),
      note: async (task, text) => {
        await service.act(task, { action: 'note', text }, { kind: 'daemon' });
      },
      machineId,
    },
    roster,
    helpers,
    refiler: {
      archived,
      board: {
        snapshot: async scope => await service.snapshot(scope),
        act: async (id, request, caller) => await service.act(id, request, caller),
      },
      sessions: boards,
      lanes: {
        laneSet: async project => await lanes.laneSet(project),
        propose: async (project, ferret) => await proposer.propose(project, ferret),
      },
      projects: {
        projects: async () =>
          ((await needs.projects()?.list()) ?? []).map(project => ({
            id: project.id,
            name: project.name,
            path: project.path,
          })),
      },
      copies: workingCopies,
      clock,
      diagnostics,
    },
    watcher: {
      archived,
      board: {
        snapshot: async scope => await service.snapshot(scope),
        recordPullRequests: async (...parameters) => await service.recordPullRequests(...parameters),
        batch: async work => await service.githubBatch(work),
        act: async (id, request, caller) => await service.act(id, request, caller),
      },
      gh: new GhSpawnRunner(kernel.spawn, kernel.clock),
      copies: workingCopies,
      sessions: {
        cwdOf: async ferret => {
          const id = FerretIdSchema.safeParse(ferret);
          return id.success ? ((await ferrets.get(id.data))?.folder ?? null) : null;
        },
      },
      projects: {
        projects: async () =>
          ((await needs.projects()?.list()) ?? []).map(project => ({
            id: project.id,
            name: project.name,
            path: project.path,
          })),
      },
      transcripts: messages,
      version: needs.version,
    },
    clock: { now: clock.now, random, yieldToLoop: async () => await kernel.clock.sleep(milliseconds(0)) },
    diagnostics,
  });

  const sweep = new BoardSweep({
    board: service,
    sessions: liveness,
    guard: liveness,
    stack,
    memory: sweepMemory,
    nudges: {
      send: async (ferret, message) => {
        await watch.alerts.send(ferret, message);
      },
    },
    clock,
    diagnostics,
  });

  // ── the turn-end checks (Conversation's `turn.ended`; today's fyd.ts:10727-10783) ─────────────────────────────
  const tailEvents = async (ferret: string, limit: number): Promise<readonly TranscriptEvent[]> => {
    const read = await messages.tail(ferret, limit);
    return read.kind === 'read' ? read.events : [];
  };
  const boardOn = async (ferret: string): Promise<boolean> => await switches.isOn(await lanes.projectOf(ferret));
  const readable = async (): Promise<boolean> => needs.conversation() !== undefined;
  const checkSend = async (ferret: string, sendId: string, message: string): Promise<void> => {
    await messages.send(ferret, message, sendId);
  };
  const turnCheck = new BoardTurnCheck(
    {
      readable,
      boardOn,
      tail: tailEvents,
      focus: {
        focusOf: async ferret => await focus.focusOf(ferret),
        skipOf: async ferret => await focus.skipOf(ferret),
      },
      card: async ref => await service.card(ref.id),
      send: checkSend,
      // GAP: Conversation offers no journal write, so the nudge is logged, not journalled on the ferret.
      record: async (ferret, seen) => kernel.log.info(`board check nudged ${ferret} after: ${seen.join(', ')}`),
      now: () => kernel.clock.nowMs(),
    },
    'fy',
  );
  const gateCheck = new BoardGateCheck(
    {
      readable,
      boardOn,
      tail: tailEvents,
      // An ask a ferret raised about a task names it in `about`; the daemon's own asks about a task are its gates.
      open: async ferret =>
        (await allRows(asks, { in: `ferret:${FerretIdSchema.parse(ferret)}`, state: ['open'] })).map(
          (ask): GateCheckItem => ({
            id: ask.id,
            raisedBy: ask.raisedBy,
            card: null,
            waitingSince: ask.at,
            notice: ask.type === 'notice',
            gateOf: ask.raisedBy === 'daemon' && ask.about.kind === 'task' ? [ask.about.ref] : [],
          }),
        ),
      card: async ref => await service.card(ref.id),
      send: checkSend,
      record: async (ferret, items) => kernel.log.info(`board gate check told ${ferret} about ${items.join(', ')}`),
    },
    'fy',
  );
  const turnEnded = async (ferret: string): Promise<void> => {
    for (const [name, check] of [
      ['turn', turnCheck],
      ['gate', gateCheck],
    ] as const)
      await check
        .check(ferret)
        .catch((error: unknown) => diagnostics.warn(`the board ${name} check of ${ferret} failed: ${String(error)}`));
  };

  // ── a started ferret's task (Ferrets' `ferret.started`; today's SessionCards) ───────────────────────────────
  const ferretTasks = new FerretTasks({
    board: service,
    lanes,
    starts: {
      projectForStart: async start =>
        await ferretProjects.projectForStart({
          folder: start.cwd,
          ...(start.parent === undefined ? {} : { parent: start.parent }),
        }),
    },
    switches,
    proposer,
    adoption,
    projects: { nameOf: async project => (await lanes.project(project))?.name ?? project },
    focus,
    diagnostics,
    bin: 'fy',
  });
  const ferretStarted = async (started: FerretStartedPayload): Promise<void> => {
    // The board's own start assigned its task already; a daemon worker (a learning miner, a guide builder) is not work
    // on a board. GAP: a warden's lineage is not in the payload, so a warden's helper is not told apart.
    if (started.by === 'board' || (started.label !== undefined && DAEMON_WORKER_LABELS.has(started.label))) return;
    try {
      if (started.card !== undefined) {
        // `--task`: handed over, or the ferret is stopped with the reason (today refused it before the launch; the
        // observe hook runs once the record is written, so the stop comes just after).
        const stop = async (reason: string): Promise<void> => {
          diagnostics.warn(`stopping ${started.ferret}: ${reason}`);
          await ferrets.stop(started.ferret, 'now', reason);
        };
        const handed = await ferretTasks.startOn(started.parent, started.card as TaskId);
        if (handed.delegation === undefined)
          return await stop(handed.refusal ?? `task ${started.card} cannot be handed over`);
        await ferretTasks.takeOver(handed.delegation, started.ferret, stop);
        return;
      }
      if (started.brief === undefined) return;
      const opened = await ferretTasks.open({
        ferret: started.ferret,
        name: started.name,
        brief: started.brief,
        parent: started.parent,
        ...(started.by === 'pack' ? { viaPack: true as const } : {}),
      });
      for (const note of opened.notes) kernel.log.info(`${started.ferret}: ${note}`);
    } catch (error) {
      diagnostics.warn(`the task of ${started.ferret} could not be made: ${String(error)}`);
    }
  };

  /**
   * Asks calls this BEFORE it records the answer (#1552: the task moves first): a refusal leaves the ask open and is the
   * sentence the owner is told. A replay finds the task gone from that gate and moves nothing.
   */
  const proposalAcceptance = new LaneProposalAcceptance(lanes);
  type Applied = 'applied' | { readonly refused: string; readonly kind: 'gone' | 'transient' | 'final' };
  const refusal = (refused: string, kind: 'gone' | 'transient' | 'final'): Applied => ({ refused, kind });
  /** `committed`: Asks has recorded the answer (the feed); the apply hook runs BEFORE it does, and a spec's agenda writes nothing then. */
  const applyDetailed = async (answer: ApplyingAnswer, committed: boolean): Promise<Applied> => {
    const entry = entryOfKey(answer.raiseKey ?? '');
    // The board applies only answers to asks in its own key namespace.
    if (!isBoardKey(answer.raiseKey ?? ''))
      return refusal('that question is not one the board raised, so nothing was moved', 'final');
    // A spec's yes or a topic's word (E3'): its own entries, answered by its own service.
    const specAnswer = await specs.apply(entry, answer, committed);
    if (specAnswer !== undefined) return specAnswer;
    // A lane proposal's Accept (a daemon ask whose key names the project and version), once per answer id.
    if (parseGateReference(entry) === undefined) return await proposalAcceptance.applyAnswer(entry, answer);
    // Any other act of the owner (a dismissal, a done, an approve) is not an answer to a gate: nothing to apply.
    if (!isGateEffect(answer.answer.effect)) return 'applied';
    const shaped = await gateAnswerOf(asks, answer);
    if (shaped === undefined) return refusal('that question can no longer be read, so nothing was moved', 'final');
    const outcome = await gates.answer(shaped);
    // An answer to a `card` entry that is not a gate's moved nothing: it is refused, so Asks keeps the ask open.
    if (!outcome.handled) return refusal('that question is not a task’s gate, so nothing was moved', 'final');
    if ('applied' in outcome) return 'applied';
    // A refusal that may clear by itself (the store failed) is transient: the feed retries it, within a bound. A task that
    // moved on is nothing left to do; any other refusal is the board's own verdict and is final.
    return refusal(
      outcome.refused.message,
      outcome.refused.retry === true ? 'transient' : outcome.refused.code === 'moved-on' ? 'gone' : 'final',
    );
  };
  /** The apply hook: Asks keeps the ask open on any refusal, so the owner can answer again. */
  const applyAnswer = async (answer: ApplyingAnswer): Promise<'applied' | { readonly refused: string }> => {
    const outcome = await applyDetailed(answer, false);
    return outcome === 'applied' ? 'applied' : { refused: outcome.refused };
  };
  /** The answers feed: the answer is already committed, so what happens next is about the CURSOR, not the ask. */
  const applyFromFeed = async (answer: ApplyingAnswer): Promise<FeedOutcome> => {
    // A throw is an unknown outcome (the write may have committed): the feed counts it and tries the answer again, which finds
    // its first write by the answer id.
    const outcome = await applyDetailed(answer, true).catch(
      (error: unknown): Applied => refusal(`the board could not tell whether it wrote: ${String(error)}`, 'transient'),
    );
    if (outcome === 'applied') return 'applied';
    if (outcome.kind === 'gone') return 'gone';
    return { refused: outcome.refused, retry: outcome.kind === 'transient' };
  };

  // The answers feed: the apply hook above is the fast path, this is the truth (an answer committed while the board was off is owed).
  const answerFeed: AnswerFeed = new AnswerFeed(
    asks,
    answerLog,
    applyFromFeed,
    async answer => {
      // Now that it is recorded (and Asks' turn is over), the task's asks follow the task.
      askLinks.invalidate();
      await gates.recorded(entryOfKey(answer.raiseKey ?? ''));
    },
    diagnostics,
    () => kernel.clock.nowMs(),
    // The board gave up on the owner's answer: a gate asks them again (a lane proposal is asked from the Board).
    async answer => {
      await gates.askAgain(entryOfKey(answer.raiseKey ?? ''));
    },
  );

  /**
   * A drain that fails (an answer the board could not write yet) never takes the other work with it: the failure is
   * said once and the gate sweep and the backfill still run; the next drain tries that answer again, within its bound.
   * An abort is the job's own stop and still ends it.
   */
  const drainWithoutHalting = async (signal?: AbortSignal): Promise<void> => {
    try {
      await answerFeed.drain(signal);
    } catch (error) {
      signal?.throwIfAborted();
      diagnostics.warn(String(error instanceof Error ? error.message : error));
    }
  };

  const heldBy = async (ferret: string): Promise<readonly TaskView[]> =>
    (await service.board(BoardQuerySchema.parse({ ferret, state: 'open', limit: 100 }))).cards;

  // ── the Find: pages, deltas and counts, each bounded by a page and never the board whole (B3) ───────────────────
  const findViews = new FindViews(
    { store, machineId, activity, asks: askLinks, parents, clock },
    async projects => await service.laneSetsFor(projects),
  );
  const find = new FindReader({
    store,
    laneSetOf: async project => (await service.laneSetsFor([project])).get(project) ?? null,
    viewsOf: async tasks => await findViews.viewsOf(tasks),
  });
  const counts = new CountsReader({
    store,
    header: async query => {
      const read = await service.board(query);
      return { counts: read.counts, quarantined: read.quarantined };
    },
    projects: async () => (await lanes.projects()).map(project => project.id),
    nowMs: () => kernel.clock.nowMs(),
  });

  return {
    topics: assembleTopics({
      asks,
      db: cardsDb,
      store,
      lanes,
      names: new FerretsNames(ferrets),
      changed: event => kernel.events.publish(BoardChanged, event),
      clock,
      machineId,
      diagnostics,
    }),
    topicHooks: topicsWiring(cardsDb, store),
    service,
    store,
    work,
    spec: specs.service,
    prove,
    find,
    counts,
    projectHistory: new ProjectHistoryReader({
      read: (scope, after, limit) => readProjectHistory(cardsDb, scope, after, limit),
    }),
    kickSearchIndex: indexed,
    closeSearchIndex: async () => await taskSearch.close(),
    workSource: new BoardWorkSource(service, {
      settled: async () => await taskSearch.settled(),
      find: async request => await taskSearch.find(request),
      excerpts: async (ids, q, deadline) => await taskSearch.excerpts(ids, q, deadline),
      laneSets: async projects => await service.laneSetsFor(projects as readonly BoardProjectId[]),
    }),
    lanes,
    askLinks,
    waiting: new WaitingTasks(cardsDb, () => kernel.clock.nowMs()),
    laneFacts: { ferrets: facts, registry, probe },
    switches,
    gates,
    obligations,
    focus,
    watch,
    sweep,
    start: async (id, caller, key) => await startOnTask(startPorts, id, caller, key),
    proposalAcceptance,
    helpers,
    liveness,
    parents,
    watchEnabled: () => kernel.config.file(defs.config)?.github.watch ?? true,
    gateReconcile: async signal => {
      await drainWithoutHalting(signal);
      await gates.backfill(signal);
    },
    applyAnswer,
    drainAnswers: async signal => await drainWithoutHalting(signal),
    archivable: kickingAfterArchive(
      boardTaskArchivable(retention, () => kernel.clock.now() as string),
      indexed,
    ),
    // A ferret's archive takes its open steps out of the board the clash queue reads (and a revive gives them back): it settles the queue.
    ferretArchived: settlingSteps(
      archiveStepsOnFerretArchive({ store: retention, now: () => kernel.clock.now() as string }),
      {
        settle: async () => {
          await service.settleAfterWrite();
          indexed();
        },
      },
    ),
    sweepTick: async signal => {
      await sweep.tick(signal);
      await drainWithoutHalting(signal);
      await gates.sweep(signal);
    },
    lines: async ferret => {
      const held = await heldBy(ferret);
      if (held.length === 0) return [];
      const laneSets = await service.laneSetsFor(held.map(task => task.projectId));
      return held.map(task => {
        const lane = laneSets.get(task.projectId)?.lanes.find(candidate => candidate.id === task.laneId)?.name;
        const pr = prOf(prHistory(task));
        return {
          kind: 'card' as const,
          text: `${task.title}${task.progress?.now ? `: ${task.progress.now}` : ''}`,
          ref: `&${task.id}`,
          ...(lane === undefined ? {} : { lane }),
          ...(pr === undefined ? {} : { pr }),
        };
      });
    },
    heldBy,
    // The lanes of every board there is (the registered projects and Unfiled); no task is read.
    laneSets: async () => [
      ...(
        await service.laneSetsFor([
          UNFILED_PROJECT_ID,
          ...((await needs.projects()?.list()) ?? []).map(project => project.id as BoardProjectId),
        ])
      ).values(),
    ],
    orphanedCards: async () => {
      const { views, laneSets } = await service.orphanedCards();
      return { cards: views, laneSets: [...laneSets.values()] };
    },
    focusCard: async ferret => {
      const ref = await focus.focusOf(ferret);
      if (ref === null) return undefined;
      // A task of another machine is not answered here: its id means nothing in this store (today's guard).
      if (ref.machineId !== undefined && ref.machineId !== machineId()) return undefined;
      try {
        return await service.card(ref.id);
      } catch (error) {
        if (error instanceof BoardError && error.code === 'not-found') return undefined;
        throw error;
      }
    },
    turnEnded,
    asksChanged: () => {
      askLinks.invalidate();
    },
    ferretStarted,
  };
};
