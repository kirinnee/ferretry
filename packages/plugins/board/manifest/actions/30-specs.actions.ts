/** Topics, the owner's decisions, a task's spec and its yes, a supersede and the skip: their routes, and the `fy task` verbs for the spec, progress, focus, blocks and dependencies. */
import { manifestFragment, route, verb } from '@ferretry/kernel/manifest';
import { BOARD_SKIPPED_AUDIT, TASK_ACTED_AUDIT, TOPIC_SPLIT_AUDIT } from '../../contract/index.ts';
import { fleetUse, KEYED, read, taskText } from '../shared.ts';

export default manifestFragment({
  routes: [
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
  ],
  cli: [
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
  ],
});
