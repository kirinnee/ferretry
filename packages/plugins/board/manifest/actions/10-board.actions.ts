/** The board and the work readings: the project board, the planner, units, trains and join reads, and the `fy board` verbs for them. */
import { manifestFragment, route, verb } from '@ferretry/kernel/manifest';
import { fleetUse, read, taskText } from '../shared.ts';

export default manifestFragment({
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
  ],
});
