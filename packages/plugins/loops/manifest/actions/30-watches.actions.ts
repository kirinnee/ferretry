/** The watches (E12): their routes, the `fy watch` verbs, the hook Asks reads before it archives a topic, and the event a started watch publishes. */
import { TopicActivity } from '@ferretry/core-asks/contract/v2';
import { manifestFragment, route, verb } from '@ferretry/kernel/manifest';
import { Course, TaskWorkStarted } from '@ferretry/plugin-board/contract';
import { configure, configured, READ, STORED, TEXT, use, watched } from '../shared.ts';

export default manifestFragment({
  routes: [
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
    // The lead it wakes, or the owner: it only forgets what was told, so the next check that finds something is heard at once.
    route('POST /v1/watches/:task/heard', {
      minimum: 'operator',
      caller: 'any',
      capability: use,
      noStore: true,
      audit: watched,
      guard: TEXT,
      naturallyIdempotent: 'what is forgotten stays forgotten',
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
    verb('watch start', {
      summary:
        'start a watch: Ferretry runs a probe on a schedule and wakes the lead only when something happened (your own look at a file of your folder or at a public https page starts at once, a command when you run commands unasked; else it waits for the owner, and the last line says NOT WATCHING YET)',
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
          help: "stop after this time (an ISO instant); without it a ferret's watch ends after 30 days, a person's runs until stopped",
        },
        {
          flag: '--wake <ferret>',
          help: 'the ferret that hears it: a name or an id; without it the lead of the topic the task is on',
        },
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
    verb('watch heard', {
      summary: 'you cured what a watch told you: hear at once if it comes back (the lead it wakes, or the owner)',
      args: [{ name: 'task', help: 'the task, for example F12' }],
      options: [{ flag: '--json', help: 'print the protocol payload' }],
    }),
    verb('watch approve', {
      summary: "approve exactly the spec you read (the owner's): until then a ferret's watch never runs",
      args: [{ name: 'task', help: 'the task, for example F12' }],
      options: [
        { flag: '--digest <hex>', help: 'the digest `fy watch show` printed', required: true },
        { flag: '--json', help: 'print the protocol payload' },
      ],
    }),
  ],
  hooks: {
    // The watches that still run are asked of Loops when Asks decides whether to archive a topic (`topic.activity`, key `loops`), and by the
    // Board: a task something is watched for is not over (`board.course`).
    takes: [{ hook: TopicActivity, key: 'loops' }, { hook: Course }],
  },
  // A watch that starts wakes the topic its task hangs on (the event is Board's own, and Board takes it).
  data: { publishes: [TaskWorkStarted] },
});
