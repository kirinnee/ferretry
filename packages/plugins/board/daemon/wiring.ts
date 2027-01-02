import type { ApplyingAnswer, AskSourceV2, AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import {
  FerretIdSchema,
  type FerretsApi,
  type StartDecideInput,
  type SitrepLine,
} from '@ferretry/core-ferrets/contract';
import { ferretLife, type FerretLife } from './ferret-tasks-wiring.ts';
import { LoopNowBoard } from './lib/work/loop-now.ts';
import { markLoop, sayLoopsStand } from './lib/work/loop-stands.ts';
import { type ProjectId, resolvedHome } from '@ferretry/plugin-projects/contract';
import type { RuntimesApi } from '@ferretry/plugin-runtimes/contract';
import type { ConversationApi } from '@ferretry/plugin-conversation/contract';
import type { Archivable, ConfigFileDef, HookDecision, KernelPorts, StateFileDef } from '@ferretry/kernel/contract';
import {
  type AskRef,
  type BoardChangedEvent,
  type BoardConfig,
  type BoardProjectId,
  type BoardFileSchema,
  BoardChanged,
  formatTaskRef,
  type Task,
  type TaskId,
  type TaskView,
  type RoundRolesSource,
  type TaskCourse,
  type FocusTask,
  type OrphanedTasks,
  BoardQuerySchema,
  DEFAULT_PULL_TIMES,
  type SweepFile,
  type AnswersFile,
  type HeldLinesFile,
  type LeadNewsFile,
  type PullsFile,
  type PullNoticesFile,
} from '../contract/index.ts';
import { deadlineIn, milliseconds } from '@ferretry/std';
import type { z } from 'zod';
import { entryOfKey, AsksTaskAskReader, AsksOptIn, AsksThreads, isBoardKey } from './adapters/asks.ts';
import { AnswerFeed, type FeedOutcome } from './adapters/answer-feed.ts';
import { assembleTopics, type BoardTopics, namedTopics, topicAttached, topicsWiring } from './topics-wiring.ts';
import type { TopicsService } from './lib/work/topics-service.ts';
import { KernelAnswerLog } from './adapters/store/answer-log.ts';
import { KernelLoopDecisions } from './adapters/store/loop-decisions.ts';
import { KernelReviewMarks } from './adapters/store/review-marks.ts';
import type { DefaultOnFile } from '../contract/default-on-file.ts';
import type { LoopsFile } from '../contract/loops-file.ts';
import type { ReviewsFile } from '../contract/reviews-file.ts';
import { FerretsHelpers, FerretsLiveness, FerretsNames, FerretsParents } from './adapters/ferrets.ts';
import { GhSpawnRunner, GitSpawnCopies } from './adapters/github.ts';
import {
  BoardFiles,
  BoardSwitchFiles,
  DefaultOnSince,
  FerretProjectStamps,
  FerretsProjectFacts,
  GitRepositoryProbe,
  SureRepositoryProbe,
  UsedProjects,
} from './adapters/projects/index.ts';
import { ConversationMessages } from './adapters/messages.ts';
import { ScheduledFerrets } from './adapters/scheduled-ferrets.ts';
import { ownersStop, startRefusal } from './adapters/may-start.ts';
import { ConversationOwnerWords } from './adapters/owner-words.ts';
import { BoardWorkSource } from './adapters/work-source.ts';
import { readFerretTaskIds } from './adapters/store/ferret-task-ids.ts';
import { SqliteFerretFocus } from './adapters/store/focus-store.ts';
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
import { StoryLines } from './adapters/store/story-lines.ts';
import { UnreadTasks } from './adapters/store/unread-tasks.ts';
import { WaitingTasks } from './adapters/store/waiting-tasks.ts';
import { CountsReader, FindReader, ProjectHistoryReader } from './find/index.ts';
import { readProjectHistory } from './adapters/store/project-history.ts';
import { KernelSweepMemory } from './adapters/store/sweep-memory.ts';
import {
  actorOf,
  ancestorsOf,
  hearerOf,
  BoardService,
  effectiveAssignee,
  HeldReady,
  withDefaultVisibility,
  type BoardCaller,
  BoardSweep,
  requireValidTask,
  TaskAskLinks,
  LivenessActivityDeriver,
  type startOnTask,
  BoardError,
  FindViews,
  BoardTurnCheck,
  FerretTasks,
  type TranscriptEvent,
  type AlertAbout,
} from './lib/board/index.ts';
import { type ArchivedBoards, isArchivedBoard } from './lib/board/archived.ts';
import { admitNamedTask } from './lib/board/start-hooks.ts';
import { sitrepLines } from './lib/board/sitrep-lines.ts';
import { readCourse } from './lib/work/course.ts';
import { RoundRuns } from './lib/work/round-runs.ts';
import { WorkOutcomes } from './lib/work/work-outcomes.ts';
import { StackKeeper } from './lib/work/index.ts';
import { waitingOn } from './lib/work/dependencies.ts';
import { WorkService } from './lib/work/stage-service.ts';
import { AnswerService } from './lib/work/answer-service.ts';
import { DroppedAsks } from './adapters/dropped-asks.ts';
import { isNotShownEntry } from './adapters/not-shown-asks.ts';
import { notShownWiring } from './not-shown-wiring.ts';
import { backSentence } from './lib/work/bring-back.ts';
import { isLineEntry } from './lib/work/line-word.ts';
import { isPullNoticeEntry } from './adapters/pull-notices-asks.ts';
import { type DayLimitWiring, dayLimitWiring } from './day-limit-wiring.ts';
import { type LeadLinesWiring, leadLinesWiring } from './lead-lines-wiring.ts';
import { type LeadNewsWiring, leadNewsWiring } from './lead-news-wiring.ts';
import { helperLeftLine, partFreeLine } from './lib/lead-news/words.ts';
import { type PullsWiring, pullsWiring } from './pulls-wiring.ts';
import type { Notices } from './lib/notices/service.ts';
import { noticesWiring } from './notices-wiring.ts';
import { specWiring } from './spec-wiring.ts';
import { designStoreOf, designWiring } from './design-wiring.ts';
import { startWiring } from './start-wiring.ts';
import { nobodyLeads, yesStarts } from './yes-starts.ts';
import { yesWakes } from './lib/work/line-rule.ts';
import { writeStamp } from './lib/board/working-index.ts';
import { stoppedLead } from './adapters/stopped-lead.ts';
import { reviewStandingOf } from './lib/work/review-marks.ts';
import { unseenRead } from './lib/work/unseen.ts';
import { type AskFirst, askFirstWiring } from './ask-first-wiring.ts';
import { builtFirstWiring } from './built-first-wiring.ts';
import { type BoardAsks, boardDoor } from './board-door.ts';
import { OldItems } from './adapters/old-items.ts';
import { roadWiring } from './one-road-wiring.ts';
import { othersWords } from './others-words.ts';
import { unreadWiring } from './unread-wiring.ts';
import { outgrownWiring } from './outgrown-wiring.ts';
import { changeOf, unreviewedWiring } from './unreviewed-wiring.ts';
import { githubWatchJob, type GithubWatch } from './lib/github/index.ts';
import { followingAsks } from './lib/board/merge/follow-asks.ts';
import type { TaskMerges } from './lib/board/merge/service.ts';
import { mergeWiring } from './merge-wiring.ts';
import {
  BoardSwitchService,
  FerretBoardResolver,
  FerretProjects,
  KeptRepositories,
  KeyedSerial,
  ProjectBoardService,
  SCRATCH_ROOTS,
  ProjectAdoption,
  expandProjectRoots,
} from './lib/projects/index.ts';

/** The longest a new task waits for the look at the open ones like it; then it is made as if nobody had looked. */
const ALIKE_BUDGET_MS = 250;

/** The state files and config this half reads, from the manifest's own declarations. */
export interface BoardDefs {
  readonly boards: StateFileDef<string, z.infer<typeof BoardFileSchema>>;
  readonly defaultOn: StateFileDef<string, DefaultOnFile>;
  readonly sweep: StateFileDef<string, SweepFile>;
  readonly answers: StateFileDef<string, AnswersFile>;
  readonly heldLines: StateFileDef<string, HeldLinesFile>;
  readonly leadNews: StateFileDef<string, LeadNewsFile>;
  readonly pulls: StateFileDef<string, PullsFile>;
  readonly pullNotices: StateFileDef<string, PullNoticesFile>;
  readonly reviews: StateFileDef<string, ReviewsFile>;
  readonly loops: StateFileDef<string, LoopsFile>;
  readonly config: ConfigFileDef<BoardConfig>;
}

export interface BoardWiringNeeds {
  readonly kernel: KernelPorts;
  readonly asks: AsksApiV2;
  /** What other plugins add to a task (core Asks); absent in a world with no plugins. */
  readonly places?: import('./places.ts').BoardPlaces;
  readonly ferrets: FerretsApi;
  readonly projects: () => import('@ferretry/plugin-projects/contract').ProjectsApi | undefined;
  /** Conversation, when it is on (optional `uses`, D2 #12): Board's messages, alerts and transcript reads go through it. */
  readonly conversation: () => ConversationApi | undefined;
  /** Runtimes, while it is on: the name of the runtime a start takes. */
  readonly runtimes?: () => Pick<RuntimesApi, 'default' | 'catalog'> | undefined;
  /** Decides `card.moving` inside every lane change's write, by any path: the first no wins. */
  readonly moving: NonNullable<import('./lib/board/index.ts').BoardServiceDependencies['moving']>;
  /** Publishes `board.card-moved` once a lane change landed. */
  readonly moved: NonNullable<import('./lib/board/index.ts').BoardServiceDependencies['moved']>;
  readonly product: string;
  /** Whoever runs the rounds (Loops); empty while it is off. */
  readonly roundRoles: () => readonly RoundRolesSource[];
  /** Whoever takes part in a task beside its own ferret (`board.course`); empty: nobody. */
  readonly course: () => readonly TaskCourse[];
  readonly defs: BoardDefs;
  /** Whether work is on for a ferret (`work-mode`); absent, on. */
  readonly workOn?: (ferret: string) => Promise<boolean>;
  /** Told after every board write that published `board.changed`: the planner is kicked to look again. */
  readonly onChanged?: () => void;
  /** The IANA zone the owner's day is read in. */
  readonly zone: string;
  /** Whether rounds are in use (Loops is on): a make spec the rounds cannot read is then refused when it is written. Absent: off. */
  readonly rounds?: import('./lib/work/spec-service.ts').SpecRounds;
}

/** Everything the plugin assembles, so `index.ts` stays a table of what is provided. */
export interface BoardWorld {
  /** Where each task's loop is, as Loops told it: the words of the line "now" on a card. */
  readonly loopNow: LoopNowBoard;
  /** Writes a task's row again so a card is read afresh. */
  readonly relane: (task: string) => Promise<void>;
  /** The board's topics: a topic's tree and to-do list, a split's move and the ranked decisions (Work wiring E7b). */
  readonly topics: TopicsService;
  readonly topicHooks: BoardTopics;
  readonly service: BoardService;
  readonly store: import('./lib/board/index.ts').BoardStore;
  readonly ferretTaskIds: (ferret: string) => Promise<readonly string[]>;
  /** Triage and stage moves of a Work task. */
  readonly work: WorkService;
  readonly answers: AnswerService;
  /** A Work task's spec, its yes and a change of mind (E3'). */
  readonly spec: ReturnType<typeof specWiring>['service'];
  /** What a Discovery can put out: a task's design, its versions and its yes. */
  readonly designs: ReturnType<typeof designWiring>['service'];
  readonly designComments: ReturnType<typeof designWiring>['comments'];
  /** What the owner decided while a task's ferret was stopped. */
  readonly leadLines: Pick<LeadLinesWiring, 'look'>;
  readonly leadNews: LeadNewsWiring;
  readonly pulls: PullsWiring;
  readonly notices: Notices;
  /** What Loops has to say about a ferret's work. */
  readonly othersWords: ReturnType<typeof othersWords>;
  readonly dayLimit: DayLimitWiring;
  /** What the end of a watch window (E14) and of a round run does to a task. */
  readonly outcomes: WorkOutcomes;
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
  /** The boards there are: which one a ferret works on, each project's repo order and name. */
  readonly projectBoards: ProjectBoardService;
  /** The project a ferret works in, for a reader that asks often. */
  readonly ferretProject: (ferret: string) => Promise<BoardProjectId>;
  /** Asks' link from an ask to its task, and what a ferret's project is resolved from: what the project-needs read shares. */
  readonly askLinks: TaskAskLinks;
  readonly waiting: WaitingTasks;
  readonly projectFacts: {
    readonly ferrets: FerretsProjectFacts;
    readonly registry: UsedProjects;
    readonly probe: GitRepositoryProbe;
  };
  readonly switches: BoardSwitchService;
  readonly focus: SqliteFerretFocus;
  readonly watch: GithubWatch;
  readonly sweep: BoardSweep;
  readonly start: (
    id: TaskId,
    caller: import('./lib/board/index.ts').BoardCaller,
    key?: string,
  ) => ReturnType<typeof startOnTask>;
  /** What such a start would meet now: who has the task, or that nobody does. */
  readonly startState: ReturnType<typeof startWiring>['startState'];
  readonly helpers: FerretsHelpers;
  readonly liveness: FerretsLiveness;
  readonly parents: FerretsParents;
  readonly watchEnabled: () => boolean;
  /** The owner's answer to an ask the board raised (a spec's yes, a topic's word): applied once by its answer id, however often it arrives. */
  readonly applyAnswer: (answer: ApplyingAnswer) => Promise<'applied' | { readonly refused: string }>;
  /** The answers of the question under a raise key that take the owner's words along. */
  readonly wordsWith: (raiseKey: string) => readonly string[];
  /** An answer to a question that was taken back a moment before, because the task's lead said yes itself. */
  readonly lateAnswer: NonNullable<AskSourceV2['late']>;
  /** Reads the owner's answers after the durable cursor and applies each once; run at boot, on `asks.v2.answered` and in each sweep. */
  readonly drainAnswers: (signal?: AbortSignal) => Promise<void>;
  /** Once after a start: a task whose loop stands still (Loops is off), or goes on again, says so, and its holder is told. */
  readonly loopsStand: () => Promise<void>;
  /** Two tasks about one thing become one, and can be parted again (`lib/board/merge/`). */
  readonly merges: TaskMerges;
  /** Once after a start: a question about a plan or a design whose task was dropped is taken back, and the lines of a join that a stop kept back are said. */
  readonly droppedAsks: () => Promise<void>;
  readonly sweepTick: (signal?: AbortSignal) => Promise<void>;
  /** What the board offers retention for the `task` kind (`Archivable`): `build` offers it to the kernel, and CORE-20's runner takes it from there. */
  readonly archivable: Archivable;
  /** `ferret.changed`: a ferret archive or removal archives its steps and drops its focus row; a revive gives back its open steps. */
  readonly ferretArchived: (payload: unknown) => Promise<number>;
  readonly lines: (ferret: string) => Promise<readonly SitrepLine[]>;
  readonly heldBy: (ferret: string) => Promise<readonly TaskView[]>;
  /** Every open orphaned task, from one snapshot (`BoardApi.orphanedCards`). */
  readonly orphanedCards: () => Promise<OrphanedTasks>;
  /** The task a ferret works on, when it is on this machine (`BoardApi.focusOf`). Not-found is `undefined`. */
  readonly focusCard: (ferret: string) => Promise<FocusTask | undefined>;
  /** `turn.ended` (Conversation): the turn-end check, its failure said, never thrown. */
  readonly turnEnded: (ferret: string) => Promise<void>;
  /** A ferret stopped: a question it broke off on comes back into sight. */
  readonly ferretStopped: (ferret: string) => Promise<void>;
  /** `asks.v2.changed` (Asks): the tasks' asks are read again on the next derivation, not on every one; a topic's own word answers the question about it. */
  readonly asksChanged: (ask?: string) => Promise<void>;
  /** `start.decide` (Ferrets), awaited BEFORE any launch: a start naming a task is refused here when it cannot be handed over. */
  readonly startDecide: (input: StartDecideInput) => Promise<HookDecision>;
  /** The task of a wish before the work on it: what a ferret hears beside a message and before it hands work over, and the one command. */
  readonly askFirst: AskFirst;
  /** `ferret.started` (Ferrets): the started ferret's task (today's `SessionCards`). Never rejects. */
  readonly ferretStarted: FerretLife['ferretStarted'];
  /** `ferret.done` (Ferrets): the done is recorded on the ferret's task. Never rejects. */
  readonly ferretDone: FerretLife['ferretDone'];
  /** The dones the Board missed before this start: whoever gives a task away waits for the first look. */
  readonly missed: FerretLife['missed'];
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

export const assemble = (needs: BoardWiringNeeds): BoardWorld => {
  const { kernel, ferrets, defs } = needs;
  // Without any way to raise something: that is the one door's alone (`board-door.ts`).
  const asks: BoardAsks = needs.asks;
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
  const unreadTasks = new UnreadTasks(cardsDb);
  const storyLines = new StoryLines(cardsDb);
  const sweepMemory = new KernelSweepMemory(kernel.state, defs.sweep, diagnostics);

  // ── ferrets ───────────────────────────────────────────────────────────────────────────────────────────────────
  const parents = new FerretsParents(ferrets);
  const helpers = new FerretsHelpers(ferrets);
  const liveness = new FerretsLiveness(ferrets, focus, serial);

  // ── boards and projects ──────────────────────────────────────────────────────────────────────────────────────────
  const files = new BoardFiles(kernel.state, defs.boards, serial);
  const stamps = new FerretProjectStamps();
  const facts = new FerretsProjectFacts(ferrets, stamps);
  const probe = new GitRepositoryProbe(kernel.spawn);
  const registry = new UsedProjects(needs.projects);
  const ferretProjects = new FerretProjects(facts, registry, probe, SCRATCH_ROOTS, () => resolvedHome(kernel.paths));
  // The same rule for a reader that asks for many ferrets at a time (Asks, whose ferrets share a project): Git is asked about a folder once a minute.
  // Rights hang on this answer, so a Git that cannot say gives none and it rejects; it is never the folder's path instead.
  const oftenAsked = new FerretProjects(
    facts,
    registry,
    new KeptRepositories(new SureRepositoryProbe(kernel.spawn, kernel.paths), () =>
      Math.floor(kernel.clock.nowMs() / 60_000),
    ),
    SCRATCH_ROOTS,
    () => resolvedHome(kernel.paths),
  );
  // An archived project's board is read-only (Projects, "Archived"): the project record says so. The board, Work, the switch and the refiler all ask it.
  const archived: ArchivedBoards = async projectId => {
    const found = await needs.projects()?.find(projectId as unknown as ProjectId);
    return found?.archivedAt === undefined ? undefined : found.name;
  };
  // Since when boards are on by default: written down by this start if none did before it, so a ferret that already runs is told apart.
  const defaultOn = new DefaultOnSince(kernel.state, defs.defaultOn, clock, diagnostics);
  void defaultOn.since();
  const switches = new BoardSwitchService(new BoardSwitchFiles(files), clock, archived, defaultOn);

  const projectBoards = new ProjectBoardService(registry, ferretProjects);
  // Which tasks have a round run now, as Loops last said: a task at work with one stands under Doing (`round-runs.ts`).
  // A task knows no loop: nothing asks for one, no word names one and the lack of one holds nothing. Whoever wants a loop starts it, and
  // what a running one means for a task it says itself (`board.course`). Only which tasks have a run now is read of it here.
  const loopsOn = (): boolean => false;
  const rounds = new RoundRuns(() => needs.roundRoles().length > 0);
  const course = readCourse(needs.course, async (ms, stop) => await kernel.clock.sleep(milliseconds(ms), stop));
  const store = new SqliteTaskStore({
    db: cardsDb,
    serial,
    diagnostics,
    machineId,
    now: clock.now,
    attached: topicAttached(asks),
    rounds,
  });
  const adoption = new ProjectAdoption({
    ferrets: facts,
    repositories: probe,
    registry,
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
  const messages = new ConversationMessages(needs.conversation, ferrets, helpers, diagnostics, {
    refusal: async ferret => await startRefusal(ferrets, ferret),
    resume: async ferret => await new ScheduledFerrets(ferrets).resume(ferret),
    note: async (task, text, requestId) => {
      await service.act(task as TaskId, { action: 'note', text }, { kind: 'daemon' }, requestId);
    },
  });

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
  /** Known to be off: no ferret has an item then, so what waits for a yes stands alone. */
  const agendaOff = (): boolean => kernel.plugins.inventory().some(plugin => plugin.id === 'agenda' && !plugin.on);
  const optIn = new AsksOptIn(asks).with({
    isOn: async project => await switches.isOn(project),
    nameOf: async project => (await projectBoards.project(project))?.name ?? project,
    agendaOn: () => kernel.plugins.inventory().some(plugin => plugin.id === 'agenda' && plugin.on),
  });
  // the stack keeper writes through the service, so the service reaches it late (the merge gate asks it before it answers).
  let stackKeeper: StackKeeper | undefined;
  const askLinks = new TaskAskLinks(
    followingAsks(new AsksTaskAskReader(asks), async () => await merges.ends()),
    diagnostics,
  );
  // Where each task's loop is (told by Loops, held in memory, asked again at a boot): the words of the line "now" on its card.
  const loopNow = new LoopNowBoard();
  const activity = new LivenessActivityDeriver({ sessions: liveness, clock, loop: loopNow });
  const names = new FerretsNames(ferrets);
  // Loop or no loop as an older build kept it (`state/board/loops.json`): nothing asks for it or writes it any more.
  const loops = new KernelLoopDecisions(kernel.state, defs.loops, loopsOn, diagnostics);
  // One of the four and nobody to look: every way to the end asks this one question.
  const nobodyLooked = unseenRead({
    loopsOn,
    kept: async id => await loops.kept(id),
    get: async id => await store.get(id),
  });
  // A Discovery with a design before the owner is not ended by a "done" either: their yes ends it.
  const unseen = async (task: Task): Promise<boolean> =>
    (await nobodyLooked(task)) ||
    (await answers.isNotTiny(task)) ||
    (task.work.kind === 'find-out' &&
      task.work.stage === 'work' &&
      (await designs.service.requireGo(task, 'done', false).then(
        () => false,
        () => true,
      )));
  // Which tasks a round passed (`state/board/reviews.json`); with Loops off it holds nobody (there are no rounds).
  const reviews = new KernelReviewMarks(
    kernel.state,
    defs.reviews,
    loopsOn,
    async id => await store.get(id),
    diagnostics,
    undefined,
    loops,
    unseen,
  );
  const threads = new AsksThreads(asks);
  let backAgain: (task: Task) => Promise<void> = async () => undefined;
  const droppedAsks = new DroppedAsks(asks, async id => await store.get(id), diagnostics.warn, {
    waiting: async () => await store.workAt(['spec']),
    ask: async id => await specs.service.arrived(id, { kind: 'owner' }),
  });
  const service = new BoardService({
    store,
    projects: projectBoards,
    parents,
    names,
    focus,
    activity,
    liveness,
    asks: askLinks,
    reviews,
    // A done answers no question of the owner's: one that waits about the plan or the design keeps the task where it is.
    asksOwner: async task =>
      (await specs.service.isAsked(task)) ||
      (await designs.service.view(task.id, { kind: 'owner' }))?.state === 'waits',
    lacking: async task => await work.lacking(task),
    answered: async task => await answers.judgeAgain(task),
    dropped: async task => await droppedAsks.over(task),
    waits: () =>
      void sweep
        .atOnce()
        .catch((error: unknown) => diagnostics.warn(`the board could not look at who can go on: ${String(error)}`)),
    adopted: async () => await notShown.look(),
    broughtBack: async task => await backAgain(task),
    cameAlong: async (id, ferret) => await merges.cameAlong(id, ferret),
    joined: async id => await merges.standsJoined(id),
    rounds,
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
    adoption: { adopt: async ferret => await adoption.adopt(ferret) },
    helpers,
    optIn,
    ...(needs.workOn === undefined ? {} : { workOn: needs.workOn }),
    // What the owner said to a ferret, read through Conversation (strict for a ferret's private choice, F-0001).
    ownerWords: new ConversationOwnerWords(needs.conversation),
    threads,
    moving: needs.moving,
    moved: move => builtFirst.moved(move, needs.moved),
    archived,
    stack: { reconcile: async (id, index) => await stackKeeper?.reconcile(id, index) },
    schedulerOwns: () => kernel.config.file(defs.config)?.work.dispatch === 'on',
    githubWatching: () => kernel.config.file(defs.config)?.github.watch ?? true,
  });
  // Work (E2): triage and stage moves, over the same ports and the board service's own task write.
  const workPorts = {
    store,
    clock,
    names,
    machineId,
    helpers,
    serial,
    archived,
    valid: requireValidTask,
    actorOf: (caller: BoardCaller) => actorOf(caller, names),
    reviews,
    course,
    rounds,
    loops,
    threads,
    olderTopics: namedTopics(cardsDb, store, {
      asks,
      ownerFor: async (ferret, task) => await builtFirst.ledger.ownerFor(ferret, task),
      projectOf: async ferret => await projectBoards.projectOf(ferret),
    }),
    note: async (task: TaskId, text: string, requestId: string) => await note(task, text, requestId),
    warn: (message: string) => diagnostics.warn(message),
    beside: async (task: Task, since?: string) => await builtFirst.beside(task, since),
    laterWords: async (task: Task) => (task.work.triage === undefined ? await builtFirst.laterWords(task) : []),
    designGo: async (task: Task, to: Task['work']['stage'], said: boolean) =>
      await designs.service.requireGo(task, to, said),
    markLoop: async (task: TaskId, runs: boolean) =>
      await markLoop(
        { get: async (id, options) => await store.get(id, options), note, warn: diagnostics.warn },
        task,
        runs,
      ),
  };
  const note = async (task: TaskId, text: string, requestId: string): Promise<void> => {
    await service.act(task, { action: 'note', text }, { kind: 'daemon' }, requestId);
  };
  /** The note under this request, written once; `false`: it stands there already. */
  const noteOnce = async (id: TaskId, text: string, requestId: string): Promise<boolean> => {
    const request = { action: 'note', text } as const;
    if ((await store.answered(writeStamp({ kind: 'daemon' }, requestId, { id, request }))) !== undefined) return false;
    await note(id, text, requestId);
    return true;
  };
  const designStore = designStoreOf(kernel, serial);
  const above = async (ferret: string) => await ancestorsOf(ferret, parents);
  // What the Board has to say about a ferret's work goes one road (`lib/work/one-road.ts`), and ends as something the owner has not read on the task.
  const door = boardDoor({
    ...{ asks: needs.asks, above },
    road: roadWiring({
      ...{ ferrets, helpers, note, warn: diagnostics.warn },
      story: storyLines,
      send: async (...message) => await tellOutcome(...message),
      deaf: async ferret => await messages.deaf(ferret, true),
      nowMs: () => kernel.clock.nowMs(),
    }),
  });
  const unread = unreadWiring({
    found: unreadTasks,
    get: async id => await store.get(id),
    act: async (id, action, requestId) => await service.act(id, action, { kind: 'daemon' }, requestId),
  });
  const oldItems = new OldItems({
    asks,
    get: async id => await store.get(id),
    put: unread.put,
    deaf: async ferret => (await messages.deaf(ferret)) !== undefined,
    warn: diagnostics.warn,
  });
  const leadLines = leadLinesWiring({
    ...{ kernel, door, unread },
    designs: designStore,
    file: defs.heldLines,
    asks,
    ferrets,
    store,
    names,
    serial,
    diagnostics,
    note,
    waits: async task => (await waitingOn(task, workPorts)).length > 0,
    holder: async id => await holder(id),
  });
  // What an event says to a task's lead waits for the next message that goes to it.
  const leadNews = leadNewsWiring({
    ...{ kernel, ferrets, parents, store, serial, diagnostics },
    file: defs.leadNews,
    noteOnce: async (id, text, requestId) => await noteOnce(id, text, requestId),
  });
  const notices = noticesWiring({
    ...{ kernel, ferrets, parents, store, serial, diagnostics, helpers, messages },
    file: defs.pullNotices,
    asks,
    hand: async word => await door.hand('pull-notices', word),
    look: async words => await door.look('pull-notices', words),
    leave: unread.put,
    over: async (mine, why) => await unread.over(mine, new Set(), why),
    takeWithin: () => kernel.config.file(defs.config)?.notices.takeWithin ?? DEFAULT_PULL_TIMES.takeWithin,
    conversation: needs.conversation,
  });
  const leadNow = async (ferret: string) => await stoppedLead(ferrets, ferret);
  const boardStarts = (): boolean => kernel.config.file(defs.config)?.work.dispatch === 'on';
  // The owner's yes to a task nobody leads is its start.
  const startsOnYes = yesStarts({
    lead: leadNow,
    start: async (id, key) => await start(id, { kind: 'owner' }, key),
    tell: leadLines.tell,
    noteOnce,
    holder: async id => await holder(id),
    note,
    leave: unread.put,
  });
  // The spec (E3'): its three writes, the asks they raise and what the owner's answer to them comes to.
  const specs = specWiring({
    door,
    items: () => !agendaOff(),
    over: async task => await notShown.answered(task, 'spec'),
    ports: workPorts,
    host: service,
    ...{ asks, note },
    ...(needs.places === undefined ? {} : { places: needs.places }),
    // What the owner decided about a plan is told to the task's lead; with the board's own dispatch on, the lead is told the board starts it.
    dispatching: boardStarts,
    ...(needs.rounds === undefined ? {} : { rounds: needs.rounds }),
    noRounds: async task => (await unreviewed.rounds(task)).kind === 'none',
    effects: {
      hisPress: async (task, ferret) => await builtFirst.hisPress(task, ferret),
      designUnsettled: async task => await designs.service.specAsks(task),
      joinedAsks: async task => await merges.asksAlong(task),
    },
    tell: leadLines.tell,
    lines: leadLines.lines,
    yesStarts: startsOnYes,
  });
  const work = new WorkService(
    workPorts,
    service,
    async task => await leadNews.tell(task, 'part', partFreeLine(task)),
    async (id, request, caller) => await builtFirst.beforeMove(id, request, caller),
    {
      leaving: async (task, caller, on) => await specs.service.leaving(task, caller, on),
      arrived: async (id, caller) => await specs.service.arrived(id, caller),
      back: async (id, caller) => await designs.service.back(id, caller),
    },
  );
  const answers = new AnswerService(workPorts, service, work, async (task, sentence) => {
    await messages.send(effectiveAssignee(task), sentence, `board-not-tiny-${task.id}`, {
      task: task.id,
      start: false,
      news: true,
    });
  });
  const designs = designWiring({
    door,
    items: () => !agendaOff(),
    over: async task => await notShown.answered(task, 'design'),
    designs: designStore,
    ports: workPorts,
    host: service,
    spec: specs.service,
    work,
    ...{ asks, note },
    tell: leadLines.tell,
    lines: leadLines.lines,
    yesStarts: startsOnYes,
    warn: diagnostics.warn,
    mint: () => kernel.ids.mint('design'),
  });
  // What the board says to a ferret about its own task (his untriaged ask stays in Triage): Conversation when it is on, held with a warning when off.
  const tellOutcome = async (
    ferret: string,
    message: string,
    key: string,
    about?: AlertAbout,
  ): Promise<'stopped' | undefined> => await messages.send(ferret, message, `board-${key}`, about);
  const tellFerret = async (ferret: string, message: string, key: string, about?: AlertAbout): Promise<void> => {
    await tellOutcome(ferret, message, key, about);
  };
  // A plan or a design that no item of its ferret shows: it goes along the one road, and stands on the task when nobody did it.
  const notShown = notShownWiring({
    ...{ asks, above, ferrets, warn: diagnostics.warn },
    // That the ferret was told is a note of the story, and a plain read brings the newest five alone.
    get: async id => await store.get(id, { tail: 100 }),
    road: async words => await door.look('not-shown', words),
    leave: unread.put,
    over: unread.over,
    end: unread.end,
    itemsOn: () => !agendaOff(),
    whose: async ({ of }, task) => await (of === 'spec' ? specs : designs).service.whoseYes(task),
    nowMs: () => kernel.clock.nowMs(),
  });
  // Two tasks about one thing become one, and can be parted again.
  const merges = mergeWiring({
    ...{ db: cardsDb, service, store, ferrets, focus, clock, names, machineId, archived, parents, helpers },
    conversation: needs.conversation,
    nowMs: () => kernel.clock.nowMs(),
    projectOf: async ferret => await projectBoards.projectOf(ferret),
    ...(needs.moving === undefined ? {} : { moving: needs.moving }),
    moved: move => builtFirst.moved(move, needs.moved),
    specs: {
      plansCome: async (task, beside) => await specs.service.plansCome(task, beside),
      arrived: async id => await specs.service.arrived(id, { kind: 'owner' }),
    },
    designs: { back: async id => await designs.service.back(id, { kind: 'owner' }) },
    changed: () => askLinks.invalidate(),
    warn: diagnostics.warn,
  });
  // A person brought a dropped task back: its open question is asked anew, and the ferret that has it hears where it stands.
  backAgain = async task => {
    try {
      const failed = await designs.service.back(task.id, { kind: 'owner' });
      const asked = await specs.service.arrived(task.id, { kind: 'owner' });
      const words = backSentence(task, [failed, asked].filter(Boolean).join(' ') || undefined);
      await tellFerret(effectiveAssignee(task), words, `back.${task.id}.${String(task.history.at(-1)?.seq ?? 0)}`, {
        task: task.id,
        start: false,
        news: true,
      });
    } catch (error) {
      diagnostics.warn(`${formatTaskRef(task)} is back, but its question was not asked again: ${String(error)}`);
    }
  };
  // Work nobody else has looked at: the old question about it closes, and its look at the folder is shared.
  const unreviewed = unreviewedWiring({
    ports: workPorts,
    change: changeOf(kernel, ferrets),
    roundRoles: needs.roundRoles,
    asks,
    move: async (id, request, caller, requestId) => await work.move(id, request, caller, requestId),
    send: tellFerret,
    warn: diagnostics.warn,
  });
  // A day limit nobody can check, because a ferret has no known price: the day's one question and the owner's answer to it.
  const dayLimit = dayLimitWiring({
    ...{ kernel, asks, door, names, zone: needs.zone, warn: diagnostics.warn },
    kick: () => needs.onChanged?.(),
  });
  // E14: what a watch window's end does to a task (the loops plugin tells it through the board port).
  const outcomes = new WorkOutcomes(workPorts, service);

  // ── starting a ferret on a task ───────────────────────────────────────────────────────────────────────────────
  const stack = new StackKeeper({
    store,
    machineId: () => machineId() ?? '',
    act: async (id, request, requestId) => await service.act(id, request, { kind: 'daemon' }, requestId),
    diagnostics,
  });
  stackKeeper = stack;
  const waitsForYes: Parameters<typeof startWiring>[0]['waitsForYes'] = async id => {
    const owner = { kind: 'owner' } as const;
    // With nobody as its lead the yes starts a new ferret, and a stopped lead is started again. A task that waits on another one starts nobody
    // yet; only the lead that is there goes on from a design, for the spec it writes next waits for nothing.
    const starts = async (plan: 'spec' | 'design') => {
      const task = await store.get(id);
      if (task === undefined) return 'waits';
      const free = (await waitingOn(task, workPorts)).length === 0;
      if (await nobodyLeads(leadNow, task)) return free ? 'starts' : 'waits';
      if (!free && plan === 'spec') return 'waits';
      return yesWakes(await leadNow(task.owner).catch(() => 'unread' as const)) ? { wakes: task.owner } : 'waits';
    };
    if ((await specs.service.approvalState(id, owner)).state === 'waiting-owner')
      return boardStarts() ? 'waits' : await starts('spec');
    const design = await designs.service.view(id, owner);
    if (design?.state !== 'waits' || !design.canApprove) return 'no';
    return (await store.get(id))?.work.kind === 'find-out' ? 'waits' : await starts('design');
  };
  const { start, startState, takenBefore, holder } = startWiring({
    service,
    stack,
    work,
    focus,
    serial,
    ferrets,
    projects: needs.projects,
    ...{ names, tell: tellFerret },
    runtimes: needs.runtimes ?? (() => undefined),
    waitsForYes,
    log: kernel.log,
  });

  // ── the GitHub watch and the sweep ────────────────────────────────────────────────────────────────────────────
  let seed = kernel.clock.nowMs() % 2147483647 || 1;
  const random = (): number => {
    seed = (seed * 48271) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  // ONE working-copies instance for the refile and the watcher, so a refile inside a tick reuses that tick's answers.
  const workingCopies = new GitSpawnCopies(kernel.spawn, kernel.clock);
  const pulls = pullsWiring({
    ...{ kernel, ferrets, helpers, store, clock, work, workPorts, host: service, diagnostics },
    file: defs.pulls,
    config: () => kernel.config.file(defs.config),
    notices,
  });
  const watch = githubWatchJob({
    pulls: pulls.looks,
    refiler: {
      archived,
      board: {
        snapshot: async scope => await service.snapshot(scope),
        act: async (id, request, caller) => await service.act(id, request, caller),
      },
      sessions: boards,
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
      joinedBranches: async () => await merges.branches(),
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
    },
    clock: { now: clock.now, random, yieldToLoop: async () => await kernel.clock.sleep(milliseconds(0)) },
    diagnostics,
  });

  const sweep = new BoardSweep({
    board: service,
    sessions: liveness,
    stack,
    memory: sweepMemory,
    tell: {
      hearerOf: async ({ lead, holder }) => {
        // An automatic ferret that holds the task and waits on this one hears it itself: it is its own work. Else the rule, from whoever holds it.
        const facts = holder === null ? undefined : await helpers.facts?.(holder);
        if (holder !== null && facts !== undefined && facts.ended !== true && facts.mode !== 'interactive')
          return holder;
        return await hearerOf(helpers, holder ?? lead);
      },
      goAhead: async (to, goes) => {
        const [first] = goes;
        if (first === undefined) return;
        const message =
          goes.length === 1
            ? first.message
            : ['There is more than one thing to go on with:', ...goes.map(each => `- ${each.message}`)].join('\n');
        const key =
          goes.length === 1
            ? first.key
            : `go-ahead.${goes
                .map(each => each.key)
                .toSorted()
                .join('+')}`;
        await tellFerret(to, message, key, { task: first.cardId, start: true, exactly: true });
      },
      due: async ({ lead, message, key, cardId }) =>
        await tellFerret(lead, message, key, { task: cardId, start: true }),
      left: async ({ task, ferret }) => {
        // One that said done has told its lead with that done.
        const ended = await stoppedLead(ferrets, ferret);
        if (ended === 'running' || ended.ended === 'completed') return;
        await leadNews.tell(task, `left-${ferret}`, helperLeftLine(task, await names.nameOf(ferret)));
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
  const startedAt = async (ferret: string): Promise<string | undefined> => {
    const id = FerretIdSchema.safeParse(ferret);
    return id.success ? (await ferrets.get(id.data))?.createdAt : undefined;
  };
  const boardOn = async (ferret: string, taskMadeAt?: string): Promise<boolean> =>
    await switches.remindsOf(await projectBoards.projectOf(ferret), [await startedAt(ferret), taskMadeAt]);
  // The turn-end check alone reads the Work switch (no nudge to make tasks the ferret may not make); built-first keeps boardOn: a task it still holds is still reviewed.
  const turnBoardOn = async (ferret: string): Promise<boolean> =>
    (await (needs.workOn?.(ferret) ?? true)) && (await boardOn(ferret));
  const readable = async (): Promise<boolean> => needs.conversation() !== undefined;
  const checkSend = async (ferret: string, sendId: string, message: string): Promise<void> => {
    await messages.send(ferret, message, sendId);
  };
  const turnCheck = new BoardTurnCheck(
    {
      readable,
      boardOn: turnBoardOn,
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
  const heldBy = async (ferret: string): Promise<readonly TaskView[]> =>
    (await service.board(BoardQuerySchema.parse({ ferret, state: 'open', limit: 100 }))).cards;
  const outgrown = outgrownWiring({
    ...{ kernel, ferrets, store, note, warn: diagnostics.warn },
    tell: async (task, words) => await leadNews.tell(task, 'grown', words),
  });
  // A lead that builds before its task is at work, or with no rounds; it says first whether the check above has anything to add.
  const builtFirst = builtFirstWiring({
    ...{ kernel, asks, ferrets, store, machineId, focus, heldBy, boardOn, note },
    ...{
      conversation: needs.conversation,
      tail: tailEvents,
      roundRoles: needs.roundRoles,
      openOn: course.open,
      tell: tellOutcome,
      itemsOn: () => !agendaOff(),
      deaf: async ferret => {
        const to = await messages.deaf(ferret);
        return to === undefined ? undefined : { ferret: to, byOwner: await ownersStop(ferrets, to).catch(() => false) };
      },
      warn: diagnostics.warn,
    },
    ...{ unreviewed, outgrown, door, above, unread },
    news: leadNews,
    waiting: async task => await waitingOn(task, workPorts),
    standing: async task => await reviewStandingOf(task, reviews),
    // The result is also asked for of a bigger task decided no loop (`loops.json`): nobody else will look at it, so its item is the report.
    withoutLoop: async task => await loops.withoutLoop(task.id),
    ownerAskedLoop: async task => {
      const decision = await loops.of(task.id);
      return decision !== undefined && decision !== 'unreadable' && decision.loop === 'yes' && decision.by === 'owner';
    },
    // Asked again at the result, from the folder and the runtimes: the gate remembers a reason only while the task is at work.
    whyNoRounds: async task => {
      const here = await unreviewed.rounds(task);
      return here.kind === 'none' ? here.why : undefined;
    },
  });
  const askFirst = askFirstWiring({
    ...{ ferrets, store, heldBy, ledger: builtFirst.ledger, boardOn: turnBoardOn },
    focusOf: async ferret => await focus.focusOf(ferret),
    create: async (request, caller, requestId, first) => await service.create(request, caller, requestId, first),
    // The same index `fy search` reads; what it cannot say in its time is no reason to hold a wish back.
    near: async (ferret, { title }) =>
      await taskSearch
        .alike({ title, project: await projectBoards.projectOf(ferret), deadline: deadlineIn(ALIKE_BUDGET_MS) })
        .catch((error: unknown) => {
          diagnostics.warn(`the look for a task like a new one failed: ${String(error)}`);
          return [];
        }),
    note: async (id, text, caller, requestId) => await service.act(id, { action: 'note', text }, caller, requestId),
  });
  // The task of a plain question goes out of sight, or comes back; asked first, so the checks after it read the task as it stands then.
  const heldReady = new HeldReady({
    focusOf: async ferret => await focus.focusOf(ferret),
    get: async id => await store.get(id),
    tail: async (ferret, limit) => {
      const read = await messages.tail(ferret, limit);
      return read.kind === 'read' ? read.events : undefined;
    },
    write: async (id, next) => {
      const written = await service.write<Task | null>(
        id,
        async current => {
          const stored = current === undefined ? null : next(current);
          if (stored === null) return { task: null, result: null };
          const valid = requireValidTask(stored === current ? withDefaultVisibility(stored) : stored);
          return { task: valid, result: valid };
        },
        undefined,
        { archived: 'maintain', keepsSight: true },
      );
      if (written !== null) await service.afterWrite({ kind: 'daemon' }, written, [written.projectId]);
    },
    note,
    later: async task => await builtFirst.laterWords(task),
    warn: diagnostics.warn,
  });
  const turnEnded = async (ferret: string): Promise<void> => {
    await heldReady.turnEnded(ferret);
    await builtFirst
      .turnEnded(ferret)
      .then(async judged => judged || (await turnCheck.check(ferret)))
      .catch((error: unknown) => diagnostics.warn(`the board turn check of ${ferret} failed: ${String(error)}`));
  };

  // ── a started ferret's task (Ferrets' `ferret.started`; today's SessionCards) ───────────────────────────────
  const ferretTasks = new FerretTasks({
    board: service,
    work,
    projectBoards,
    starts: {
      projectForStart: async start =>
        await ferretProjects.projectForStart({
          folder: start.cwd,
          ...(start.parent === undefined ? {} : { parent: start.parent }),
        }),
    },
    switches,
    adoption,
    projects: { nameOf: async project => (await projectBoards.project(project))?.name ?? project },
    focus,
    diagnostics,
    bin: 'fy',
    news: leadNews.tell,
    plainAnswer: async ferret => await heldReady.isPlainAnswer(ferret),
    takenBefore,
  });
  const { ferretStarted, ferretDone, missed } = ferretLife(
    ferretTasks,
    ferrets,
    kernel,
    {
      focus,
      // Enough of the story to see whether the done stands in it: a plain read carries the newest five notes only.
      task: async id => await store.get(id, { tail: 100 }),
      readOnly: async task => await isArchivedBoard(archived, task.projectId),
      answered: async ferret => await heldReady.wasPlainAnswer(ferret),
      lastRan: async () => (await sweepMemory.read()).sweptAt,
    },
    tellFerret,
  );

  /**
   * Asks calls this BEFORE it records the answer: a refusal leaves the ask open and is the sentence the owner is told. A
   * replay finds the task already past that question and moves nothing.
   */
  type Applied = 'applied' | { readonly refused: string; readonly kind: 'gone' | 'transient' | 'final' };
  const refusal = (refused: string, kind: 'gone' | 'transient' | 'final'): Applied => ({ refused, kind });
  /** `committed`: Asks has recorded the answer (the feed); the apply hook runs BEFORE it does, and a spec's agenda writes nothing then. */
  const applyDetailed = async (answer: ApplyingAnswer, committed: boolean): Promise<Applied> => {
    const entry = entryOfKey(answer.raiseKey ?? '');
    // The board applies only answers to asks in its own key namespace.
    if (!isBoardKey(answer.raiseKey ?? ''))
      return refusal('that question is not one the board raised, so nothing was moved', 'final');
    // A spec's yes or a topic's word (E3'), or work no review can run for: its own entries, answered by its own service.
    for (const part of [specs, designs, unreviewed, builtFirst, dayLimit]) {
      const applied = await part.apply(entry, answer, committed);
      if (applied !== undefined) return applied;
    }
    if (isLineEntry(entry) || isNotShownEntry(entry) || isPullNoticeEntry(entry)) return 'applied';
    // Any other question under the board's key is not one it answers: nothing to apply.
    return refusal('that question is not one the board answers, so nothing was moved', 'final');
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
    async () => {
      // Now that it is recorded (and Asks' turn is over), the task's asks follow the task.
      askLinks.invalidate();
    },
    diagnostics,
    () => kernel.clock.nowMs(),
  );

  /**
   * A drain that fails (an answer the board could not write yet) never takes the other work with it: the failure is
   * said once; the next drain tries that answer again, within its bound.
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

  // ── the Find: pages, deltas and counts, each bounded by a page and never the board whole (B3) ───────────────────
  const findViews = new FindViews({ store, machineId, activity, asks: askLinks, parents, clock, reviews, rounds });
  const find = new FindReader({
    store,
    viewsOf: async tasks => await findViews.viewsOf(tasks),
    unread: async lane => await unreadTasks.in(lane),
  });
  const counts = new CountsReader({
    store,
    header: async query => {
      const read = await service.board(query);
      return { counts: read.counts, quarantined: read.quarantined };
    },
    projects: async () => (await projectBoards.projects()).map(project => project.id),
    nowMs: () => kernel.clock.nowMs(),
  });

  /** Writes a task's row again, unchanged, so the card is read afresh: the line of its loop changed. */
  const relane = async (task: string): Promise<void> => await service.relane(task as TaskId);
  return {
    leadNews,
    pulls,
    notices,
    othersWords: othersWords({ door, unread }),
    loopNow,
    relane,
    topics: assembleTopics({
      asks,
      db: cardsDb,
      store,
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
    answers,
    spec: specs.service,
    designs: designs.service,
    designComments: designs.comments,
    leadLines,
    dayLimit,
    outcomes,
    find,
    counts,
    ferretTaskIds: async ferret => await readFerretTaskIds(cardsDb, ferret),
    projectHistory: new ProjectHistoryReader({
      read: (scope, after, limit) => readProjectHistory(cardsDb, scope, after, limit),
    }),
    kickSearchIndex: indexed,
    closeSearchIndex: async () => await taskSearch.close(),
    workSource: new BoardWorkSource(service, {
      settled: async () => await taskSearch.settled(),
      find: async request => await taskSearch.find(request),
      excerpts: async (ids, q, deadline) => await taskSearch.excerpts(ids, q, deadline),
    }),
    projectBoards,
    ferretProject: async ferret => await oftenAsked.projectOf(ferret),
    askLinks,
    waiting: new WaitingTasks(cardsDb),
    projectFacts: { ferrets: facts, registry, probe },
    switches,
    focus,
    watch,
    sweep,
    start,
    startState,
    helpers,
    liveness,
    parents,
    watchEnabled: () => kernel.config.file(defs.config)?.github.watch ?? true,
    applyAnswer,
    lateAnswer: async answer => {
      const entry = entryOfKey(answer.raiseKey ?? '');
      return (await specs.late(entry, answer)) ?? (await designs.late(entry, answer));
    },
    wordsWith: raiseKey => [specs, designs].flatMap(part => part.wordsWith(entryOfKey(raiseKey))),
    drainAnswers: async signal => await drainWithoutHalting(signal),
    droppedAsks: async () => {
      await droppedAsks.look();
      await merges.look();
    },
    merges,
    loopsStand: async () =>
      await sayLoopsStand({
        ...{ decisions: loops, note, tell: tellFerret, warn: diagnostics.warn },
        loopsOn: () => needs.roundRoles().length > 0,
        atWork: async () => await store.workAt(['work']),
        get: async (id, options) => await store.get(id, options),
      }),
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
      await unreviewed.tidy();
      await oldItems.look();
      await droppedAsks.look();
      await notShown.look();
      await builtFirst.tidy();
    },
    lines: async ferret => sitrepLines(ferret, await heldBy(ferret)),
    heldBy,
    orphanedCards: async () => {
      const { views } = await service.orphanedCards();
      // A ferret's own question about it stands before the owner, or was put off by them (`openAsks`: never one that was answered, or that only
      // tells): the answer wakes that ferret. A plan that waits on no item is named: nothing else brings it to the owner's agenda.
      return { cards: views.filter(({ openAsks }) => openAsks.length === 0) };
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
    ferretStopped: async (ferret: string) => await heldReady.turnEnded(ferret),
    asksChanged: async ask => {
      askLinks.invalidate();
      if (ask === undefined) return;
      await specs.service
        .wordSaid({ ferret: 'board', id: ask as AskRef['id'] })
        .catch((error: unknown) => diagnostics.warn(`the question about ${ask} was not looked at: ${String(error)}`));
    },
    startDecide: async input => await admitNamedTask(ferretTasks, input),
    askFirst,
    ferretStarted,
    ferretDone,
    missed,
  };
};
