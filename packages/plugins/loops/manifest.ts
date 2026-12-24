import { audit, cap } from '@ferretry/core-gate/contract';
import { AsksPortV2 } from '@ferretry/core-asks/contract/v2';
import { FerretsPort } from '@ferretry/core-ferrets/contract';
import { BoardPort, RoundRoles, WorkDispatch } from '@ferretry/plugin-board/contract';
import { ConversationPort } from '@ferretry/plugin-conversation/contract';
import { PullsPort } from '@ferretry/plugin-pulls/contract';
import { AgendaPort } from '@ferretry/plugin-agenda/contract';
import { RuntimesPort } from '@ferretry/plugin-runtimes/contract';
import { PlacementPort } from '@ferretry/plugin-terminals/contract';
import { TopicActivity } from '@ferretry/core-asks/contract/v2';
import { definePlugin, panel, renderer, route, verb } from '@ferretry/kernel/manifest';
import {
  DecisionPort,
  LOOP_CEILING_CONFIG,
  LOOP_PROJECTS_CONFIG,
  LOOPS_CONFIG,
  LOOPS_STORE,
  LoopsPort,
  LoopsWatchStartedV1,
  TOPIC_CHECKS_SLOT,
  TOPIC_WATCHES_SLOT,
  WATCH_CONFIG,
  WATCH_WAKES_STATE,
} from './contract/index.ts';

const use = cap('fleet', 'use');
const configure = cap('fleet', 'configure');
const configured = audit('fleet.configured');
const watched = audit('fleet.configured:watch');
const reviewed = audit('fleet.configured:round-reviewed');

const READ = { skip: 'a read of loops' } as const;
const TEXT = {
  none: 'loop definitions and run reports the ferrets and owner wrote; no pane, page or vault text',
} as const;
const STORED = 'a retry with the same request id answers the stored result (loops.sqlite `requests`)';
const PATCH = 'the same change twice leaves the same file';

/**
 * Loops (PLAN §5): repeating work toward one outcome. L1 is the definition side — the loop files, a project's settings and the
 * machine ceiling (all config, default-deny loosening), the `loops.sqlite` rows, and the `fy loop` verbs, which are the ONLY
 * door an agent has to a loop. There is no loop runner here (L2) and no screen (L4). The ROUND runner (E10, `fy round start`)
 * drives a make task's rounds.
 */
