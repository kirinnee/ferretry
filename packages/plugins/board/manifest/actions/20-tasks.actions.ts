/** A task: its list, page, history, create, act, start, triage, stage and hold, and the `fy task` verbs that make, show, triage and stage one. */
import { askReference } from '@ferretry/core-asks/contract/v2';
import { manifestFragment, route, verb } from '@ferretry/kernel/manifest';
import { TASK_ACTED_AUDIT, TASK_CREATED_AUDIT, TASK_STARTED_AUDIT } from '../../contract/index.ts';
import { fleetStart, fleetUse, KEYED, read, taskRoute, taskText } from '../shared.ts';

export default manifestFragment({
  routes: [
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
  ],
  cli: [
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
  ],
});
