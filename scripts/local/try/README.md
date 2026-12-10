# fy-try

One real Ferretry 5.0 test instance per pull request, on this box. A lead runs it; the owner opens one link.

```
fy-try up <pr> [--no-app] [--slot=0-2]   build the PR's merge commit, start its instance, seed it
fy-try pair <pr>                       show a fresh pairing link until one device pairs
fy-try status                          one line per instance
fy-try down <pr>                       stop it and remove everything of it
```

Run it from a checkout of this repository, inside its dev shell (`direnv exec . scripts/local/try/fy-try …`).

## What `up` does

1. Reads the PR (`gh api`): its branch lives in `kirinnee/ferretry` itself (a fork PR, or one with no head repository,
   is refused: building it would run a stranger's code as you), it is open, its base is `rebuild/5.0-after`, and it has a
   merge commit. Reuses the PR's slot (same home and identity, so the owner stays paired) or takes the lowest free one of
   three (`--slot=0-2` asks for one).
2. Starts the app build (`pwa-pages-try.yaml`, dispatched from the base branch) unless `--no-app`, and waits for its
   `deploy` job. The run is found by its title, exactly `try PR <n>` (the workflow's `run-name`); none within 60 s fails
   with the workflow's URL. Meanwhile it builds the daemon from `refs/pull/<pr>/merge` in a capped transient unit
   (`fy-try-build-<slot>`, in `fy_try.slice`, clean environment), copies `fy`, `fyd` and `fyd-browser-worker` into
   `~/.fy-try/<slot>/bin.new/`, and checks the app origin is compiled into `fyd` there.
3. Only when the compile, that check and the app have all passed: stops the old instance (if any), swaps `bin.new/` in
   for `bin/`, and starts `fy-try-<slot>.service` in `fy_try.slice` (`MemoryHigh=6G`, `MemoryMax=8G`, `TasksMax=4096`,
   `Restart=no`). Any failure before the swap leaves the old instance running and `slots.json` unchanged; one after it
   puts the old binaries back. Ctrl-C or SIGTERM undoes what `up` started, the same way a failure does. Its
   environment is exactly `HOME`, `LANG`, `PATH`, `FY_HOME`, `FY_PORT`.
4. Seeds it at the machine: `gate.yaml` (no passkey), `limits.yaml` (`enabled: false`), `runtime link claude-code` and
   `codex`, and a sample project.
5. Proves the logins are personal, before and after linking (below).

## Where things live

| What          | Where                                                                     |
| ------------- | ------------------------------------------------------------------------- |
| state         | `~/.fy-try/slots.json` (pr, slot, built sha, created, app run id)         |
| a slot        | `~/.fy-try/<slot>/` with `bin/`, `home/` (`FY_HOME`) and `sample/`        |
| port          | `7600 + slot`                                                             |
| unit          | `fy-try-<slot>.service` in `fy_try.slice` (`~/.config/systemd/user/`)     |
| the allowlist | `~/.fy-try/allowed-accounts`: one address per line, `0600`, never printed |

`FY_HOME` is `<slot>/home`, not `<slot>`: a daemon refuses a home that holds other files, and `bin/` is one.

## Rules it keeps

- **Every `fy` call at an instance has a clean environment** (`HOME`, `LANG`, `PATH`, `FY_HOME`, `FY_URL`) and nothing of
  the caller's. A ferret's `FY_SESSION_TOKEN` would turn the admin call into a ferret's, its `FY_HOME` is v4's home, and
  without `FY_URL` a down daemon is started by `fy` itself, outside the unit's cap. Before each write the unit must be
  active and the daemon must report the slot's home.
- **PR code never runs in the caller's shell.** The compile is a unit with a clean environment; the toolchain (the pinned
  bun) is read from this checkout's own dev shell.
- **Units are stopped by exact name.** No pattern, no `pkill`.
- **Nothing steers the paths.** No environment variable sets the root, the home or the repository: the root is always
  `~/.fy-try`, and the repository is always `kirinnee/ferretry`.
- **Personal logins only.** The host Claude account (`~/.claude.json`) and the host Codex account (the `id_token`
  `email` claim in `~/.codex/auth.json`) must each be a line of the allowlist, must not end in `@liftoff.ai`, and Claude's
  organization must not name liftoff. After linking, each runtime must be a plain `store: host` login and the daemon's
  environment must hold no `CLAUDE_CONFIG_DIR` or `CODEX_HOME`, which makes its homes `~/.claude` and `~/.codex`. A
  failure unlinks, stops, and names the check, never the address.
- **No code outside the terminal.** `pair` hands the terminal to `fy pair`, clears the screen and tmux's history after
  every code, and wipes both on Ctrl-C.

## Known limits

- `fy_try.slice` gets `IOWeight=10`, but the user manager here does not delegate the `io` controller, so no `io.weight`
  file exists and the weight has no effect. CPU weight and memory caps are real (`cpu.weight`, `memory.max`).
- A ferret runs in a `tmux-spawn-*.scope` beside the unit, not inside it: the unit's `MemoryMax` covers the daemon, and the
  slice's one `MemoryMax=20G` covers everything. `status` finds those processes by the slot's home in their environment.
- `fy runtime link codex` makes a runtime that cannot launch yet: the daemon reports a `store: host` Codex login as
  "needs sign-in" (`decideStorelessStatus`). Claude Code launches.
- Not here yet (later pieces): evicting the oldest instance (a fourth request is refused), the hourly `reap`, and the
  `try-<n>` terminal on the owner's v4.

Tests: `bun test scripts/local/try`.
