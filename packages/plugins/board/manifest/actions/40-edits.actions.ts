/** The project switch and the project list, the `task_progress` tool, the `task.start` app action, and the `fy task` verbs that edit, link, assign, order and move a task. */
import { appAction, manifestFragment, route, tool, verb } from '@ferretry/kernel/manifest';
import { BOARD_SWITCHED_AUDIT, TASK_ACTED_AUDIT, TaskProgressToolInputSchema } from '../../contract/index.ts';
import { fleetConfigure, fleetUse, read, taskText } from '../shared.ts';

export default manifestFragment({
  routes: [
    route('GET /v1/board/projects', {
      minimum: 'operator',
      caller: 'any',
      noStore: true,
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
        { flag: '--reason <why>', help: 'why it moves' },
      ],
    }),
  ],
  app: [appAction('task.start', { on: 'task', label: 'Start a ferret', calls: 'POST /v1/board/tasks/:taskId/start' })],
});
