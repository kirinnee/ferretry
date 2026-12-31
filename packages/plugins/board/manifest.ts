import { ProjectsPort } from '@ferretry/plugin-projects/contract';
import { type ConfigDef, defineConfig, defineState } from '@ferretry/kernel/contract';
import {
  appAction,
  definePlugin,
  panel,
  renderer,
  route,
  screen,
  settingsTab,
  tool,
  verb,
} from '@ferretry/kernel/manifest';
import { PlacesPort } from '@ferretry/core-asks/contract';
import {
  AgendaContext,
  AskAnsweredV2,
  AsksChangedV2,
  AsksPortV2,
  TopicActivity,
  askReference,
} from '@ferretry/core-asks/contract/v2';
import {
  ArchiveKeeps,
  FerretWorkRules,
  FerretChanged,
  FerretDone,
  FerretStarted,
  FerretsPort,
  LaunchParts,
  SitrepLines,
  StartDecide,
} from '@ferretry/core-ferrets/contract';
import {
  CONVERSATION_MODES_SLOT,
  CONVERSATION_RESTING_SLOT,
  ConversationPort,
  MODES_FILE_FORMAT,
  ModesFileSchema,
  ReferenceCatalog,
  SearchSources,
  TurnEnded,
} from '@ferretry/plugin-conversation/contract';
import { ANSWER_RIGHT } from '@ferretry/core-asks/contract/v2';
import { RuntimesPort } from '@ferretry/plugin-runtimes/contract';
import { UsagePort } from '@ferretry/plugin-usage/contract';
import { BoardDbFile } from './contract/board-db.ts';
import { DesignPartsState, DesignsDbFile } from './contract/designs-db.ts';
import {
  BOARD_SKIPPED_AUDIT,
  BOARD_SWITCHED_AUDIT,
  BoardChanged,
  BoardConfigSchema,
  BoardFileSchema,
  BoardPort,
  workLoosenings,
  TASK_ACTED_AUDIT,
  TASK_CREATED_AUDIT,
  WORK_MODE_CHANGED_AUDIT,
  TASK_STARTED_AUDIT,
  TOPIC_SPLIT_AUDIT,
  TaskProgressToolInputSchema,
  CardMoved,
  CardMoving,
  Course,
  RoundRoles,
  LoopNowSources,
  WorkDispatch,
  cap,
  formerPath,
  GithubFileSchema,
  PullsFileSchema,
  AnswersFileSchema,
  SweepFileSchema,
  TOPIC_TASKS_SLOT,
  TOPIC_HEALTH_SLOT,
  DECISION_ACTION_SLOT,
  HeldLinesFileSchema,
  LeadNewsFileSchema,
  PullNoticesFileSchema,
  TaskWorkStarted,
} from './contract/index.ts';
import { DEFAULT_ON } from './contract/default-on-file.ts';
import { LOOPS } from './contract/loops-file.ts';
import { REVIEWS } from './contract/reviews-file.ts';

// state/board/ (§9.2). A task is one file; a collection path holds one `*`. The cards, their events, links and the id counter are ONE sqlite file on a worker thread (`workers: ['board-db']`).
const CARDS = BoardDbFile;
/** One file per project: whether it uses the board. Damaged = the board fails closed. */
const BOARDS = defineState({
  name: 'boards',
  path: 'boards/*.json',
  store: 'json',
  format: 1,
  schema: BoardFileSchema,
});
const SWEEP = defineState({ name: 'sweep', path: 'sweep.json', store: 'json', format: 1, schema: SweepFileSchema });
/** What the owner decided while a task's ferret was stopped: told once it runs again. */
const HELD_LINES = defineState({
  name: 'held-lines',
  path: 'held-lines.json',
  store: 'json',
  maxBytes: 3 * 1024 * 1024,
  format: 1,
  schema: HeldLinesFileSchema,
});
/** What happened to a task that its lead has not heard yet: laid beside the next message it gets. */
const LEAD_NEWS = defineState({
  name: 'lead-news',
  path: 'lead-news.json',
  store: 'json',
  onDamaged: { narrower: 'nothing waits for a lead; each line stands in the story of its task' },
  maxBytes: 1024 * 1024,
  format: 1,
  schema: LeadNewsFileSchema,
});
/** What is true of pull requests and waits for a ferret to take it. */
const PULL_NOTICES = defineState({
  name: 'pull-notices',
  path: 'pull-notices.json',
  store: 'json',
  onDamaged: { narrower: 'no notice is kept; the next look at GitHub finds again what is true' },
  maxBytes: 4 * 1024 * 1024,
  format: 1,
  schema: PullNoticesFileSchema,
});
/** How far the board has read Asks' answers (an answer committed while the board was off is owed). */
const ANSWERS = defineState({
  name: 'answers',
  path: 'answers.json',
  store: 'json',
  format: 1,
  schema: AnswersFileSchema,
});
/** What the look at the pull requests keeps between two looks: since when something is so, and who follows what. */
const PULLS = defineState({
  name: 'pulls',
  path: 'pulls.json',
  store: 'json',
  onDamaged: {
    narrower:
      'what is true of a pull request is found again at the next look; nobody follows one until it says so again',
  },
  maxBytes: 3 * 1024 * 1024,
  format: 1,
  schema: PullsFileSchema,
});
const GITHUB = defineState({ name: 'github', path: 'github.json', store: 'json', format: 1, schema: GithubFileSchema });
/** Each ferret's own recorded work mode (`state/board/modes.json`); a recorded value always wins over "on". */
const MODES = defineState({
  name: 'modes',
  path: 'modes.json',
  store: 'json',
  format: MODES_FILE_FORMAT,
  schema: ModesFileSchema,
});
/** `state/board/planning-skill/ferretry-planning/SKILL.md`: the planning skill's folder, written from the text in the binary and shared with every launch. Opaque to the kernel. */
const PLANNING_SKILL = defineState({ name: 'planning-skill', path: 'planning-skill/*', store: 'opaque', format: 1 });

const BOARD_CONFIG = defineConfig({
  file: 'board.yaml',
  schema: BoardConfigSchema,
  axis: 'configure',
  // Nothing in the file widens authority except the Work limits: a higher cap or a lifted spend limit is held for the owner.
  loosens: (before, after) => workLoosenings(before?.work, after.work),
  names: {
    'github.watch': 'Tasks follow their pull requests on GitHub',
    'notices.takeWithin': 'Minutes a ferret has to say that it took a notice about a pull request',
    'notices.hangsAfter': 'Minutes until checks that still run on a pull request count as stuck',
    'notices.noChecksAfter': 'Minutes until a pull request with no checks at all is told',
    'notices.greenAfter': 'Minutes until a green pull request that waits for a merge is told to the owner',
    'work.capacity.machine.maxRunning': 'Most ferrets the board runs at the same time',
    'work.capacity.machine.usdPerDay': 'Most the board may spend in a day, in dollars (not set: no limit)',
    'work.capacity.defaultProject.maxRunning': 'Most ferrets at the same time in each project',
    'work.minCostUsd': 'What a task is expected to cost at least, in dollars',
  },
}) as ConfigDef;

/** A route about one task, and the same route under its former path: one descriptor, so the guard, grant and audit are one. */
const taskRoute = <const Key extends string>(key: Key, descriptor: Parameters<typeof route>[1]) =>
  [route(key, descriptor), route(formerPath(key), descriptor)] as const;

const fleetUse = cap('fleet', 'use');
const fleetConfigure = cap('fleet', 'configure');
const fleetStart = { ...cap('fleet', 'configure'), promptsAsUse: true } as const;
const read = { skip: 'a read of tasks and lanes' } as const;
const taskText = { none: 'tasks are authored text; no pane, page or vault text' } as const;
const KEYED = 'keyed by the request id in the board store (`requests`): the same id and body answers the first result';

/**
 * Board (§2.3): tasks and lanes for the work you ask for, with each task's progress and its PRs.
 *
 * #1552 (docs/rebuild/inflight.md §2): a task is READ-ONLY STATUS. It never asks the owner and has no route, verb or
 * button for the OWNER's answer (`…/answer` is what the ferret of a Discovery found). Its asks are `task` obligations the Agenda shows (one answer row); answering one moves its tasks.
 *
 * Ownership calls (skeletons-work):
 *  - Board owns the switch routes of today's `board-projects` mount (`/v1/board/projects/…`): they live in
 *    `state/board/boards/<project>.json`. Projects owns only the `/v1/projects` registry.
 *  - Deleted as compatibility: `/v1/tasks`, `/v1/sessions/:id/tasks` (legacy-tasks), `POST /v1/board/import`, `fy board import`.
 *  - There is no GitHub route today: the watch is a job over `state/board/github.json` and `gh`.
 *  - The `/v1/sessions/:id/…` paths are `/v1/ferrets/:ferretId/…`; `tasks` are `tasks`;
 */
