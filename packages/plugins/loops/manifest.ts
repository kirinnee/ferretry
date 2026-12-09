import { audit, cap } from '@ferretry/core-gate/contract';
import { FerretsPort } from '@ferretry/core-ferrets/contract';
import { ProjectsPort } from '@ferretry/plugin-projects/contract';
import { RuntimesPort } from '@ferretry/plugin-runtimes/contract';
import { UsagePort } from '@ferretry/plugin-usage/contract';
import { definePlugin, route, verb } from '@ferretry/kernel/manifest';
import { LOOP_CEILING_CONFIG, LOOP_PROJECTS_CONFIG, LOOPS_CONFIG, LOOPS_STORE, LoopsPort } from './contract/index.ts';

const use = cap('fleet', 'use');
const configure = cap('fleet', 'configure');
const configured = audit('fleet.configured');

const READ = { skip: 'a read of loops' } as const;
const TEXT = {
  none: 'loop definitions and run reports the ferrets and owner wrote; no pane, page or vault text',
} as const;
const STORED = 'a retry with the same request id answers the stored result (loops.sqlite `requests`)';
const PATCH = 'the same change twice leaves the same file';

/**
 * Loops (PLAN §5): repeating work toward one outcome. L1 is the definition side — the loop files, a project's settings and the
 * machine ceiling (all config, default-deny loosening), the `loops.sqlite` rows, and the `fy loop` verbs, which are the ONLY
 * door an agent has to a loop. There is no runner here (L2) and no screen (L4).
 */
export default definePlugin({
  id: 'loops',
  title: 'Loops',
  version: '5.0.0',
  api: 5,
  core: false,
  kinds: ['command'],

  needs: { ferrets: FerretsPort, runtimes: RuntimesPort },
  // Usage prices a run and reads a login's quota; Projects says where a project lives. Absent, a price is "not known" (counted at the
  // run budget) and a project has no folder, so its runs are refused with that sentence.
  uses: { usage: UsagePort, projects: ProjectsPort },
  provides: { loops: LoopsPort },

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
      // Run now: the owner's alone. One queued run of a loop that is on, keyed by the request id (a retry is the same run).
      route('POST /v1/loops/:loopId/run', {
        minimum: 'operator',
        caller: 'person',
        capability: configure,
        noStore: true,
        audit: configured,
        guard: TEXT,
        naturallyIdempotent: 'the run is keyed by the request id: the same id is the same run',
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
      verb('loop run', {
        summary: "run a loop now (the owner's): one queued run, started as soon as the limits allow",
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
    ],
  },

  data: {
    state: [LOOPS_STORE],
    config: [LOOPS_CONFIG, LOOP_PROJECTS_CONFIG, LOOP_CEILING_CONFIG],
  },

  workers: ['loops-db'],
});
