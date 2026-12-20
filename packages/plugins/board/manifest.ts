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
  FerretChanged,
  FerretStarted,
  FerretsPort,
  LaunchParts,
  SitrepLines,
  StartDecide,
} from '@ferretry/core-ferrets/contract';
import { ConversationPort, ReferenceCatalog, SearchSources, TurnEnded } from '@ferretry/plugin-conversation/contract';
import { LoopsWatchStartedV1 } from '@ferretry/plugin-loops/contract';
import { UsagePort } from '@ferretry/plugin-usage/contract';
import { BoardDbFile } from './contract/board-db.ts';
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
  TASK_STARTED_AUDIT,
  TOPIC_SPLIT_AUDIT,
  CardProgressToolInputSchema,
  TaskProgressToolInputSchema,
  CardMoved,
  CardMoving,
  RoundRoles,
  WorkDispatch,
  cap,
  formerPath,
  GithubFileSchema,
  LANES_CHANGED_AUDIT,
  AnswersFileSchema,
  SweepFileSchema,
  TOPIC_TASKS_SLOT,
  TOPIC_HEALTH_SLOT,
  DECISION_ACTION_SLOT,
} from './contract/index.ts';

// state/board/ (§9.2). A task is one file; a collection path holds one `*`.
// The cards, their events, links and the id counter are ONE sqlite file on a worker thread (`workers: ['board-db']`).
const CARDS = BoardDbFile;
/** One file per project: its lane set and whether it uses the board. Damaged = the board fails closed. */
const BOARDS = defineState({
  name: 'boards',
  path: 'boards/*.json',
  store: 'json',
  format: 1,
  schema: BoardFileSchema,
});
const SWEEP = defineState({ name: 'sweep', path: 'sweep.json', store: 'json', format: 1, schema: SweepFileSchema });
/** How far the board has read Asks' answers, and the gate entries already answered (an answer committed while the board was off is owed). */
const ANSWERS = defineState({
  name: 'answers',
  path: 'answers.json',
  store: 'json',
  format: 1,
  schema: AnswersFileSchema,
});
const GITHUB = defineState({ name: 'github', path: 'github.json', store: 'json', format: 1, schema: GithubFileSchema });
/** `state/board/planning-skill/ferretry-planning/SKILL.md`: the planning skill's folder, written from the text in the binary and shared with every launch. Opaque to the kernel. */
const PLANNING_SKILL = defineState({ name: 'planning-skill', path: 'planning-skill/*', store: 'opaque', format: 1 });