export default definePlugin({
  id: 'loops',
  title: 'Loops',
  version: '5.0.0',
  api: 5,
  core: false,
  kinds: ['command', 'view'],

  needs: { ferrets: FerretsPort },
  // E10: the round runner reads the task (Board), CI by commit (Pulls), types to ferrets (Conversation) and runs a spec's check
  // commands inside the lead's limits (Placement), and names who MAKES each reviewer runtime (Runtimes), so two reviewers of one maker
  // are refused at the start. Each is optional: a plugin that is off leaves a run waiting, never failing.
  /** Also Conversation: the wake of a watch (E12, caller `loops`); Placement: the lead's limits slice for a probe; Decisions (E13): the Warden's decision API and cheap model, asked only when a watch's rules leave a doubt. */
  uses: {
    board: BoardPort,
    asks: AsksPortV2,
    agenda: AgendaPort,
    pulls: PullsPort,
    conversation: ConversationPort,
    placement: PlacementPort,
    runtimes: RuntimesPort,
    decisions: DecisionPort,
  },
  provides: { loops: LoopsPort },
  // The live ferrets of every round, for the board's capacity plan (Board declares `board.round-roles`; it never imports Loops).
  // and the scheduler's orders for a make task's rounds (`board.work-dispatch`).
  // The watches that still run are asked of Loops when Asks decides whether to archive a topic (`topic.activity`, key `loops`).
  hooks: { takes: [{ hook: RoundRoles }, { hook: WorkDispatch }, { hook: TopicActivity, key: 'loops' }] },

  actions: {
    routes: [
      route('GET /v1/loops', {
        minimum: 'operator',
        caller: 'any',
        capability: use,
        noStore: true,
        audit: READ,
        guard: TEXT,
      }),
      route('GET /v1/loops/:loopId', {
        minimum: 'operator',
        caller: 'any',
        capability: use,
        noStore: true,
        audit: READ,
        guard: TEXT,
      }),
      route('GET /v1/loops/:loopId/runs', {
        minimum: 'operator',
        caller: 'any',
        capability: use,
        noStore: true,
        audit: READ,
        guard: TEXT,
      }),
      route('GET /v1/loop-settings/:scope', {
        minimum: 'operator',
        caller: 'any',
        capability: use,
        noStore: true,
        audit: READ,
        guard: TEXT,
      }),
      route('POST /v1/loops', {
        minimum: 'operator',
        caller: 'any',
        capability: configure,
        noStore: true,
        audit: configured,
        guard: TEXT,
        naturallyIdempotent: STORED,
      }),
      route('POST /v1/loops/:loopId/edit', {
        minimum: 'operator',
        caller: 'any',
        capability: configure,
        noStore: true,
        audit: configured,
        guard: TEXT,
        naturallyIdempotent: PATCH,
      }),
      route('POST /v1/loops/:loopId/tighten', {
        minimum: 'operator',
        caller: 'any',
        capability: configure,
        noStore: true,
        audit: configured,
        guard: TEXT,
        naturallyIdempotent: PATCH,
      }),
      route('POST /v1/loops/:loopId/pause', {
        minimum: 'operator',
        caller: 'any',
        capability: configure,
        noStore: true,
        audit: configured,
        guard: TEXT,
        naturallyIdempotent: STORED,
      }),
      route('POST /v1/loops/:loopId/stop', {
        minimum: 'operator',
        caller: 'any',
        capability: configure,
        noStore: true,
        audit: configured,
        guard: TEXT,
        naturallyIdempotent: STORED,
      }),
      // The owner's alone: a ferret never resumes a loop, writes the limits that bind every loop of a project, or pulls the brake.
      route('POST /v1/loops/:loopId/resume', {
        minimum: 'operator',
        caller: 'person',
        capability: configure,
        noStore: true,
        audit: configured,
        guard: TEXT,
        naturallyIdempotent: STORED,
      }),
      route('PATCH /v1/loop-settings/:scope', {
        minimum: 'operator',
        caller: 'person',
        capability: configure,
        noStore: true,
        audit: configured,
        guard: TEXT,
        naturallyIdempotent: PATCH,
      }),
      route('POST /v1/loop-halt', {
        minimum: 'operator',
        caller: 'person',
        capability: configure,
        noStore: true,
        audit: configured,
        guard: TEXT,
        naturallyIdempotent: STORED,
      }),
      // E9: the round store. A reviewer ferret's words arrive here (the daemon checks it was started for the round); anyone reads.
      route('GET /v1/rounds/:task/detail', {
        minimum: 'operator',
        caller: 'any',
        capability: use,
        noStore: true,
        audit: READ,
        guard: TEXT,
      }),
      route('GET /v1/rounds/:task', {
        minimum: 'operator',
        caller: 'any',
        capability: use,
        noStore: true,
        audit: READ,
        guard: TEXT,
      }),
      route('POST /v1/rounds/:task/findings', {
        minimum: 'operator',
        caller: 'any',
        capability: use,
        noStore: true,
        audit: reviewed,
        guard: TEXT,
        naturallyIdempotent: STORED,
      }),
      // E10: the round runner. A lead puts a make task on rounds (this starts ferrets, so it asks what a start asks); its lead or the
      // owner stops them; anyone reads where they stand.
      route('POST /v1/rounds/:task/start', {
        minimum: 'operator',
        caller: 'any',
        capability: configure,
        noStore: true,
        audit: configured,
        guard: TEXT,
        naturallyIdempotent: STORED,
      }),
      route('POST /v1/rounds/:task/stop', {
        minimum: 'operator',
        caller: 'any',
        capability: configure,
        noStore: true,
        audit: configured,
        guard: TEXT,
        naturallyIdempotent: 'stopping rounds that already ended changes nothing',
      }),
      route('POST /v1/rounds/:task/rule', {
        minimum: 'operator',
        caller: 'any',
        capability: configure,
        noStore: true,
        audit: configured,
        guard: TEXT,
        naturallyIdempotent: STORED,
      }),
      route('GET /v1/rounds/:task/run', {
        minimum: 'operator',
        caller: 'any',
        capability: use,
        noStore: true,
        audit: READ,
        guard: TEXT,
      }),
      route('POST /v1/rounds/:task/verdict', {
        minimum: 'operator',
        caller: 'any',
        capability: use,
        noStore: true,
        audit: reviewed,
        guard: TEXT,
        naturallyIdempotent: STORED,
      }),
      route('POST /v1/rounds/:task/design', {
        minimum: 'operator',
        caller: 'any',
        capability: use,
        noStore: true,
        audit: reviewed,
        guard: TEXT,
        naturallyIdempotent: STORED,
      }),
      // E12: the watch store. Anyone may read one. A start asks fleet.use, so a --limited device or a ferret can make one, but it is
      // stored WAITING unless the asker could approve it (`mayApprove`: a person with fleet.configure, and terminal.use for a command
      // or file probe, read from the grants the boundary hands the handler: `consultsGrants`). /approve asks the same question.
      route('GET /v1/watches/:task', {
        minimum: 'operator',
        caller: 'any',
        capability: use,
        noStore: true,
        audit: READ,
        guard: TEXT,
      }),
      route('POST /v1/watches/:task', {
        minimum: 'operator',
        caller: 'any',
        capability: use,
        consultsGrants: true,
        noStore: true,
        audit: watched,
        guard: TEXT,
        naturallyIdempotent: STORED,
      }),
      route('POST /v1/watches/:task/stop', {
        minimum: 'operator',
        caller: 'any',
        capability: use,
        noStore: true,
        audit: watched,
        guard: TEXT,
        naturallyIdempotent: 'a stopped watch stays stopped',
      }),
      route('POST /v1/watches/:task/approve', {
        minimum: 'operator',
        caller: 'person',
        capability: configure,
        consultsGrants: true,
        noStore: true,
        audit: configured,
        guard: TEXT,
        naturallyIdempotent: STORED,
      }),
    ],
    cli: [
      verb('loop list', {
        summary: 'list loops (newest id last); shows whether all loops are halted',
        args: [],
        options: [
          { flag: '--project <id>', help: 'only this board project' },
          { flag: '--json', help: 'print the protocol payload' },
        ],
      }),
      verb('loop show', {
        summary: 'one loop: trigger, budget, stop rule, state, its latest runs',
        args: [{ name: 'id', help: 'the loop, `~L12` or `L12`' }],
        options: [{ flag: '--json', help: 'print the protocol payload' }],
      }),
      verb('loop new', {
        summary: "make a loop (a ferret's waits ONCE for the owner; one OK covers creating and switching it on)",
        args: [],
        options: [
          { flag: '--from <template>', help: 'review-rounds | babysit-pr | after-release | nightly-bench' },
          { flag: '--project <id>', help: 'the board project (a uuid, or `unfiled`)', required: true },
          { flag: '--runtime <name>', help: 'the runtime every run uses', required: true },
          { flag: '--title <text>', help: 'what it is called' },
          { flag: '--goal <text>', help: 'the one outcome it works toward' },
          { flag: '--brief <text>', help: 'what every run is told' },
          { flag: '--every <cron>', help: "trigger: five-field cron in the loop's zone" },
          { flag: '--event <name>', help: 'trigger: a source event, e.g. pr.opened' },
          { flag: '--after <span>', help: 'trigger: a wait after the last run ended, e.g. 10m' },
          { flag: '--tz <zone>', help: 'the zone for --every' },
          { flag: '--card <ref>', help: 'the task it works toward, e.g. &F8400' },
          { flag: '--slug <name>', help: 'the file name under config/loops/' },
          { flag: '--json', help: 'print the protocol payload' },
        ],
      }),
      verb('loop edit', {
        summary: 'change a loop you or your lead made; anything that loosens waits for the owner',
        args: [{ name: 'id', help: 'the loop' }],
        options: [
          { flag: '--title <text>', help: 'new title' },
          { flag: '--goal <text>', help: 'new goal' },
          { flag: '--brief <text>', help: 'new brief' },
          { flag: '--runtime <name>', help: 'new runtime' },
          { flag: '--every <cron>', help: 'trigger: cron' },
          { flag: '--event <name>', help: 'trigger: event' },
          { flag: '--after <span>', help: 'trigger: wait' },
          { flag: '--tz <zone>', help: 'new zone' },
          { flag: '--card <ref>', help: 'new task it works toward' },
          { flag: '--enable', help: "switch it on (the owner's switch: held for an agent)" },
          { flag: '--disable', help: 'switch it off' },
          { flag: '--json', help: 'print the protocol payload' },
        ],
      }),
      verb('loop tighten', {
        summary: "lower a loop's numbers (applies at once; anything not lower is refused)",
        args: [{ name: 'id', help: 'the loop' }],
        options: [
          { flag: '--minutes <n>', help: 'minutes one run may take' },
          { flag: '--runs-per-day <n>', help: 'runs a day' },
          { flag: '--usd-per-day <n>', help: 'dollars a day' },
          { flag: '--usd-per-run <n>', help: 'dollars a run' },
          { flag: '--concurrent <n>', help: 'runs alive at once' },
          { flag: '--max-runs <n>', help: 'rounds per trigger key' },
          { flag: '--halt-after <n>', help: 'same failure in a row before it halts' },
          { flag: '--until <instant>', help: 'stop at this ISO time (must be earlier than now set)' },
          { flag: '--json', help: 'print the protocol payload' },
        ],
      }),
      verb('loop pause', {
        summary: 'pause a loop you made (or a run pauses its own loop)',
        args: [{ name: 'id', help: 'the loop' }],
        options: [{ flag: '--json', help: 'print the protocol payload' }],
      }),
      verb('loop resume', {
        summary: "resume a paused, halted or finished loop (the owner's)",
        args: [{ name: 'id', help: 'the loop' }],
        options: [{ flag: '--json', help: 'print the protocol payload' }],
      }),
      verb('loop stop', {
        summary: 'switch a loop off in its file and its row',
        args: [{ name: 'id', help: 'the loop' }],
        options: [{ flag: '--json', help: 'print the protocol payload' }],
      }),
      verb('loop settings', {
        summary: "show or change a project's loop limits (or `machine`): the owner's; a raise waits for the owner",
        args: [{ name: 'scope', help: 'a project id, `unfiled`, or `machine`' }],
        options: [
          { flag: '--set <key=value>', help: 'set a number, e.g. run.minutes=15 (repeatable)' },
          { flag: '--unset <key>', help: 'drop an optional cap, e.g. usdPerDay (repeatable)' },
          { flag: '--json', help: 'print the protocol payload' },
        ],
      }),
      verb('loop halt', {
        summary: "the brake: nothing new starts anywhere until `--clear` (the owner's; needs no config to read)",
        args: [],
        options: [
          { flag: '--all', help: 'halt every loop of every project' },
          { flag: '--clear', help: 'lift the halt' },
          { flag: '--json', help: 'print the protocol payload' },
        ],
      }),
      verb('round start', {
        summary:
          "put a make task on rounds: a fresh builder, then reviewers, until the judge passes it (the task's lead)",
        args: [{ name: 'task', help: 'the task, for example F12' }],
        options: [
          { flag: '--folder <path>', help: "the task's work folder (the lead's own, or inside it)", required: true },
          { flag: '--builder <runtime>', help: 'the runtime of the builder (round 1)', required: true },
          {
            flag: '--fixer <runtime>',
            help: "the runtime of each fixer (default: the builder's); a fresh ferret every round",
          },
          {
            flag: '--reviewer <runtime>',
            help: 'a reviewer runtime; the task needs one or two (write it twice), all different',
            required: true,
          },
          { flag: '--repo <owner/name>', help: 'the GitHub repository, to read CI by commit and branch protection' },
          { flag: '--branch <name>', help: 'the branch the work is on (needed with --repo)' },
          {
            flag: '--verifier <runtime>',
            help: "the runtime of a verifier (default: the first reviewer's); it never runs on the builder's",
          },
          { flag: '--lead <ferret>', help: "the owner names the lead; a ferret's own start is under itself" },
          { flag: '--json', help: 'print the protocol payload' },
        ],
      }),
      verb('round stop', {
        summary: "stop a task's rounds: live roles are asked to stop, the run ends (the task's lead or the owner)",
        args: [{ name: 'task', help: 'the task, for example F12' }],
        options: [
          { flag: '--reason <words>', help: 'why' },
          { flag: '--json', help: 'print the protocol payload' },
        ],
      }),
      verb('round rule', {
        summary:
          "rule that a disputed need does not block: locked, so the same issue re-opens only with new proof (the task's lead or the owner)",
        args: [
          { name: 'task', help: 'the task, for example F12' },
          { name: 'issue', help: 'the issue id shown by round show, for example iss-4' },
        ],
        options: [
          { flag: '--reason <words>', help: 'why it does not block', required: true },
          { flag: '--evidence <kind:detail>', help: 'the proof you were shown (repeatable)' },
          { flag: '--json', help: 'print the protocol payload' },
        ],
      }),
      verb('round status', {
        summary: "where a task's rounds stand: active, passed, tripped or stopped, with the reason",
        args: [{ name: 'task', help: 'the task, for example F12' }],
        options: [{ flag: '--json', help: 'print the protocol payload' }],
      }),
      verb('round show', {
        summary:
          "a make task's round: its head commit, reviewers, findings, verdicts, and the issues and rulings so far",
        args: [{ name: 'task', help: 'the task, for example F12' }],
        options: [
          { flag: '--round <n>', help: 'a round other than the latest' },
          { flag: '--json', help: 'print the protocol payload' },
        ],
      }),
      verb('round finding', {
        summary: 'a reviewer sends one finding (or several with --json); the engine gives each its id',
        args: [{ name: 'task', help: 'the task, for example F12' }],
        options: [
          { flag: '--sha <commit>', help: 'the full commit you reviewed: it must still be the head', required: true },
          { flag: '--lens <name>', help: 'spec-fit | rules | edge-cases | security | data | performance' },
          { flag: '--severity <level>', help: 'low | medium | high' },
          { flag: '--text <words>', help: 'what is wrong' },
          { flag: '--at <file[:line]>', help: 'where, when it is in a file' },
          { flag: '--evidence <kind:detail>', help: 'proof: test | input | goal | rule | code-reading (repeatable)' },
          { flag: '--issue <id>', help: 'an issue you were handed: the same problem again' },
          { flag: '--outside-diff', help: 'it is in code this change did not touch' },
          { flag: '--reach <words>', help: 'how this change reaches that code' },
          {
            flag: '--json <text>',
            help: 'a JSON array of findings (or {"sha":…,"findings":[…]}) instead of the flags',
          },
        ],
      }),
      verb('round verdict', {
        summary: 'a reviewer says ready or blocked about one commit, which must be the head now',
        args: [{ name: 'task', help: 'the task, for example F12' }],
        options: [
          { flag: '--ready', help: 'the commit is ready' },
          { flag: '--blocked', help: 'the commit is blocked' },
          {
            flag: '--sha <commit>',
            help: 'the full commit you reviewed (the head shown by round show)',
            required: true,
          },
          {
            flag: '--resolved <ids>',
            help: 'open needs (finding ids, comma separated) that are fixed on this commit: this closes them',
          },
          {
            flag: '--not-reproduced <ids>',
            help: 'open needs (finding ids, comma separated) that do not reproduce on this commit: this closes them',
          },
        ],
      }),
      verb('round design', {
        summary: 'the design reviewer answers once: patch or redesign, with the one invariant to enforce',
        args: [{ name: 'task', help: 'the task, for example F12' }],
        options: [
          { flag: '--decision <choice>', help: 'patch (keep the approach) | redesign (rebuild it)', required: true },
          {
            flag: '--invariant <words>',
            help: 'the ONE invariant the fixer enforces and every later reviewer checks',
            required: true,
          },
          {
            flag: '--why <words>',
            help: "why this decision, from the whole change and every round's findings",
            required: true,
          },
        ],
      }),
      verb('watch start', {
        summary:
          'start a watch: Ferretry runs a probe on a schedule and wakes the lead only when something happened (waits for the owner to approve unless the owner starts it)',
        args: [{ name: 'task', help: 'the task the watch belongs to, for example F12' }],
        options: [
          { flag: '--probe <kind>', help: 'command | http | file | github', required: true },
          {
            flag: '--target <text>',
            help: 'the command line, the URL, the path in the lead folder, or owner/repo[#n]',
            required: true,
          },
          { flag: '--every <seconds>', help: 'seconds between checks (30 to 2592000)', required: true },
          { flag: '--timeout <seconds>', help: 'a probe is killed after this long (default 30, at most the interval)' },
          {
            flag: '--until <instant>',
            help: 'stop after this time (an ISO instant); without it the watch runs 7 days',
          },
          {
            flag: '--max-wakes <number>',
            help: 'the most wakes a day (1 to 1000, default 24); the next one stops the watch',
          },
          { flag: '--wake <ferret>', help: 'the ferret that hears it: a name or an id', required: true },
          {
            flag: '--rule <rule>',
            help: 'exit-nonzero | above:N | below:N | contains:TEXT | icontains:TEXT | not-contains:TEXT | inot-contains:TEXT | changed (repeatable)',
          },
          { flag: '--api', help: 'ask the decision API when the rules leave a doubt' },
          { flag: '--model', help: 'ask the cheap model when the rules leave a doubt' },
          { flag: '--json', help: 'print the protocol payload' },
        ],
      }),
      verb('watch stop', {
        summary: 'stop a watch (the owner, the ferret that started it, or the lead it wakes)',
        args: [{ name: 'task', help: 'the task, for example F12' }],
        options: [{ flag: '--json', help: 'print the protocol payload' }],
      }),
      verb('watch show', {
        summary: 'a watch: its probe, rules, quiet count, last checks and the digest to approve',
        args: [{ name: 'task', help: 'the task, for example F12' }],
        options: [{ flag: '--json', help: 'print the protocol payload' }],
      }),
      verb('watch approve', {
        summary: "approve exactly the spec you read (the owner's): until then a ferret's watch never runs",
        args: [{ name: 'task', help: 'the task, for example F12' }],
        options: [
          { flag: '--digest <hex>', help: 'the digest `fy watch show` printed', required: true },
          {
            flag: '--max-wakes <number>',
            help: 'approve with this many wakes a day instead (the limit is part of what you approve)',
          },
          { flag: '--json', help: 'print the protocol payload' },
        ],
      }),
    ],
  },

  // The Watches tab of the Agenda's topic page and the checks in its Log tab (Work E16, `app/views/topic-watches.tsx`, `app/views/topic-checks.tsx`).
  ui: {
    panels: [
      panel(TOPIC_WATCHES_SLOT, { id: 'topic-watches', order: 10 }),
      panel(TOPIC_CHECKS_SLOT, { id: 'topic-checks', order: 10 }),
      panel('card.detail', { id: 'rounds', order: 20 }),
      panel('card.detail', { id: 'ask-to-merged', order: 30 }),
    ],
    renderers: [renderer('ask', { source: 'loops' })],
  },

  // A lead reads how to start rounds and watches; Loops' words, so with Loops off a ferret is told nothing of them.
  instructions: [{ id: 'loops', text: 'instructions/loops.md', when: { role: 'lead' } }],

  data: {
    state: [LOOPS_STORE, WATCH_WAKES_STATE],
    config: [LOOPS_CONFIG, LOOP_PROJECTS_CONFIG, LOOP_CEILING_CONFIG, WATCH_CONFIG],
    // A watch that starts wakes the topic its task hangs on (Board takes it).
    publishes: [LoopsWatchStartedV1],
  },

  workers: ['loops-db'],

  /**
   * E10: `git rev-parse HEAD` (sealed, read only) and `sh -c` for a spec's APPROVED check commands, started as the lead inside its
   * limits. E12: `sh` runs a command probe's text and `curl` an http probe, ONLY for an owner-approved watch, as the lead, in its
   * limits slice and with the kernel's sealed environment (see daemon/lib/watch/probes.ts). `env`, `systemd-run`, `ionice`,
   * `taskpolicy` and `nice` are what Terminals' Placement wraps a child in (docs/ferret-limits.md).
   */
  permissions: {
    spawn: ['git', 'sh', 'curl', 'env', 'systemd-run', 'ionice', 'taskpolicy', 'nice'],
    network: [],
    secrets: [],
    roots: ['work'],
  },
});