export default definePlugin({
  id: 'board',
  title: 'Board',
  version: '5.0.0',
  api: 5,
  core: false,
  kinds: ['view', 'command', 'instruction'],
  words: [
    { word: 'task', means: 'one piece of work you asked for', insteadOf: ['card', 'ticket'] },
    { word: 'lane', means: 'a column a task moves through', insteadOf: ['phase', 'column'] },
    {
      word: 'progress',
      means: 'one task’s now, done and next, written by its ferret',
      insteadOf: ['status', 'sitrep (for a task)'],
    },
  ],

  needs: { asks: AsksPortV2, ferrets: FerretsPort },
  // Conversation (optional, D2 #12): nudges, alerts and the transcript tail. Off: held with a warning. Usage (optional): today's spend, read only for a scope that has a spend limit (`work.capacity`). Off: no spend is read.
  // Runtimes (optional): the name of the runtime a start from a task's page takes. Off: the page lets a person choose.
  // Places (core Asks): what other plugins add to a task and its plan. Absent: nobody adds.
  uses: {
    projects: ProjectsPort,
    conversation: ConversationPort,
    usage: UsagePort,
    runtimes: RuntimesPort,
    places: PlacesPort,
  },
  provides: { board: BoardPort },

  actions: {
    routes: [
      // Work mode: whether a ferret may make tasks of its own (the switch Agenda has, beside it in the ferret's Options).
      route('GET /v1/ferrets/:ferretId/work-mode', {
        minimum: 'operator',
        caller: 'any',
        noStore: true,
        audit: { skip: 'a read of one switch' },
        guard: { none: 'a boolean and a sentence' },
      }),
      route('PATCH /v1/ferrets/:ferretId/work-mode', {
        minimum: 'operator',
        caller: 'any',
        capability: ANSWER_RIGHT,
        noStore: true,
        audit: { record: WORK_MODE_CHANGED_AUDIT },
        naturallyIdempotent: 'sets one switch; the same press again changes nothing and leaves no second line',
        guard: { none: 'a boolean and a sentence' },
      }),
      route('GET /v1/board', {
        minimum: 'operator',
        caller: 'any',
        capability: fleetUse,
        noStore: true,
        compress: true,
        audit: read,
        guard: taskText,
      }),
      route('GET /v1/board/ids', {
        minimum: 'operator',
        caller: 'any',
        capability: fleetUse,
        noStore: true,
        compress: true,
        audit: read,
        guard: taskText,
      }),
      route('GET /v1/board/merge-gate', {
        minimum: 'operator',
        caller: 'any',
        capability: fleetUse,
        noStore: true,
        audit: read,
        guard: taskText,
      }),
      // What the scheduler would do with the board now: a reading, it writes nothing (`fy board plan`).
      route('GET /v1/board/work/plan', {
        minimum: 'operator',
        caller: 'any',
        capability: fleetUse,
        noStore: true,
        audit: read,
        guard: taskText,
      }),
      // Which tasks one agent builds on one branch: a reading, it writes nothing (`fy board units`).
      route('GET /v1/board/work/units', {
        minimum: 'operator',
        caller: 'any',
        capability: fleetUse,
        noStore: true,
        audit: read,
        guard: taskText,
      }),
      // Which ready units merge together, in what order: a reading, it writes nothing (`fy board trains`).
      route('GET /v1/board/work/trains', {
        minimum: 'operator',
        caller: 'any',
        capability: fleetUse,
        noStore: true,
        audit: read,
        guard: taskText,
      }),
      route('GET /v1/board/work/join/:taskId', {
        minimum: 'operator',
        caller: 'any',
        capability: fleetUse,
        noStore: true,
        audit: read,
        guard: taskText,
      }),
      // What is true of pull requests and waits for the caller (`fy notice ls`).
      route('GET /v1/board/notices', {
        minimum: 'operator',
        caller: 'any',
        capability: fleetUse,
        noStore: true,
        audit: read,
        guard: taskText,
      }),
      // "I have it", also of a task, or "I wait on purpose" (`fy notice take`, `fy notice wait`): it moves no task.
      route('POST /v1/board/notices/take', {
        minimum: 'operator',
        caller: 'any',
        capability: fleetUse,
        noStore: true,
        audit: { skip: 'who took a notice or a task, and when, stands in the notice or in the story of the task' },
        guard: taskText,
        naturallyIdempotent: 'a take of what is taken only sets its end again',
      }),
      ...taskRoute('GET /v1/board/tasks', {
        minimum: 'operator',
        caller: 'any',
        capability: fleetUse,
        noStore: true,
        audit: read,
        guard: taskText,
      }),
      ...taskRoute('POST /v1/board/tasks', {
        minimum: 'operator',
        caller: 'any',
        capability: fleetUse,
        noStore: true,
        audit: { record: TASK_CREATED_AUDIT },
        guard: taskText,
        naturallyIdempotent: KEYED,
      }),
      // AT-REST REASON FOR `keep: true` on the three reads the app paints from (this one, `GET /v1/board/find` and
      // `GET /v1/board/counts`; docs/security/held-board.md). This one answers the tag today; the app does not hold a
      // copy of it yet. `noStore` said "may carry credentials, working-tree bytes,
      // or a live feed whose value is freshness". None holds here:
      //  - what is served is authored task text only (`guard`: no pane, page or vault text): titles, summaries, now /
      //    done / next, PR links and their state, lanes, who owns a task, an ask's text a task shows, and the newest
      //    five history entries (notes included, which can quote what a ferret saw: the accepted risk the held roll-up
      //    already names);
      //  - freshness is kept honest by the etag, a digest of the exact body: a held page is drawn at once, replaced or
      //    confirmed (`304`) by the next read, and activity going stale with time changes the body, so it changes the
      //    tag; every write still reads the task itself, never what is held;
      //  - the device holds it sealed per machine (AES-GCM, non-extractable key), 512 KiB an entry and 4 MiB a machine,
      //    wiped on unpair, 4403 and a narrowed standing.
      ...taskRoute('GET /v1/board/tasks/:taskId', {
        minimum: 'operator',
        caller: 'any',
        capability: fleetUse,
        keep: true,
        audit: read,
        guard: taskText,
      }),
      // One page of tasks (a lane of a project, a task's children, a ferret's tasks) or, with `since`, what changed. HELD
      // (see the reason above) when a page; a delta's query names a moving version, so it is never held by the device.
      route('GET /v1/board/find', {
        minimum: 'operator',
        caller: 'any',
        capability: fleetUse,
        keep: true,
        audit: read,
        guard: taskText,
      }),
      // (Not compressed: a compressed answer's size depends on its words, and compression opt-in is an audited list, R513 in
      // scripts/gen/tests/compress-optin.test.ts. A page is at most 50 tasks.)
      // The header's counts and each lane's count: numbers and the ids of tasks that could not be read. HELD.
      route('GET /v1/board/counts', {
        minimum: 'operator',
        caller: 'any',
        capability: fleetUse,
        keep: true,
        audit: read,
        guard: { none: 'counts and task ids only' },
      }),
      // A task's history behind its window: notes and clarifications, newest first, 50 a page. Live only.
      ...taskRoute('GET /v1/board/tasks/:taskId/history', {
        minimum: 'operator',
        caller: 'any',
        capability: fleetUse,
        noStore: true,
        audit: read,
        guard: taskText,
      }),
      // What happened to tasks across a project (or one topic), newest first, a page at a time: the agenda's Log and a topic's Log tab.
      // Public tasks and structural events only (never a private step, never the pile of notes). Live only: its tail moves with every write.
      route('GET /v1/board/history', {
        minimum: 'operator',
        caller: 'any',
        capability: fleetUse,
        noStore: true,
        audit: read,
        guard: taskText,
      }),
      ...taskRoute('POST /v1/board/tasks/:taskId', {
        minimum: 'operator',
        caller: 'any',
        capability: fleetUse,
        noStore: true,
        audit: { record: TASK_ACTED_AUDIT },
        guard: taskText,
        naturallyIdempotent: KEYED,
      }),
      // What a start would meet now: who has the task, or that nobody does. The page's button is drawn from it.
      route('GET /v1/board/tasks/:taskId/start', {
        minimum: 'operator',
        caller: 'any',
        capability: fleetUse,
        noStore: true,
        audit: read,
        guard: taskText,
      }),
      ...taskRoute('POST /v1/board/tasks/:taskId/start', {
        minimum: 'operator',
        caller: 'person',
        // c58-sec3 r1: starting a task starts a ferret (the task text is its prompt), so it asks what `POST /v1/ferrets` asks.
        capability: fleetStart,
        noStore: true,
        audit: { record: TASK_STARTED_AUDIT },
        guard: taskText,
        naturallyIdempotent: KEYED,
      }),
      // Work (E2): the triage record, and a move to another stage. The same grant, audit and keyed replay as any act on a task.
      route('POST /v1/board/tasks/:taskId/triage', {
        minimum: 'operator',
        caller: 'any',
        capability: fleetUse,
        noStore: true,
        audit: { record: TASK_ACTED_AUDIT },
        guard: taskText,
        naturallyIdempotent: KEYED,
      }),
      // A wish becomes a task and is triaged in one step, by the ferret that has it (`fy task triage --new`).
      route('POST /v1/board/triage', {
        minimum: 'operator',
        caller: 'any',
        capability: fleetUse,
        noStore: true,
        audit: { record: TASK_ACTED_AUDIT },
        guard: taskText,
        naturallyIdempotent: KEYED,
      }),
      // The end of a Discovery: what was found, and the tasks that come out of it.
      route('POST /v1/board/tasks/:taskId/answer', {
        minimum: 'operator',
        caller: 'any',
        capability: fleetUse,
        noStore: true,
        audit: { record: TASK_ACTED_AUDIT },
        guard: taskText,
        naturallyIdempotent: KEYED,
      }),
      // Something unknown on the way: a Discovery under the task, which waits for it.
      route('POST /v1/board/tasks/:taskId/unknown', {
        minimum: 'operator',
        caller: 'any',
        capability: fleetUse,
        noStore: true,
        audit: { record: TASK_ACTED_AUDIT },
        guard: taskText,
        naturallyIdempotent: KEYED,
      }),
      route('POST /v1/board/tasks/:taskId/stage', {
        minimum: 'operator',
        caller: 'any',
        capability: fleetUse,
        noStore: true,
        audit: { record: TASK_ACTED_AUDIT },
        guard: taskText,
        naturallyIdempotent: KEYED,
      }),
      // Tasks about one thing become one, and one of them stands by itself again. Who may is decided for every task it names.
      route('POST /v1/board/tasks/:taskId/merge', {
        minimum: 'operator',
        caller: 'any',
        capability: fleetUse,
        noStore: true,
        audit: { record: TASK_ACTED_AUDIT },
        guard: taskText,
        naturallyIdempotent: KEYED,
      }),
      route('POST /v1/board/tasks/:taskId/merge/undo', {
        minimum: 'operator',
        caller: 'any',
        capability: fleetUse,
        noStore: true,
        audit: { record: TASK_ACTED_AUDIT },
        guard: taskText,
        naturallyIdempotent: KEYED,
      }),
      // What its lead says is to happen once its pull requests are merged (`fy task on-merge`): the lead's own word, as a stage move is.
      route('POST /v1/board/tasks/:taskId/on-merge', {
        minimum: 'operator',
        caller: 'any',
        capability: fleetUse,
        noStore: true,
        audit: { record: TASK_ACTED_AUDIT },
        guard: taskText,
        naturallyIdempotent: KEYED,
      }),
      // Which pull requests a ferret follows: its own list, for itself alone.
      route('GET /v1/board/follows', {
        minimum: 'operator',
        caller: 'any',
        noStore: true,
        audit: read,
        guard: { none: 'addresses of pull requests the calling ferret named itself' },
      }),
      route('POST /v1/board/follows', {
        minimum: 'operator',
        caller: 'any',
        capability: fleetUse,
        audit: read,
        guard: { none: 'addresses of pull requests the calling ferret named itself' },
        naturallyIdempotent: 'one row for each ferret and pull request: the same again changes nothing',
      }),
      route('POST /v1/board/follows/end', {
        minimum: 'operator',
        caller: 'any',
        capability: fleetUse,
        audit: read,
        guard: { none: 'addresses of pull requests the calling ferret named itself' },
        naturallyIdempotent: 'one that is ended is not there to end again',
      }),
      // The owner's disposition of a stop the rounds made (more rounds, a new spec, drop it): his alone, so a ferret never reaches it.
      route('POST /v1/board/tasks/:taskId/hold', {
        minimum: 'operator',
        caller: 'person',
        capability: fleetUse,
        noStore: true,
        audit: { record: TASK_ACTED_AUDIT },
        guard: taskText,
        naturallyIdempotent: KEYED,
      }),
      // Work wiring E7b: a topic's tree and live to-do list, a split that moves its top tasks, and the owner's decisions ranked by what they free.
      route('GET /v1/board/topics/:ask', {
        minimum: 'operator',
        caller: 'any',
        capability: fleetUse,
        noStore: true,
        audit: read,
        guard: taskText,
      }),
      route('POST /v1/board/topics/:ask/move', {
        minimum: 'operator',
        caller: 'any',
        capability: fleetUse,
        noStore: true,
        audit: { record: TOPIC_SPLIT_AUDIT },
        guard: taskText,
        naturallyIdempotent:
          'names the tasks and the topic they go to: a task already there is left as it is, so a repeat moves nothing twice',
      }),
      route('GET /v1/board/work/decisions', {
        minimum: 'operator',
        caller: 'any',
        capability: fleetUse,
        noStore: true,
        audit: read,
        guard: taskText,
      }),
      // Work (E3'): a spec is written whole (a new version each time), the yes is said once, a change of mind supersedes. The same grant, audit and keyed replay as any act on a task.
      // Where approval stands now, as the daemon decides it for the stored task: the label and the button of the detail.
      route('GET /v1/board/tasks/:taskId/spec', {
        minimum: 'operator',
        caller: 'any',
        capability: fleetUse,
        noStore: true,
        audit: read,
        guard: taskText,
      }),
      route('PUT /v1/board/tasks/:taskId/spec', {
        minimum: 'operator',
        caller: 'any',
        capability: fleetUse,
        noStore: true,
        audit: { record: TASK_ACTED_AUDIT },
        guard: taskText,
        naturallyIdempotent: KEYED,
      }),
      route('POST /v1/board/tasks/:taskId/spec/approve', {
        minimum: 'operator',
        caller: 'any',
        capability: fleetUse,
        noStore: true,
        audit: { record: TASK_ACTED_AUDIT },
        guard: taskText,
        naturallyIdempotent: KEYED,
      }),
      // A design (what a Discovery can put out): its versions, its pages and pictures, and its yes. Who may act is decided as for the spec.
      route('GET /v1/board/tasks/:taskId/design', {
        minimum: 'operator',
        caller: 'any',
        capability: fleetUse,
        noStore: true,
        audit: read,
        guard: taskText,
      }),
      route('PUT /v1/board/tasks/:taskId/design', {
        minimum: 'operator',
        caller: 'any',
        capability: fleetUse,
        noStore: true,
        audit: { record: TASK_ACTED_AUDIT },
        guard: taskText,
        naturallyIdempotent: 'the request id names the version it made: the same request again answers that version',
      }),
      route('POST /v1/board/tasks/:taskId/design/approve', {
        minimum: 'operator',
        caller: 'any',
        capability: fleetUse,
        noStore: true,
        audit: { record: TASK_ACTED_AUDIT },
        guard: taskText,
        naturallyIdempotent: 'names the version: one that is approved already only brings its task after it',
      }),
      route('POST /v1/board/tasks/:taskId/design/withdraw', {
        minimum: 'operator',
        caller: 'any',
        capability: fleetUse,
        noStore: true,
        audit: { record: TASK_ACTED_AUDIT },
        guard: taskText,
        naturallyIdempotent: 'takes back the version that waits: one that was taken back already is answered as it is',
      }),
      route('POST /v1/board/tasks/:taskId/design/missing', {
        minimum: 'operator',
        caller: 'any',
        capability: fleetUse,
        noStore: true,
        audit: { skip: 'says which pages still have to be sent; nothing is written' },
        guard: taskText,
        naturallyIdempotent: 'a question: nothing is written',
      }),
      route('POST /v1/board/tasks/:taskId/design/read', {
        minimum: 'operator',
        caller: 'person',
        capability: fleetUse,
        noStore: true,
        audit: { skip: 'the owner read a page of a design: it moves nothing' },
        guard: taskText,
        naturallyIdempotent: 'keeps which text of a page was read last: the same again is the same row',
      }),
      route('GET /v1/board/tasks/:taskId/design/comments', {
        minimum: 'operator',
        caller: 'any',
        capability: fleetUse,
        noStore: true,
        audit: read,
        guard: taskText,
      }),
      route('POST /v1/board/tasks/:taskId/design/comments', {
        minimum: 'operator',
        caller: 'person',
        capability: fleetUse,
        noStore: true,
        audit: { skip: 'a comment nobody sees until it is sent' },
        guard: taskText,
        naturallyIdempotent: 'the request id names the comment it made: the same request again answers that one',
      }),
      route('POST /v1/board/tasks/:taskId/design/comments/send', {
        minimum: 'operator',
        caller: 'person',
        capability: fleetUse,
        noStore: true,
        audit: { record: TASK_ACTED_AUDIT },
        guard: taskText,
        naturallyIdempotent: 'sends what was not sent yet: a second time there is nothing left to send',
      }),
      route('POST /v1/board/tasks/:taskId/design/comments/:number/write', {
        minimum: 'operator',
        caller: 'person',
        capability: fleetUse,
        noStore: true,
        audit: { skip: 'words nobody sees until they are sent' },
        guard: taskText,
        naturallyIdempotent: 'the same words again are done already: other unsent words are never replaced unseen',
      }),
      route('POST /v1/board/tasks/:taskId/design/comments/:number/drop', {
        minimum: 'operator',
        caller: 'person',
        capability: fleetUse,
        noStore: true,
        audit: { skip: 'takes away words nobody has seen' },
        guard: taskText,
        naturallyIdempotent: 'takes away the unsent words it names: a second time they are gone, and others stay',
      }),
      route('POST /v1/board/tasks/:taskId/design/comments/:number/settle', {
        minimum: 'operator',
        caller: 'person',
        capability: fleetUse,
        noStore: true,
        audit: { record: TASK_ACTED_AUDIT },
        guard: taskText,
        naturallyIdempotent: 'a settled comment stays settled',
      }),
      route('POST /v1/board/tasks/:taskId/design/comments/:number/say', {
        minimum: 'operator',
        caller: 'any',
        capability: fleetUse,
        noStore: true,
        audit: { record: TASK_ACTED_AUDIT },
        guard: taskText,
        naturallyIdempotent: 'the same words again are the same answer',
      }),
      route('GET /v1/board/tasks/:taskId/design/parts/:sha', {
        minimum: 'operator',
        caller: 'any',
        capability: fleetUse,
        noStore: true,
        audit: read,
        guard: taskText,
      }),
      route('PUT /v1/board/tasks/:taskId/design/parts/:sha', {
        minimum: 'operator',
        caller: 'any',
        capability: fleetUse,
        noStore: true,
        audit: { skip: 'one page or picture, named by its sha-256; the version that names it is recorded' },
        guard: taskText,
        naturallyIdempotent: 'a part is named by the sha-256 of its bytes: the same bytes again are the same part',
      }),
      route('POST /v1/board/tasks/:taskId/supersede', {
        minimum: 'operator',
        caller: 'any',
        capability: fleetUse,
        noStore: true,
        audit: { record: TASK_ACTED_AUDIT },
        guard: taskText,
        naturallyIdempotent: KEYED,
      }),
      route('POST /v1/board/skip', {
        minimum: 'operator',
        caller: 'any',
        capability: fleetUse,
        noStore: true,
        audit: { record: BOARD_SKIPPED_AUDIT },
        guard: taskText,
        naturallyIdempotent: 'sets the ferret’s one skip decision: a repeat rewrites the same decision',
      }),

      // KEPT as names only (docs/security/held-board.md): the app writes each project's id and name, in their order, so kept
      // tasks do not stand under a bare id. The folder and the merge order of the answer are never put on the device.
      route('GET /v1/board/projects', {
        minimum: 'operator',
        caller: 'any',
        keep: true,
        audit: read,
        guard: { none: 'project names and paths only' },
      }),
      // Task counts and a task id: the same grant as the Board's own reads (`GET /v1/board/counts`). A ferret reads the tasks alone.
      route('GET /v1/board/projects/:projectId/needs', {
        minimum: 'operator',
        caller: 'any',
        capability: fleetUse,
        noStore: true,
        audit: read,
        guard: { none: 'two counts and the id of one task or ask' },
      }),
      route('GET /v1/board/projects/:projectId/switch', {
        minimum: 'operator',
        caller: 'any',
        noStore: true,
        audit: read,
        guard: { none: 'a boolean' },
      }),
      route('PUT /v1/board/projects/:projectId/switch', {
        minimum: 'operator',
        caller: 'person',
        capability: fleetConfigure,
        noStore: true,
        audit: { record: BOARD_SWITCHED_AUDIT },
        guard: { none: 'a boolean' },
        naturallyIdempotent: 'sets one boolean: the same value twice leaves the same switch',
      }),
    ],
    agentTools: [
      // Writes one task's progress; the same act as `POST /v1/board/tasks/:taskId` with action `edit`.
      tool('task_progress', {
        minimum: 'authenticated',
        caller: 'any',
        capability: fleetUse,
        audit: { record: TASK_ACTED_AUDIT },
        guard: taskText,
        summary: 'Rewrite one task’s progress (now, doneSoFar, next).',
        input: TaskProgressToolInputSchema,
      }),
    ],
    cli: [
      verb('board', {
        summary: 'the project board',
        args: [],
        options: [
          {
            flag: '--project <name|all>',
            help: "a project's name or id, or `all`; default: the board of the calling session",
          },
          { flag: '--ferret <name>', help: 'only tasks this ferret (callsign or session id) owns or is assigned' },
          { flag: '--mine', help: 'only tasks the calling session owns or is assigned' },
          { flag: '--kind <kind>', help: 'only bug | feature | infra | chore' },
          { flag: '--pr <state>', help: 'only tasks whose PR is none | draft | open | ci_red | merged | released' },
          { flag: '--activity <activity>', help: 'only active | idle | stale | orphaned | blocked' },
          { flag: '--state <state>', help: 'open | closed | dropped | all (default open)' },
          { flag: '--closed', help: 'show the closed tasks, which are hidden by default' },
          {
            flag: '--private',
            help: "show the private tasks (the ferrets' own bookkeeping) instead of the public ones",
          },
          { flag: '--all', help: 'show public and private tasks' },
          { flag: '--query <text>', help: 'only tasks whose id, title, summary or ask contain this text' },
          { flag: '--session <id>', help: 'act as this session instead of the ambient FY_SESSION_ID' },
          { flag: '--json', help: 'print the daemon response as JSON' },
          { flag: '--md', help: 'render the board as markdown' },
        ],
      }),
      verb('board decisions', {
        summary: 'the owner’s open decisions, ranked by how much work each frees',
        args: [],
        options: [
          { withPlugin: 'topics', flag: '--topic <ask>', help: 'only decisions on this topic (T12)' },
          { flag: '--json', help: 'print the daemon response as JSON' },
        ],
      }),
      verb('topic tasks', {
        withPlugin: 'topics',
        summary: 'a topic’s tasks: lanes, counts and the live to-do list',
        args: [{ name: 'topic', help: 'the topic, like T12 (without the #: a shell drops it)' }],
        options: [{ flag: '--json', help: 'print the daemon response as JSON' }],
      }),
      verb('topic split', {
        withPlugin: 'topics',
        summary: 'suggest splitting a topic: raises ONE agenda for the owner (Split / Not now)',
        args: [
          { name: 'topic', help: 'the topic, like T12 (without the #: a shell drops it)' },
          { name: 'tasks', help: 'the top tasks that would move: &F21 &F22', variadic: true },
        ],
        options: [
          { flag: '--title <text>', help: 'what the new topic is called' },
          { flag: '--why <text>', help: 'why it should split: one or two sentences the owner reads' },
          { flag: '--json', help: 'print the daemon response as JSON' },
        ],
      }),
      verb('topic move', {
        withPlugin: 'topics',
        summary: 'move top tasks onto another topic: the owner, or the lead with the owner’s yes',
        args: [
          { name: 'topic', help: 'the topic they leave, like T12 (without the #: a shell drops it)' },
          { name: 'tasks', help: 'the top tasks to move: &F21 &F22', variadic: true },
        ],
        options: [
          { flag: '--to <ask>', help: 'the topic they go to (make it first with fy topic new)' },
          {
            flag: '--agenda <ask>',
            help: 'the agenda the owner answered Split (a ferret needs it; the owner does not)',
          },
          { flag: '--json', help: 'print the daemon response as JSON' },
        ],
      }),
      verb('board history', {
        summary: 'what happened to tasks across a project, newest first',
        args: [],
        options: [
          { flag: '--project <id>', help: 'only this project (its id, or unfiled); default: every project' },
          { withPlugin: 'topics', flag: '--topic <ask>', help: 'only the tasks of this topic (T12)' },
          { flag: '--before <cursor>', help: 'the page after the one that named this cursor' },
          { flag: '--limit <n>', help: 'entries a page holds, 1 to 50 (default 25)' },
          { flag: '--json', help: 'print the daemon response as JSON' },
        ],
      }),
      verb('notice ls', {
        summary: 'pull requests that wait for you or for a ferret below you, each with its number',
        args: [],
        options: [{ flag: '--json', help: 'print the daemon response as JSON' }],
      }),
      verb('notice take', {
        summary:
          'say that you have a task (F12), or what a notice tells you (41): a task while you work and 2 hours more, at most a day; a notice for an hour, then 2, 4, 8, 24',
        args: [{ name: 'number', help: 'the task (F12) or the number of the notice (41), or several', variadic: true }],
        options: [{ flag: '--json', help: 'print the daemon response as JSON' }],
      }),
      verb('notice wait', {
        summary: 'say that you wait on purpose, for how long and why',
        args: [{ name: 'number', help: 'the number of the notice (41), or several', variadic: true }],
        options: [
          { flag: '--until <time>', help: 'how long from now: 30m, 2h (at most 24h)' },
          { flag: '--why <text>', help: 'what you wait for' },
          { flag: '--json', help: 'print the daemon response as JSON' },
        ],
      }),
      verb('board plan', {
        summary: 'what the scheduler would start, pause or leave waiting now; it changes nothing',
        args: [],
        options: [{ flag: '--json', help: 'print the daemon response as JSON' }],
      }),
      verb('board units', {
        summary: 'which tasks one agent builds on one branch (tasks sharing a file or a wait); it changes nothing',
        args: [],
        options: [{ flag: '--json', help: 'print the daemon response as JSON' }],
      }),
      verb('board trains', {
        summary: 'which ready units merge together in each train, and why a unit waits; it changes nothing',
        args: [],
        options: [{ flag: '--json', help: 'print the daemon response as JSON' }],
      }),
      verb('board join', {
        summary: 'preview how a shaped intent fits into the work graph; it changes nothing',
        args: [{ name: 'id', help: 'the shaped intent task, like &F21' }],
        options: [
          { flag: '--json', help: 'print the daemon response as JSON' },
          {
            flag: '--replaces <ids>',
            help: 'propose replacements as the verified lead or owner (comma-separated ids)',
          },
          { flag: '--reason <text>', help: 'why this intent replaces their goal' },
        ],
      }),
      verb('board status', {
        summary: 'whether this project uses the board',
        args: [],
        options: [
          { flag: '--project <name>', help: "the project's name or id; default: the board of the calling session" },
          { flag: '--json', help: 'print the daemon response as JSON' },
        ],
      }),
      verb('board on', {
        summary: 'switch this project’s board on; only the owner',
        args: [],
        options: [
          { flag: '--project <name>', help: "the project's name or id; default: the board of the calling session" },
          { flag: '--json', help: 'print the daemon response as JSON' },
        ],
      }),
      verb('board off', {
        summary: 'switch this project’s board off; only the owner',
        args: [],
        options: [
          { flag: '--project <name>', help: "the project's name or id; default: the board of the calling session" },
          { flag: '--json', help: 'print the daemon response as JSON' },
        ],
      }),
      verb('task mode', {
        summary: 'switch work mode for a ferret: whether it may make tasks of its own',
        args: [{ name: 'mode', help: 'on or off', optional: true }],
        options: [{ flag: '--ferret <id>', help: 'the ferret to read or switch' }],
      }),
      verb('task new', {
        summary: 'make a task',
        args: [
          { name: 'title', help: 'the title, if you would rather not repeat --title', optional: true, variadic: true },
        ],
        options: [
          { flag: '--session <id>', help: 'act as this session instead of the ambient FY_SESSION_ID' },
          { flag: '--json', help: 'print the daemon response as JSON' },
          { flag: '-k, --kind <kind>', help: 'one of bug | feature | infra | chore' },
          {
            flag: '-t, --title <title>',
            help: 'Keep the task title to 5 words or fewer; move scope and implementation detail into the description.',
          },
          { flag: '--summary <line>', help: 'one line for the task face' },
          { flag: '--ask <text>', help: "the human's words, verbatim (- reads it from standard input)" },
          { flag: '--ask-source <link>', help: 'where those words came from' },
          {
            flag: '--premise <point>',
            help: 'why this work exists; a plain line, no leading "- " (repeat for more points) (default: [])',
          },
          {
            flag: '--context <point>',
            help: 'what a newcomer needs to know; a plain line, no leading "- " (repeat for more points) (default: [])',
          },
          { flag: '--term <term=meaning>', help: 'a glossary entry (repeatable) (default: [])' },
          { flag: '--brief <text>', help: 'the full description or plan' },
          { flag: '--brief-file <path>', help: 'read the brief from a file instead' },
          {
            flag: '--how-to-test <md>',
            help: 'how the owner checks it before Done (markdown, a numbered list): where to go, what to do, what they should see',
          },
          { flag: '--how-to-test-file <path>', help: 'read How to test from a file instead' },
          { flag: '--depends-on <id>', help: 'a task this one waits on (repeatable) (default: [])' },
          {
            flag: '--parent <id>',
            help: "the task this one is part of; a sub-task is private, so never for the owner's asks",
          },
          {
            flag: '--approval <id>',
            help: `where the board is off: your answered "Track this on the board?" item (${askReference('A12')}) the owner said Yes to`,
            withPlugin: 'agenda',
          },
          {
            flag: '--thread <id>',
            help: `the open thread on your agenda (${askReference('A12')}) this task carries out (the owner is already asked there, so the task is your own errand), or your topic (T12) it belongs to`,
            withPlugin: 'agenda',
          },
          { flag: '--assignee <who>', help: 'the ferret doing it: a callsign or a session id' },
          { flag: '--project <name>', help: 'the board to create it on; default: the board of the calling session' },
          {
            flag: '--file <path>',
            help: "a file or folder the work will touch (repeatable); overlapping an open task's claim queues this task's merge behind it (default: [])",
          },
          { flag: '--pr <url>', help: 'a pull request link (repeatable) (default: [])' },
          { flag: '--branch <branch>', help: 'the branch it is built on' },
          { flag: '--doc <path>', help: 'a document link (repeatable) (default: [])' },
          { flag: '--related <id>', help: 'a task this belongs to: add it there as a note and create nothing' },
          { flag: '--new', help: 'create even if a task on the same thing exists' },
          {
            flag: '--private',
            help: "a ferret's own bookkeeping: off the default board (default for a task an agent asked for)",
          },
          {
            flag: '--public',
            help: 'a task the owner sees on the default board (default for a task a person asked for)',
          },
          {
            flag: '--broad <why>',
            help: 'create a task that gathers several outcomes, saying why it must be one task',
          },
        ],
      }),
      verb('task show', {
        summary: 'one task; --yaml for the whole of it',
        args: [{ name: 'id', help: 'the task id: &F21 (or F21)' }],
        options: [
          { flag: '--session <id>', help: 'act as this session instead of the ambient FY_SESSION_ID' },
          { flag: '--json', help: 'print the daemon response as JSON' },
          { flag: '--yaml', help: 'print the editable document `task patch` takes back, with its revision' },
          { flag: '--itself', help: 'a task that was joined into another one: this one, not the one it leads to' },
        ],
      }),
      verb('task triage', {
        summary: 'write a task’s triage: its kind, size, risk and how clear it is; --new makes the task too',
        args: [{ name: 'id', optional: true, help: 'the task id: &F21 (or F21); none with --new' }],
        options: [
          { flag: '--new', help: 'make the task from the owner’s newest message to you and triage it, in one step' },
          {
            flag: '--ask <words>',
            help: 'with --new: the words of the wish, copied from a message of the owner’s (- reads it from standard input)',
          },
          {
            flag: '--another <why>',
            help: 'with --new: why it is another thing than the open task it was told to look like',
          },
          { flag: '--session <id>', help: 'act as this session instead of the ambient FY_SESSION_ID' },
          { flag: '--json', help: 'print the daemon response as JSON' },
          {
            flag: '-f, --file <path>',
            help: 'read the whole triage record from a YAML or JSON file (- reads standard input)',
          },
          {
            flag: '--kind <kind>',
            help: 'one of discovery | make | act | watch (discovery finds something out and changes nothing; a change of files is always make; act is something outside the files: delete, send, go live)',
          },
          { flag: '--size <size>', help: 'one of tiny | small | medium | large' },
          {
            flag: '--risk <level>',
            help: 'one of low | medium | high; risk outranks size; the sign-in, money, deleting and going live are never low',
          },
          {
            flag: '--tag <tag>',
            help: 'a risk tag: data | security | money | prod | contract | hard-to-undo | multi-repo (repeatable) (default: [])',
          },
          {
            flag: '--no <question>',
            help: 'a clarity question answered NO (every other one is yes): doneCheckable | placeKnown | approachKnown | inputsReachable | noBlockingUnknowns | easyToUndo (repeatable) (default: [])',
          },
          {
            flag: '--goal-unclear',
            help: 'the goal itself is unclear (with a no on doneCheckable or noBlockingUnknowns: vague)',
          },
          {
            flag: '--assume <text>',
            help: 'an assumption that does not block the work, at most 80 characters (repeatable) (default: [])',
          },
          {
            flag: '--assume-blocking <text>',
            help: 'an assumption the work cannot go on without, at most 80 characters (repeatable) (default: [])',
          },
          {
            flag: '--discovery <inquiry>',
            help: 'an inquiry discovery must run: investigation | survey | scoping | evaluation | spike | risk-review (repeatable) (default: [])',
          },
          { flag: '--emergency', help: 'prod is down, data is being lost or a secret leaked: mitigate first' },
          {
            flag: '--perf <parameter>',
            help: 'a performance parameter, most important first (repeatable) (default: [])',
          },
          { flag: '--perf-mode <mode>', help: 'absolute (a number) or felt (how it feels); default absolute' },
          {
            flag: '--title <text>',
            help: 'name the task in 2 to 5 words; taken only while its title is still cut from the first words of the wish',
          },
          {
            flag: '--topic <topic>',
            help: 'the topic of yours the task belongs to (T12), when the wish names one or continues one; only while the task stands on none',
          },
          {
            flag: '--less-risk <why>',
            help: 'a next task of a Discovery only: why it risks less than the triage of the wish it came out of said',
          },
        ],
      }),
      verb('task answer', {
        summary: 'end a Discovery: what you found, and the tasks that come out of it',
        args: [{ name: 'id', help: 'the Discovery: &F21 (or F21)' }],
        options: [
          { flag: '--session <id>', help: 'act as this session instead of the ambient FY_SESSION_ID' },
          { flag: '--json', help: 'print the daemon response as JSON' },
          {
            flag: '--text <answer>',
            help: 'what was found, in plain words (Markdown) (- reads it from standard input)',
          },
          {
            flag: '--next <task>',
            help: 'a next task: "<discovery | make | act | watch> | <title of 2 to 5 words> | <what it changes, one line>" (repeatable) (default: [])',
          },
          {
            flag: '-f, --file <path>',
            help: 'read it from a YAML or JSON file: answer, and next with kind, title and change (- reads standard input)',
          },
        ],
      }),
      verb('task unknown', {
        summary: 'something unknown stops the work: make a Discovery for it, and the task waits for its answer',
        args: [
          { name: 'id', help: 'the task you work on: &F21 (or F21)' },
          { name: 'question', help: 'what nobody knows yet, as one question' },
        ],
        options: [
          { flag: '--session <id>', help: 'act as this session instead of the ambient FY_SESSION_ID' },
          { flag: '--json', help: 'print the daemon response as JSON' },
          { flag: '--size <size>', help: 'one of tiny | small | medium | large (default: small)' },
        ],
      }),
      verb('task stage', {
        summary:
          'move a task to another stage (triage, discovery, spec, plans, work, built, proven, done, parked, stalled)',
        args: [
          { name: 'id', help: 'the task id: &F21 (or F21)' },
          { name: 'stage', help: 'the stage to move to' },
        ],
        options: [
          { flag: '--session <id>', help: 'act as this session instead of the ambient FY_SESSION_ID' },
          { flag: '--json', help: 'print the daemon response as JSON' },
          { flag: '--reason <why>', help: 'why it moved; the history keeps this (- reads it from standard input)' },
          { flag: '--clear', help: 'while in discovery: it ended clear (every blocking assumption settled)' },
          {
            flag: '--settle <assumption>',
            help: 'while in discovery: an assumption settled, by its exact text (repeatable) (default: [])',
          },
          {
            flag: '--discovery-file <path>',
            help: 'while in discovery: what it found, as YAML or JSON: outcome (clear, inconclusive or fanned-out), settle and add',
          },
        ],
      }),
      verb('task design', {
        summary:
          'hand over a design (what a Discovery can end with) from a folder of pages, or read, get or take one back',
        args: [{ name: 'id', help: 'the task id: &F21 (or F21)', optional: true }],
        options: [
          { flag: '--session <id>', help: 'act as this session instead of the ambient FY_SESSION_ID' },
          { flag: '--json', help: 'print the daemon response as JSON' },
          {
            flag: '--from <folder>',
            help: 'a new version from this folder: one <name>.md for each page, pages.yaml for groups and order, pictures/',
          },
          { flag: '--draft', help: 'with --from: show it, and ask nobody for a yes' },
          { flag: '--check <folder>', help: 'look the folder over and send nothing' },
          { flag: '--get <folder>', help: 'write the design into a new folder: the approved version, else the newest' },
          { flag: '--version <n>', help: 'read or get this version' },
          { flag: '--withdraw <why>', help: 'take back the version that waits' },
        ],
      }),
      verb('task comments', {
        summary: 'read what the owner wrote on the pages of a design, or answer one comment',
        args: [
          { name: 'id', help: 'the task id: &F21 (or F21)' },
          {
            name: 'words',
            help: 'with --answer: what you did, or why not (- reads it from standard input)',
            optional: true,
          },
        ],
        options: [
          { flag: '--session <id>', help: 'act as this session instead of the ambient FY_SESSION_ID' },
          { flag: '--json', help: 'print the daemon response as JSON' },
          { flag: '--answer <number>', help: 'answer this comment with the words' },
          { flag: '--all', help: 'the settled ones too' },
        ],
      }),
      verb('task spec', {
        summary: 'write a task’s spec (a new version) from a Markdown file, or print the template to fill in',
        args: [{ name: 'id', help: 'the task id: &F21 (or F21)', optional: true }],
        options: [
          { flag: '--session <id>', help: 'act as this session instead of the ambient FY_SESSION_ID' },
          { flag: '--json', help: 'print the daemon response as JSON' },
          { flag: '-f, --file <path>', help: 'the spec as Markdown (- reads standard input)' },
          {
            flag: '--template <kind>',
            help: 'print the spec template of a kind (discovery | make | act | watch), or of a tiny task (tiny: three lines), and write nothing',
          },
          { flag: '--open-work [all]', help: 'print the open tasks this plan must fit; `all` lifts the cut' },
        ],
      }),
      verb('task approve', {
        summary: 'say yes to a task’s spec or design: the ferret that leads the task, or the owner',
        args: [{ name: 'id', help: 'the task id: &F21 (or F21)' }],
        options: [
          { flag: '--session <id>', help: 'act as this session instead of the ambient FY_SESSION_ID' },
          { flag: '--json', help: 'print the daemon response as JSON' },
          { flag: '--version <n>', help: 'the spec version you read (refused when the task holds another)' },
          { flag: '--design', help: 'the yes to its design, not to its spec' },
          { flag: '--note <why>', help: 'who read it, and why it is right: a line in the task’s story' },
        ],
      }),
      verb('task supersede', {
        summary: 'a change of mind: the owner’s new words replace an approved spec with its next version',
        args: [{ name: 'id', help: 'the task id: &F21 (or F21)' }],
        options: [
          { flag: '--session <id>', help: 'act as this session instead of the ambient FY_SESSION_ID' },
          { flag: '--json', help: 'print the daemon response as JSON' },
          {
            flag: '--words <text>',
            help: 'the new words that contradict the approved spec (- reads it from standard input)',
          },
          { flag: '-f, --file <path>', help: 'the new spec as Markdown (the old text is kept when left out)' },
        ],
      }),
      verb('task progress', {
        summary: 'write a task’s progress: now, done so far, next',
        args: [{ name: 'id', help: 'the task, like &F21' }],
        options: [
          {
            flag: '--file <path>',
            help: 'read the progress from a YAML or JSON file (- reads standard input)',
            hidden: true,
          },
          { flag: '--now <text>', help: 'what is happening right now' },
          { flag: '--done <text>', help: 'what is done so far; repeat for more' },
          { flag: '--next <text>', help: 'what comes next; repeat for more' },
          { flag: '--json', help: 'print the answer as JSON' },
        ],
      }),
      verb('task focus', {
        summary: 'make this ferret’s task the one it works on',
        args: [{ name: 'id', help: 'the task id: &F21 (or F21)' }],
        options: [
          { flag: '--session <id>', help: 'act as this session instead of the ambient FY_SESSION_ID' },
          { flag: '--json', help: 'print the daemon response as JSON' },
        ],
      }),
      verb('task skip', {
        summary: 'say this ferret needs no task, with a reason',
        args: [
          {
            name: 'why',
            help: 'why: chit-chat, or the owner said not to track it (- reads it from standard input)',
            variadic: true,
          },
        ],
        options: [
          { flag: '--session <id>', help: 'act as this session instead of the ambient FY_SESSION_ID' },
          { flag: '--json', help: 'print the daemon response as JSON' },
        ],
      }),
      verb('task block', {
        summary: 'block a task on something outside, or (with --kind) on a kind of wait',
        args: [
          { name: 'id', help: 'the task id: &F21 (or F21)' },
          { name: 'why', help: 'what it is waiting on', variadic: true },
        ],
        options: [
          { flag: '--session <id>', help: 'act as this session instead of the ambient FY_SESSION_ID' },
          { flag: '--json', help: 'print the daemon response as JSON' },
          {
            flag: '--kind <kind>',
            help: 'a block kind: build-after, decision, owner-action, someone-else, or your own',
          },
          { flag: '--on <task>', help: 'with --kind: the task it waits on (else it waits on the world)' },
          {
            flag: '--freed-by <event>',
            help: 'what frees it: approved | built | proven | done | released | merged, or your own',
          },
          { flag: '--nudge <date>', help: 'when its lead is told that it is still open (an ISO instant)' },
        ],
      }),
      verb('task snooze', {
        summary: 'put a task aside until a time: its lead is told when it has come',
        args: [
          { name: 'id', help: 'the task id: &F21 (or F21)' },
          { name: 'why', help: 'why it waits', variadic: true, optional: true },
        ],
        options: [
          { flag: '--until <date>', help: 'when it comes back (an ISO instant)' },
          { flag: '--session <id>', help: 'act as this session instead of the ambient FY_SESSION_ID' },
          { flag: '--json', help: 'print the daemon response as JSON' },
        ],
      }),
      verb('task unblock', {
        summary: 'clear a block',
        args: [{ name: 'id', help: 'the task id: &F21 (or F21)' }],
        options: [
          { flag: '--session <id>', help: 'act as this session instead of the ambient FY_SESSION_ID' },
          { flag: '--json', help: 'print the daemon response as JSON' },
          { flag: '--reason <why>', help: 'what changed' },
          { flag: '--kind <kind>', help: 'clear the open block of this kind' },
          { flag: '--on <task>', help: 'with --kind: the task it waited on' },
        ],
      }),
      verb('task depend', {
        summary: 'a task waits on another until it ships, is released, or another kind of event',
        args: [
          { name: 'id', help: 'the task id: &F21 (or F21)' },
          { name: 'dependency', help: 'the task it waits on' },
        ],
        options: [
          { flag: '--session <id>', help: 'act as this session instead of the ambient FY_SESSION_ID' },
          { flag: '--json', help: 'print the daemon response as JSON' },
          {
            flag: '--until <kind>',
            help: 'shipped (default) | released | a block kind: spec-after, build-after, proven-after, done-after, release-after',
          },
          { flag: '--freed-by <event>', help: "what frees it, when the kind's own event is not meant" },
          { flag: '--override <why>', help: 'owner only: let it advance although the dependency is not done' },
        ],
      }),
      verb('task on-merge', {
        summary: 'say before where a task goes once its pull requests are merged (its lead alone)',
        args: [
          { name: 'id', help: 'the task id: &F21 (or F21)' },
          { name: 'to', help: 'the stage it goes to: built, proven, done …', optional: true },
        ],
        options: [
          { flag: '--session <id>', help: 'act as this session instead of the ambient FY_SESSION_ID' },
          { flag: '--json', help: 'print the daemon response as JSON' },
          { flag: '--from <stage>', help: 'only when it stands there then (default: where it stands now)' },
          { flag: '--pr <url>', help: 'when this one is merged, whatever the others do (default: the last open one)' },
          { flag: '--off', help: 'take it back' },
        ],
      }),
      verb('notice follow', {
        summary: 'hear of a PR, also of one on no task; with no address: what you follow',
        args: [{ name: 'pr-url', help: 'the PR, https://github.com/<owner>/<repo>/pull/<n>', optional: true }],
        options: [
          { flag: '--session <id>', help: 'act as this session instead of the ambient FY_SESSION_ID' },
          { flag: '--json', help: 'print the daemon response as JSON' },
          { flag: '--on <events>', help: 'merged,closed,checks,review,comment (default: the first three)' },
        ],
      }),
      verb('notice unfollow', {
        summary: 'follow a PR no more',
        args: [{ name: 'pr-url', help: 'the PR, https://github.com/<owner>/<repo>/pull/<n>' }],
        options: [
          { flag: '--session <id>', help: 'act as this session instead of the ambient FY_SESSION_ID' },
          { flag: '--json', help: 'print the daemon response as JSON' },
        ],
      }),
      verb('task undepend', {
        summary: 'remove a dependency',
        args: [
          { name: 'id', help: 'the task id: &F21 (or F21)' },
          { name: 'dependency', help: 'the task it no longer waits on' },
        ],
        options: [
          { flag: '--session <id>', help: 'act as this session instead of the ambient FY_SESSION_ID' },
          { flag: '--json', help: 'print the daemon response as JSON' },
          { flag: '--reason <why>', help: 'why the dependency goes away' },
        ],
      }),
      verb('task drop', {
        summary: 'drop a task, with a reason',
        args: [{ name: 'id', help: 'the task id: &F21 (or F21)' }],
        options: [
          { flag: '--session <id>', help: 'act as this session instead of the ambient FY_SESSION_ID' },
          { flag: '--json', help: 'print the daemon response as JSON' },
          {
            flag: '--reason <why>',
            help: 'why it is dropped; the history keeps this (- reads it from standard input)',
          },
        ],
      }),
      verb('task bring-back', {
        summary:
          'bring a dropped task back where it was (who dropped it, a lead of the task, or the owner; one the owner dropped: the owner alone)',
        args: [{ name: 'id', help: 'the task id: &F21 (or F21)' }],
        options: [
          { flag: '--session <id>', help: 'act as this session instead of the ambient FY_SESSION_ID' },
          { flag: '--json', help: 'print the daemon response as JSON' },
          { flag: '--reason <why>', help: 'why it is back; the history keeps this (- reads it from standard input)' },
        ],
      }),
      verb('task clarify', {
        summary: 'add a clarification to a task',
        args: [
          { name: 'id', help: 'the task id: &F21 (or F21)' },
          { name: 'text', help: 'the clarification, verbatim (- reads it from standard input)', variadic: true },
        ],
        options: [
          { flag: '--session <id>', help: 'act as this session instead of the ambient FY_SESSION_ID' },
          { flag: '--json', help: 'print the daemon response as JSON' },
          { flag: '--source <link>', help: 'where it came from' },
        ],
      }),
      verb('task link', {
        summary: 'link a PR, branch, commit or doc',
        args: [{ name: 'id', help: 'the task id: &F21 (or F21)' }],
        options: [
          { flag: '--session <id>', help: 'act as this session instead of the ambient FY_SESSION_ID' },
          { flag: '--json', help: 'print the daemon response as JSON' },
          { flag: '--pr <url>', help: 'a pull request' },
          { flag: '--branch <branch>', help: 'the branch' },
          { flag: '--commit <sha>', help: 'a commit' },
          { flag: '--doc <path>', help: 'a document' },
        ],
      }),
      verb('task assign', {
        summary: 'give a task to a ferret',
        args: [
          { name: 'id', help: 'the task id: &F21 (or F21)' },
          { name: 'who', help: 'the ferret: a callsign or a session id', optional: true },
        ],
        options: [
          { flag: '--session <id>', help: 'act as this session instead of the ambient FY_SESSION_ID' },
          { flag: '--json', help: 'print the daemon response as JSON' },
          { flag: '--none', help: 'unassign instead' },
        ],
      }),
      verb('task claim', {
        summary: 'take a task for this ferret',
        args: [{ name: 'id', help: 'the task id: &F21 (or F21)' }],
        options: [
          { flag: '--session <id>', help: 'act as this session instead of the ambient FY_SESSION_ID' },
          { flag: '--json', help: 'print the daemon response as JSON' },
        ],
      }),
      verb('task adopt', {
        summary: 'take over a task whose ferret is gone',
        args: [{ name: 'id', help: 'the task id: &F21 (or F21)' }],
        options: [
          { flag: '--session <id>', help: 'act as this session instead of the ambient FY_SESSION_ID' },
          { flag: '--json', help: 'print the daemon response as JSON' },
          { flag: '--reason <why>', help: 'why you take it; kept in its history' },
        ],
      }),
      verb('task note', {
        summary: 'add a note to a task’s transcript',
        args: [
          { name: 'id', help: 'the task id: &F21 (or F21)' },
          { name: 'text', help: 'what to record (- reads it from standard input)', variadic: true },
        ],
        options: [
          { flag: '--session <id>', help: 'act as this session instead of the ambient FY_SESSION_ID' },
          { flag: '--json', help: 'print the daemon response as JSON' },
        ],
      }),
      verb('task order', {
        summary: 'place a task in its lane',
        args: [
          { name: 'id', help: 'the task id: &F21 (or F21)' },
          { name: 'rank', help: 'a whole number', optional: true },
        ],
        options: [
          { flag: '--session <id>', help: 'act as this session instead of the ambient FY_SESSION_ID' },
          { flag: '--json', help: 'print the daemon response as JSON' },
          { flag: '--none', help: 'clear the rank instead' },
        ],
      }),
      verb('task reparent', {
        summary: 'move a task under another task',
        args: [{ name: 'id', help: 'the task id: &F21 (or F21)' }],
        options: [
          { flag: '--session <id>', help: 'act as this session instead of the ambient FY_SESSION_ID' },
          { flag: '--json', help: 'print the daemon response as JSON' },
          { flag: '--parent <id>', help: 'the task it goes under: &F21 (or F21)' },
          { flag: '--none', help: 'make it a top-level task instead' },
          { flag: '--reason <why>', help: 'why it moves; kept in its history' },
        ],
      }),
      verb('task file', {
        summary: 'claim a file for a task',
        args: [
          { name: 'id', help: 'the task id: &F21 (or F21)' },
          { name: 'path', help: 'the file or folder being claimed, relative to the repository' },
        ],
        options: [
          { flag: '--session <id>', help: 'act as this session instead of the ambient FY_SESSION_ID' },
          { flag: '--json', help: 'print the daemon response as JSON' },
          { flag: '--remove', help: 'release the claim instead of taking it' },
          { flag: '--reason <why>', help: 'optional context' },
        ],
      }),
      verb('task merge', {
        summary: 'join tasks about one thing into one, or take a join back',
        args: [{ name: 'from', optional: true, variadic: true, help: 'the tasks that go: &F8 &F9 (or F8 F9)' }],
        options: [
          { flag: '--session <id>', help: 'act as this session instead of the ambient FY_SESSION_ID' },
          { flag: '--json', help: 'print the daemon response as JSON' },
          { flag: '--into <id>', help: 'the task that goes on: &F2 (or F2)' },
          { flag: '--why <reason>', help: 'why they are one; everybody who opens the old number reads it' },
          { flag: '--undo <id>', help: 'take a join back, for 30 days: this task stands by itself again' },
        ],
      }),
      verb('task merge-gate', {
        summary: 'what a PR waits on before it may merge',
        args: [{ name: 'pr-url', help: 'the pull request, https://github.com/<owner>/<repo>/pull/<n>' }],
      }),
      verb('task edit', {
        summary: 'edit a task’s text fields',
        args: [{ name: 'id', help: 'the task id: &F21 (or F21)' }],
        options: [
          { flag: '--session <id>', help: 'act as this session instead of the ambient FY_SESSION_ID' },
          { flag: '--json', help: 'print the daemon response as JSON' },
          {
            flag: '--title <title>',
            help: 'Keep the task title to 5 words or fewer; move scope and implementation detail into the description.',
          },
          { flag: '--summary <line>', help: 'one line for the task face' },
          {
            flag: '--premise <point>',
            help: 'replace why this work exists; a plain line, no leading "- " (repeat for more points) (default: [])',
          },
          {
            flag: '--context <point>',
            help: 'replace what a newcomer needs to know; a plain line, no leading "- " (repeat for more points) (default: [])',
          },
          { flag: '--term <term=meaning>', help: 'replace the glossary with these entries (repeatable) (default: [])' },
          { flag: '--brief <text>', help: 'the full description or plan' },
          { flag: '--brief-file <path>', help: 'read the brief from a file instead' },
          {
            flag: '--how-to-test <md>',
            help: 'how the owner checks it before Done (markdown, a numbered list): where to go, what to do, what they should see',
          },
          { flag: '--how-to-test-file <path>', help: 'read How to test from a file instead' },
          {
            flag: '--status-now <md>',
            help: "the task's status, Now: what is happening this moment (markdown); replaces that part, the others stay",
          },
          {
            flag: '--status-done <md>',
            help: "the task's status, Done so far: what is implemented, one bullet each with its PR link (markdown); replaces that part",
          },
          {
            flag: '--status-next <md>',
            help: "the task's status, Next: what comes after, in order (markdown); replaces that part",
          },
          {
            flag: '--status-file <path>',
            help: "the task's current state, rewritten whole, from YAML or JSON { now, doneSoFar, next } (`-` reads stdin): **Now** / **Done so far** (PR links) / **Next** (markdown)",
          },
          {
            flag: '--visibility <public|private>',
            help: "who sees it on the default board; only the owner hides the owner's ask",
          },
        ],
      }),
      verb('task patch', {
        summary: 'edit a task from a file',
        args: [{ name: 'id', help: 'the task id: &F21 (or F21)' }],
        options: [
          { flag: '--session <id>', help: 'act as this session instead of the ambient FY_SESSION_ID' },
          { flag: '--json', help: 'print the daemon response as JSON' },
          { flag: '-f, --file <path>', help: 'the YAML or JSON document; - (the default) reads standard input' },
        ],
      }),
      verb('task refile', {
        summary: 'move a task to another project’s board',
        args: [{ name: 'id', help: 'the task id: &F21 (or F21)' }],
        options: [
          { flag: '--session <id>', help: 'act as this session instead of the ambient FY_SESSION_ID' },
          { flag: '--json', help: 'print the daemon response as JSON' },
          { flag: '--project <name>', help: 'the board it moves to' },
          { flag: '--reason <why>', help: 'why it moves' },
        ],
      }),
    ],
    app: [
      appAction('task.start', { on: 'task', label: 'Start a ferret', calls: 'POST /v1/board/tasks/:taskId/start' }),
    ],
  },

  ui: {
    screens: [
      // No menu entry: the Board is in each project (its page) and beside the ferret; its address still works.
      screen('board', { path: 'board/:project?' }),
      screen('task', { path: 'task/:id' }),
      // Links to the old address sit in transcripts and agenda text: the screen stays, and sends the reader to `task/:id`.
      screen('card', { path: 'card/:id' }),
    ],
    panels: [
      panel('ferret.side', { id: 'cards-of-ferret', order: 20 }),
      panel(CONVERSATION_MODES_SLOT, { id: 'ferret-work-mode', order: 20 }),
      panel('card.detail', { id: 'card-progress', order: 10 }),
      // The Agenda's topic page (Work E16): the topic's tasks in the nine lanes, and its health line (`app/views/topic-tasks.tsx`).
      panel(TOPIC_TASKS_SLOT, { id: 'topic-tasks', order: 10 }),
      panel(TOPIC_HEALTH_SLOT, { id: 'topic-health', order: 10 }),
      // The spec gate on a Decisions row of that page: the version a spec waits on and the owner's Approve (`app/views/spec-gate.tsx`).
      panel(DECISION_ACTION_SLOT, { id: 'decision-action', order: 10 }),
      // The spec and the cards of an item's `from-work` tab (`app/views/item-work.tsx`); the slot is written as the Agenda names it.
      panel('agenda.item-work', { id: 'item-work', order: 10 }),
      // Over the box of an item whose own ferret does not run: who has its task now (`app/views/who-has-it.tsx`).
      panel(CONVERSATION_RESTING_SLOT, { id: 'who-has-it', order: 10 }),
    ],
    settings: [settingsTab('board', { icon: 'columns', group: 'agent-settings', label: 'Board', order: 40 })],
    renderers: [
      renderer('reference', { prefix: '&' }),
      // A `task` or `board` block in chat (Conversation's fence): the mini board and its lanes, from this board.
      renderer('reference', { prefix: '&board' }),
    ],
  },

  data: {
    state: [
      CARDS,
      BOARDS,
      DEFAULT_ON,
      SWEEP,
      HELD_LINES,
      LEAD_NEWS,
      PULL_NOTICES,
      ANSWERS,
      REVIEWS,
      LOOPS,
      GITHUB,
      PULLS,
      PLANNING_SKILL,
      MODES,
      DesignsDbFile,
      DesignPartsState,
    ],
    config: [BOARD_CONFIG],
    readModels: ['tasks', 'progress', 'lanes'],
    publishes: [CardMoved, BoardChanged],
    // `board.task-work-started`: something of another plugin now works on a task, so the topic it hangs on is brought back if it was archived.
    subscribes: [AskAnsweredV2, AsksChangedV2, TaskWorkStarted],
  },

  hooks: {
    takes: [
      { hook: StartDecide, priority: 60 },
      { hook: SitrepLines, priority: 50 },
      // The turn-end checks (D2 #12); Ferrets' `ferret.started` (its task), `ferret.done` (noted on it) and `ferret.changed` (archived: its steps leave).
      { hook: TurnEnded },
      { hook: FerretStarted },
      { hook: FerretDone },
      { hook: FerretChanged },
      // Board's tasks are work Conversation's search finds (`search.sources`).
      { hook: SearchSources },
      // The `&` menu of a ferret's composer: its tasks (reference.catalog, lead ruling 2026-11-07). Asked only when Conversation is on.
      { hook: ReferenceCatalog, key: '&' },
      // The session archive's keep rule (Ferrets' `session.archive-keeps`): every task, so a ferret on one in flight stays live.
      { hook: ArchiveKeeps },
      // What a ferret hears beside a message of the owner's, and before it hands work over with no triaged task.
      { hook: FerretWorkRules },
      // Asks reads a ferret's focus task (`agenda.context`) and how many tasks still run on a topic before it archives it (`topic.activity`).
      { hook: AgendaContext, key: 'board' },
      { hook: TopicActivity, key: 'board' },
      // What a launch's compaction texts say of a ferret's task: Board's words, added while Board is on (`compaction` part).
      { hook: LaunchParts },
    ],
    // The live ferrets of a task's rounds, for the planner's capacity, and the takers of the scheduler's orders for work no single
    // ferret holds (a make task's rounds, a watch's timer): Board DECLARES both and Loops contributes them.
    offers: [
      { hook: CardMoving, timeoutMs: 200 },
      { hook: Course },
      { hook: RoundRoles },
      { hook: WorkDispatch },
      { hook: LoopNowSources },
    ],
  },

  // A lead reads the whole rule; a helper (a sub-ferret) reads only its task lines. Both are Board's words, so with
  // Board off (the `work` switch) a ferret is told nothing of tasks. The roles are exclusive, so one id serves both.
  instructions: [
    // Tasks only: no word of a loop, an item or a topic; a text about two is given only where both run.
    // How work goes stands right behind where the owner reads (the agenda's 0): the first words about work, for a lead and for a helper.
    { id: 'board', text: 'instructions/board.md', when: { role: 'lead' }, order: 1 },
    {
      id: 'tasks-agenda',
      text: 'instructions/tasks-agenda.md',
      when: { role: 'lead', background: false, withPlugin: 'agenda' },
    },
    { id: 'tasks-chat', text: 'instructions/tasks-chat.md', when: { role: 'lead', withoutPlugin: 'agenda' } },
    { id: 'tasks-topics', text: 'instructions/tasks-topics.md', when: { role: 'lead', withPlugin: 'topics' } },
    { id: 'board', text: 'instructions/board-helper.md', when: { role: 'helper' }, order: 1 },
  ],
  doctor: ['board-store'],
  // The cards' database runs on this thread: `fyd --check` starts and stops it.
  workers: ['board-db', 'designs-db'],
  // `shareTrees`: the planning skill's folder is shared with every launch. `work`: only the time of an uncommitted file is read (change-read.ts).
  // `checkDirectory`: the owner's home folder is resolved through its links (`resolvedHome`) so Board judges the home project as Projects does.
  permissions: {
    roots: ['work'],
    shareTrees: true,
    network: ['api.github.com'],
    spawn: ['gh', 'git', 'ssh'],
    secrets: [],
    checkDirectory: true,
  },
});