const BOARD_CONFIG = defineConfig({
  file: 'board.yaml',
  schema: BoardConfigSchema,
  axis: 'configure',
  // Nothing in the file widens authority except the Work limits: a higher cap or a lifted spend limit is held for the owner.
  loosens: (before, after) => workLoosenings(before?.work, after.work),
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
 * #1552 (docs/rebuild/inflight.md §2): a task is READ-ONLY STATUS. It never asks and has no answer route, verb or
 * button. Its asks are `task` obligations the Agenda shows (one answer row); answering one moves its tasks.
 *
 * Ownership calls (skeletons-work):
 *  - Board owns the lane-set and switch routes of today's `board-projects` mount (`/v1/board/projects/…`): they live in
 *    `state/board/boards/<project>.json`. Projects owns only the `/v1/projects` registry.
 *  - Task plans (`card_plan`, the owner's approval routes) are Accounts' (DECISIONS-1 #16: `/v1/accounts/plans`), not Board's.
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
  // Conversation (optional, D2 #12): reopen and done delivery, nudges, alerts and the transcript tail. Off: held with a warning.
  // Usage (optional): today's spend, read only for a scope that has a spend limit (`work.capacity`). Off: no spend is read.
  uses: { projects: ProjectsPort, conversation: ConversationPort, usage: UsagePort },
  provides: { board: BoardPort },

  actions: {
    routes: [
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
      route('POST /v1/board/tasks/:taskId/stage', {
        minimum: 'operator',
        caller: 'any',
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

      route('GET /v1/board/projects', {
        minimum: 'operator',
        caller: 'any',
        noStore: true,
        audit: read,
        guard: { none: 'project names, paths and lanes only' },
      }),
      route('GET /v1/board/projects/:projectId/lanes', {
        minimum: 'operator',
        caller: 'any',
        noStore: true,
        audit: read,
        guard: { none: 'lanes only' },
      }),
      route('POST /v1/board/projects/:projectId/lanes', {
        minimum: 'operator',
        caller: 'any',
        capability: fleetConfigure,
        noStore: true,
        audit: { record: LANES_CHANGED_AUDIT },
        guard: { none: 'lanes only' },
        // A propose takes a NEW lane-set version and raises a new ask on every call, so a repeat is not harmless (CORE-8b).
        idempotent: { via: 'kernel', reconcile: 'GET /v1/board/projects/:projectId/lanes' },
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
      // The old name of task_progress, on the same handler: an old instruction still works.
      tool('card_progress', {
        minimum: 'authenticated',
        caller: 'any',
        capability: fleetUse,
        audit: { record: TASK_ACTED_AUDIT },
        guard: taskText,
        summary: 'old name of task_progress',
        input: CardProgressToolInputSchema,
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
          { flag: '--topic <ask>', help: 'only decisions on this topic (A12)' },
          { flag: '--json', help: 'print the daemon response as JSON' },
        ],
      }),
      verb('topic tasks', {
        summary: 'a topic’s tasks: lanes, counts and the live to-do list',
        args: [{ name: 'topic', help: 'the topic’s ask id: A12' }],
        options: [{ flag: '--json', help: 'print the daemon response as JSON' }],
      }),
      verb('topic split', {
        summary: 'suggest splitting a topic: raises ONE agenda for the owner (Split / Not now)',
        args: [
          { name: 'topic', help: 'the topic’s ask id: A12' },
          { name: 'tasks', help: 'the top tasks that would move: &F21 &F22', variadic: true },
        ],
        options: [
          { flag: '--title <text>', help: 'what the new topic is called' },
          { flag: '--why <text>', help: 'why it should split: one or two sentences the owner reads' },
          { flag: '--json', help: 'print the daemon response as JSON' },
        ],
      }),
      verb('topic move', {
        summary: 'move top tasks onto another topic: the owner, or the lead with the owner’s yes',
        args: [
          { name: 'topic', help: 'the topic they leave: A12' },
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
          { flag: '--topic <ask>', help: 'only the tasks of this topic (an ask: A12 or ^A12)' },
          { flag: '--before <cursor>', help: 'the page after the one that named this cursor' },
          { flag: '--limit <n>', help: 'entries a page holds, 1 to 50 (default 25)' },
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
      verb('board lanes propose', {
        summary: 'propose a lane set from a template',
        args: [],
        options: [
          { flag: '--project <name>', help: "the project's name or id; default: the board of the calling session" },
          { flag: '--json', help: 'print the daemon response as JSON' },
          { flag: '--template <template>', help: 'pr-release-verify | pr-release | pr | ops | writing | quick' },
          {
            flag: '--rename <old=new>',
            help: 'give a template lane another name, by lane id (repeatable) (default: [])',
          },
        ],
      }),
      verb('board lanes show', {
        summary: 'a project’s lanes',
        args: [],
        options: [
          { flag: '--project <name>', help: "the project's name or id; default: the board of the calling session" },
          { flag: '--json', help: 'print the daemon response as JSON' },
        ],
      }),
      verb('board lanes edit', {
        summary: 'edit a project’s lanes; the owner confirms',
        args: [],
        options: [
          { flag: '--project <name>', help: "the project's name or id; default: the board of the calling session" },
          { flag: '--json', help: 'print the daemon response as JSON' },
          { flag: '--rename <old=new>', help: 'give a lane another name, by lane id (repeatable) (default: [])' },
          { flag: '--remove <lane>', help: 'remove a lane by id (repeatable) (default: [])' },
          { flag: '--into <lane>', help: 'the lane that receives the tasks of every removed lane' },
        ],
      }),
      verb('board workflow show', {
        summary: 'which lanes each workflow walks',
        args: [],
        options: [
          { flag: '--project <name>', help: "the project's name or id; default: the board of the calling session" },
          { flag: '--json', help: 'print the daemon response as JSON' },
        ],
      }),
      verb('board workflow edit', {
        summary: 'edit which lanes each workflow walks',
        args: [],
        options: [
          { flag: '--project <name>', help: "the project's name or id; default: the board of the calling session" },
          { flag: '--json', help: 'print the daemon response as JSON' },
          { flag: '--lane <id>', help: 'the lane to change, by id (see `workflow show`)' },
          {
            flag: '--gate <label=outcome>',
            help: 'an option of the gate, up to 3: "<Label>=<next|close|reopen|lane:<id>>" (repeatable); Label is at most 24 characters (default: [])',
          },
          {
            flag: '--auto <triggers>',
            help: 'make the lane automatic: the triggers that move a task in, comma separated, or "none" when the ferret moves it',
          },
        ],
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
          { flag: '--ask <text>', help: "the human's words, verbatim" },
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
          { flag: '--workflow <workflow>', help: 'one of quick | design-first | research-first | investigate' },
          { flag: '--depends-on <id>', help: 'a task this one waits on (repeatable) (default: [])' },
          {
            flag: '--parent <id>',
            help: "the task this one is part of; a sub-task is private, so never for the owner's asks",
          },
          {
            flag: '--approval <id>',
            help: `where the board is off: your answered "Track this on the board?" item (${askReference('A12')}) the owner said Yes to`,
          },
          {
            flag: '--thread <id>',
            help: `the open thread on your agenda (${askReference('A12')}) this task carries out; the owner is already asked there, so the task is your own errand`,
          },
          { flag: '--assignee <who>', help: 'the ferret doing it: a callsign or a session id' },
          { flag: '--project <name>', help: 'the board to create it on; default: the board of the calling session' },
          { flag: '--lane <lane>', help: "the lane to start in; default: the workflow's first" },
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
        ],
      }),
      verb('task move', {
        summary: 'move a task to a lane, with a reason',
        args: [
          { name: 'id', help: 'the task id: &F21 (or F21)' },
          { name: 'lane', help: "the lane's id or name (see `fy board lanes show`)" },
        ],
        options: [
          { flag: '--session <id>', help: 'act as this session instead of the ambient FY_SESSION_ID' },
          { flag: '--json', help: 'print the daemon response as JSON' },
          { flag: '--reason <why>', help: 'why it moved; required for a move back' },
        ],
      }),
      verb('task triage', {
        summary: 'write a task’s triage: its kind, size, risk and how clear it is',
        args: [{ name: 'id', help: 'the task id: &F21 (or F21)' }],
        options: [
          { flag: '--session <id>', help: 'act as this session instead of the ambient FY_SESSION_ID' },
          { flag: '--json', help: 'print the daemon response as JSON' },
          {
            flag: '-f, --file <path>',
            help: 'read the whole triage record from a YAML or JSON file (- reads standard input)',
          },
          { flag: '--kind <kind>', help: 'one of find-out | make | act | watch' },
          { flag: '--size <size>', help: 'one of tiny | small | medium | large' },
          { flag: '--risk <level>', help: 'one of low | medium | high; risk outranks size' },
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
          { flag: '--reason <why>', help: 'why it moved; the history keeps this' },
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
      verb('task spec', {
        summary: 'write a task’s spec (a new version) from a Markdown file, or print the template to fill in',
        args: [{ name: 'id', help: 'the task id: &F21 (or F21)', optional: true }],
        options: [
          { flag: '--session <id>', help: 'act as this session instead of the ambient FY_SESSION_ID' },
          { flag: '--json', help: 'print the daemon response as JSON' },
          { flag: '-f, --file <path>', help: 'the spec as Markdown (- reads standard input)' },
          {
            flag: '--template <kind>',
            help: 'print the spec template of a kind (find-out | make | act | watch) and write nothing',
          },
        ],
      }),
      verb('task approve', {
        summary: 'say yes to a task’s spec (only who the model names may: the owner, or the lead)',
        args: [{ name: 'id', help: 'the task id: &F21 (or F21)' }],
        options: [
          { flag: '--session <id>', help: 'act as this session instead of the ambient FY_SESSION_ID' },
          { flag: '--json', help: 'print the daemon response as JSON' },
          { flag: '--version <n>', help: 'the spec version you read (refused when the task holds another)' },
        ],
      }),
      verb('task supersede', {
        summary: 'a change of mind: the owner’s new words replace an approved spec with its next version',
        args: [{ name: 'id', help: 'the task id: &F21 (or F21)' }],
        options: [
          { flag: '--session <id>', help: 'act as this session instead of the ambient FY_SESSION_ID' },
          { flag: '--json', help: 'print the daemon response as JSON' },
          { flag: '--words <text>', help: 'the new words that contradict the approved spec' },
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
      verb('task trigger', {
        summary: 'report an outside event that moves a task',
        args: [
          { name: 'id', help: 'the task id: &F21 (or F21)' },
          { name: 'event', help: 'the event: pr.review_approved | deploy.done' },
        ],
        options: [
          { flag: '--session <id>', help: 'act as this session instead of the ambient FY_SESSION_ID' },
          { flag: '--json', help: 'print the daemon response as JSON' },
          { flag: '--reason <why>', help: 'what happened, kept in the task history' },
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
        args: [{ name: 'why', help: 'why: chit-chat, or the owner said not to track it', variadic: true }],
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
          { flag: '--nudge <date>', help: 'when to nudge the lead if it is still open (an ISO instant)' },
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
          { flag: '--reason <why>', help: 'why it is dropped; the history keeps this' },
        ],
      }),
      verb('task reopen', {
        summary: 'send a task back to a lane with the owner’s words',
        args: [{ name: 'id', help: 'the task id: &F21 (or F21)' }],
        options: [
          { flag: '--session <id>', help: 'act as this session instead of the ambient FY_SESSION_ID' },
          { flag: '--json', help: 'print the daemon response as JSON' },
          { flag: '--to <lane>', help: 'the lane to reopen it into' },
          { flag: '--ask <words>', help: "the owner's new words, verbatim" },
          { flag: '--source <link>', help: 'where those words came from' },
          { flag: '--reason <why>', help: 'why it is being reopened' },
        ],
      }),
      verb('task clarify', {
        summary: 'add a clarification to a task',
        args: [
          { name: 'id', help: 'the task id: &F21 (or F21)' },
          { name: 'text', help: 'the clarification, verbatim', variadic: true },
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
          { name: 'text', help: 'what to record', variadic: true },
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
          { flag: '--lane <lane>', help: 'the lane there; default: the same-category lane' },
          { flag: '--reason <why>', help: 'why it moves' },
        ],
      }),
    ],
    app: [
      appAction('task.move', { on: 'task', label: 'Move', calls: 'POST /v1/board/tasks/:taskId' }),
      appAction('task.start', { on: 'task', label: 'Start a ferret', calls: 'POST /v1/board/tasks/:taskId/start' }),
    ],
  },

  ui: {
    screens: [
      screen('board', { path: 'board/:project?', nav: { label: 'Board', icon: 'columns', order: 30 } }),
      screen('task', { path: 'task/:id' }),
      // Links to the old address sit in transcripts and agenda text: the screen stays, and sends the reader to `task/:id`.
      screen('card', { path: 'card/:id' }),
    ],
    panels: [
      panel('ferret.side', { id: 'cards-of-ferret', order: 20 }),
      panel('card.detail', { id: 'card-progress', order: 10 }),
      // The Agenda's topic page (Work E16): the topic's tasks in the nine lanes, and its health line (`app/views/topic-tasks.tsx`).
      panel(TOPIC_TASKS_SLOT, { id: 'topic-tasks', order: 10 }),
      panel(TOPIC_HEALTH_SLOT, { id: 'topic-health', order: 10 }),
      // The spec gate on a Decisions row of that page: the version a spec waits on and the owner's Approve (`app/views/spec-gate.tsx`).
      panel(DECISION_ACTION_SLOT, { id: 'decision-action', order: 10 }),
    ],
    settings: [settingsTab('board', { icon: 'columns', group: 'agent-settings', label: 'Board', order: 40 })],
    renderers: [
      renderer('ask', { source: 'card' }),
      renderer('reference', { prefix: '&' }),
      // A `task` or `board` block in chat (Conversation's fence): the mini board and its lanes, from this board.
      renderer('reference', { prefix: '&board' }),
    ],
  },

  data: {
    state: [CARDS, BOARDS, SWEEP, ANSWERS, GITHUB, PLANNING_SKILL],
    config: [BOARD_CONFIG],
    readModels: ['tasks', 'progress', 'lanes'],
    publishes: [CardMoved, BoardChanged],
    // `loops.v1.watch-started`: a watch now runs on a task, so the topic it hangs on is brought back if it was archived.
    subscribes: [AskAnsweredV2, AsksChangedV2, LoopsWatchStartedV1],
  },

  hooks: {
    takes: [
      { hook: StartDecide, priority: 60 },
      { hook: SitrepLines, priority: 50 },
      // The turn-end checks (D2 #12) and a started ferret's task (Ferrets' additive `ferret.started`).
      { hook: TurnEnded },
      { hook: FerretStarted },
      // A ferret was archived: its steps leave the board with it (`change: 'archived'`; Ferrets emits it from CORE-21 on).
      { hook: FerretChanged },
      // Board's tasks are work Conversation's search finds (`search.sources`).
      { hook: SearchSources },
      // The `&` menu of a ferret's composer: its tasks (reference.catalog, lead ruling 2026-11-07). Asked only when Conversation is on.
      { hook: ReferenceCatalog, key: '&' },
      // The session archive's keep rule (Ferrets' `session.archive-keeps`): every task, so a ferret on one in flight stays live.
      { hook: ArchiveKeeps },
      // Asks' agenda reads a ferret's focus task, the to-test lane and a task's gate ask from here (`agenda.context`).
      { hook: AgendaContext, key: 'board' },
      // How many tasks still run on a topic: Asks reads it before it archives the topic (`topic.activity`).
      { hook: TopicActivity, key: 'board' },
      // What a launch's compaction texts say of a ferret's task: Board's words, added while Board is on (`compaction` part).
      { hook: LaunchParts },
    ],
    // The live ferrets of a task's rounds, for the planner's capacity, and the takers of the scheduler's orders for work no single
    // ferret holds (a make task's rounds, a watch's timer): Board DECLARES both and Loops contributes them.
    offers: [{ hook: CardMoving, timeoutMs: 200 }, { hook: RoundRoles }, { hook: WorkDispatch }],
  },

  // A lead reads the whole rule; a helper (a sub-ferret) reads only its task lines. Both are Board's words, so with
  // Board off (the `work` switch) a ferret is told nothing of tasks. The roles are exclusive, so one id serves both.
  instructions: [
    { id: 'board', text: 'instructions/board.md', when: { role: 'lead' } },
    { id: 'board', text: 'instructions/board-helper.md', when: { role: 'helper' } },
  ],
  doctor: ['board-store'],
  // The cards' database runs on this thread: `fyd --check` starts and stops it.
  workers: ['board-db'],
  // `shareTrees`: the planning skill's folder is shared with every launch (`roots.share`).
  permissions: { roots: [], shareTrees: true, network: ['api.github.com'], spawn: ['gh', 'git', 'ssh'], secrets: [] },
});
