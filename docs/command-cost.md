# What each kind of command cost

`commands` in the Context answer (`GET /v1/ferrets/:ferretId/context`, one ferret or a whole pack) says, per kind of command
(tests, type checks, builds, git, file reads, MCP tools…), how often it ran, how long it took and what its **output** cost in
tokens and dollars. The wire contract is `packages/plugins/usage/contract/command-cost.ts` (its comments are the spec); the
count is `packages/plugins/usage/daemon/lib/context/command-cost.ts`.

It **rides on Context's fold**: the transcript is read once, each request is priced once, and repeated records, forks and
compactions are handled where Context handles them. It adds a small bounded state to the fold (14 groups, the pending-call
table, at most 64 runs left running, 16 handles each and 16 remembered requests).

## What is measured

- **Runs, failures and time.** One run per tool call the ferret made itself; a call inherited from a fork is no run. A run's
  time is call to result; a command left running (Claude background, Codex `running`) is call to its first `ended` report,
  and a poll is no run — what it returns is output of the command it polls. A run whose end was never seen is `endUnknown`
  and in no total, and no time is ever negative.
- **Input dollars** are the input part of the cost Context already shows (cached + rebuilt + fresh), so a share is always of
  that number. Rows plus `otherInputUsdMicros` add up to it exactly, in whole micros (largest remainders, rounded once).

## What is estimated

- **Output tokens** are output bytes / 4, scaled down per request so every source together never exceeds what the request was
  billed.
- **`usdFirst` / `usdCarried`.** An output is paid once as new input and again on every later request that still carries it,
  until a compaction ends it. The old part of a prompt comes first, so the cache covers it first: tokens added since the
  previous request pay the uncached price while they fit in the uncached part, and the old tokens pay what the cache did not
  cover (the cache price, or more when the cache had expired). The worked example, with every number by hand, is the first
  test in `packages/plugins/usage/tests/unit/context/command-cost.test.ts`.

## What is left out

- The text the model wrote to **start** a command, messages, the system prompt and files typed in: all `other`.
- Output the model wrote (the price of output is not in `inputUsdMicros`).
- A request with no price gives its groups `unpricedRequests` and no dollars (`null` when none of the group's requests had
  one); the answer is `partial`, as it is when a transcript was not read to its end or a table of running commands was full.
- A request reported again replaces its earlier share; one no longer remembered (more than 16 requests ago) leaves the
  difference in `other`, never in a group twice.
- A Codex script that names no `exec_command`, `write_stdin` or `wait` anywhere in its whole text (a patch, another tool
  called from code) runs no command: it is an other **tool**, not an other command. One that names them is a command even when
  its text is no plain string (a template, a variable).
- A Codex script that writes its command as a template, a single-quoted string, `String.raw` or a name (a `const` with such a
  literal in the same script) is read by its literal text only: in a template with `${}` one plain word stands where each `${...}` stood (`cd ${dir} && bun test`
  is a test; a program that IS the placeholder has no kind); nothing is ever evaluated, and a command that is computed or a
  parameter has no kind. A name counts only when it is one `const` declared once in the script and never a parameter or a
  loop name; a literal that goes on (`"a" + b`) is not read; `\n` `\t` `\r` and a line continuation have their real value in a
  template or single quote, and `String.raw` keeps the backslash.
- A call that only asks a person (a question, a plan to approve) is **not a command**: no run, no time, no row; the answer's
  tokens stay in `other`.
- A script that starts several commands is **one run**: it ends with the last of them and failed if any command did. A poll
  that is answered with another handle (a cell that became a session) is the same command going on, not an end. A result cut
  short never records an end (the run counts in `endUnknown`); see the reader's `scriptOutcome`.
- No command line, path or tool name leaves the daemon: only the fixed group words and numbers.
