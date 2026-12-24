/** The watches (E12): their routes, the `fy watch` verbs, the hook Asks reads before it archives a topic, and the event a started watch publishes. */
import { TopicActivity } from '@ferretry/core-asks/contract/v2';
import { manifestFragment, route, verb } from '@ferretry/kernel/manifest';
import { LoopsWatchStartedV1 } from '../../contract/index.ts';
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
  hooks: {
    // The watches that still run are asked of Loops when Asks decides whether to archive a topic (`topic.activity`, key `loops`).
    takes: [{ hook: TopicActivity, key: 'loops' }],
  },
  // A watch that starts wakes the topic its task hangs on (Board takes it).
  data: { publishes: [LoopsWatchStartedV1] },
});
