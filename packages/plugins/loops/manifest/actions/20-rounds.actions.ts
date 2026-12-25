/** The round store and the round runner (E9, E10): a make task's rounds, their routes and the `fy round` verbs, and the hooks Board declares for them. */
import { LoopNowSources, ResultRepair, RoundRoles, WorkDispatch } from '@ferretry/plugin-board/contract';
import { manifestFragment, route, verb } from '@ferretry/kernel/manifest';
import { configure, configured, READ, reviewed, STORED, TEXT, use } from '../shared.ts';

export default manifestFragment({
  routes: [
    // E9: the round store. A reviewer ferret's words arrive here (the daemon checks it was started for the round); anyone reads.
    route('GET /v1/rounds/:task/detail', {
      minimum: 'operator',
      caller: 'any',
      capability: use,
      noStore: true,
      audit: READ,
      guard: TEXT,
    }),
    route('GET /v1/rounds/:task/loop', {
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
  ],
  cli: [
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
        {
          flag: '--plan <file>',
          help: "a tiny task's three lines (what, done when, the check), from a file: the Board is not asked about them",
        },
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
      summary: "a make task's round: its head commit, reviewers, findings, verdicts, and the issues and rulings so far",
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
  ],
  hooks: {
    // The live ferrets of every round, for the board's capacity plan (Board declares `board.round-roles`; it never imports Loops)
    // the scheduler's orders for a make task's rounds (`board.work-dispatch`), where each loop is now, for the cards (`board.loop-now`), and
    // who repairs the small notes of a loop's result (`board.result-repair`).
    takes: [{ hook: RoundRoles }, { hook: WorkDispatch }, { hook: LoopNowSources }, { hook: ResultRepair }],
  },
});
