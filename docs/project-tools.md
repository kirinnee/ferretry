# A project's own tools in a ferret's commands

A project often brings its own tools: a folder's `.envrc` puts them on `PATH` and sets a few variables, and
[direnv](https://direnv.net) loads it when a person walks in with their own terminal. A ferret's commands are new shells, so without
this page's part they end with "command not found" (exit 127). With it, a ferret in such a folder finds the tools by itself.

There is nothing to set up. It works where direnv is installed and **the person has allowed that folder once**, as in their own terminal.

## When a folder is loaded

- **Claude Code only, and only in the mode in which nothing asks** (`permissionMode: skip`). There a command runs without a question
  anyway. In every other mode nothing is loaded, and the ferret keeps the instruction it has today: `direnv exec <folder> <command>`.
  What counts is the mode **now**: Claude's hook before each command writes the mode and the time, and an answer older than a minute, or
  none, counts as "unknown" and loads nothing.
- **In the folder a command starts in, and after a `cd` inside the command.** `cd lantern && test-it` from the project folder finds
  lantern's tools; `cd ../kettle` takes lantern's away again before kettle's come. A script the command calls inherits what is loaded, but a
  `cd` inside that script loads nothing.
- **Only with the person's own yes to the file as it is now.** Ferretry asks direnv at every command, before and after the load. A new
  clone, a new worktree and a changed `.envrc` are not allowed yet, so nothing runs. A list of trusted folders in the person's `direnv.toml`
  is not a yes to a file here.
- **Ferretry never allows a folder by itself.** A ferret's `direnv allow`, `permit`, `grant` and `edit` are refused with a sentence that tells it
  to ask the person (a small `direnv` of ours stands before the real one on every ferret's `PATH`, beside our `pkill`:
  [ferret-limits.md](ferret-limits.md)). That stops accidents, not intent.
- **One yes passes: a worktree of a repository the person has allowed.** direnv ties a yes to the folder, so each new worktree has none. When its
  `.envrc` is letter for letter the one of the main checkout, and that one is allowed now, a ferret's `direnv allow` there goes through: it
  is the same yes to the same words. One letter more, a clone, or a main checkout that is not allowed: refused. So is a repository with no main checkout
  (a bare one with worktrees only): there the person allows each worktree.
- A folder the person's own shell hook has already loaded is left alone.

## What is taken

- **A name that is already set is never changed**, `PATH` apart. On `PATH` the folder's own places stand behind Ferretry's and before all
  others.
- **Some names are never taken from a folder**, because they steer the harness, a login or every program: everything of `FY_`, `CLAUDE`,
  `ANTHROPIC`, `CODEX`, `OPENAI`, `GH_`, `GITHUB_`, `GIT_` and `SSH_`, base addresses, proxies and sockets, settings such as `NODE_OPTIONS`,
  `LD_PRELOAD`, `XDG_*` or `PYTHONPATH`, and the shell's own names. A plain address of the project (`DATABASE_URL`, `REDIS_HOST`) is taken, and so
  are `NODE_ENV` and `LD_LIBRARY_PATH`.
- **The folder's file does not see the ferret's own access**: direnv runs without those names and without the names made to hold
  a key (`…_API_KEY`, `…_ACCESS_KEY`, `…_PRIVATE_KEY`, `…_TOKEN`, `…_SECRET`, `…_PASSWORD`).
- What an allowed file sets, keys of the project included, is in the ferret's commands from then on, as it is in the person's terminal.

## What a ferret and a person see

One line, once for each folder: `ferretry: tools of lantern loaded (not taken from it: NODE_OPTIONS)`. Names only, never a value. When nothing
is loaded the line says why: not allowed as it is now, ended with an error, takes longer than 5 seconds, or the mode. The words are fixed; a
folder or file whose name is not a plain name is not printed.

A file the `.envrc` reads can change without a new yes, exactly as in the person's terminal. Then the line names it: `it reads a file that
changed: extra.sh`.

## Time, and what is kept

A folder may take 5 seconds; then it is ended, with everything it started, and is not tried again until its file, the yes or what direnv has
built there changes. What a folder gave is kept for the next command only in the login's runtime folder (`XDG_RUNTIME_DIR`: memory, readable by
this user alone), never in the ferret's session folder, a log or a copy; where a computer has none, the folder is loaded at each command. It goes
when the yes goes, when the mode changes, at each new start of the ferret, and when the ferret stops (by force too) or is deleted. For a ferret
that ended while no daemon ran it goes within five minutes of the daemon's next start; for one deleted in that time, when the login ends. A folder with no `.envrc` starts nothing.

## Not built

- Codex, and Claude Code with fish as its shell.
- A Mac was not tried: written for its older bash, tested on Linux only.
- In bash, a `cd` that an alias of the person's turns into another command.
- A terminal is the person's own shell: there their own direnv hook does this.
