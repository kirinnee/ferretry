# fy-try

One real Ferretry 5.0 test instance per pull request, on this box, **each inside a Docker container**. A lead runs it;
the owner opens one link.

```
fy-try up <pr> [--no-app] [--slot=0-2]   build the PR's merge commit, start its container, seed it
fy-try pair <pr>                       show a fresh pairing link until one device pairs
fy-try status                          one line per instance
fy-try down <pr>                       remove its container and everything of it
```

Run it from a checkout of this repository, inside its dev shell (`direnv exec . scripts/local/try/fy-try …`).

## Why a container

A test instance runs a PR's code. On the host that code runs as `kirin` and can touch every file he owns. In a container
it can touch only what is mounted into it (below), and a PR's build runs in a throwaway container of its own.

## What `up` does

1. Reads the PR (`gh api`): its branch lives in `kirinnee/ferretry` itself (a fork PR, or one with no head repository,
   is refused: building it would run a stranger's code as you), it is open, its base is `rebuild/5.0-after`, and it has a
   merge commit. Reuses the PR's slot (same home and identity, so the owner stays paired) or takes the lowest free one of
   three (`--slot=0-2` asks for one).
2. Builds the local image `fy-try-base` if it is missing or `Dockerfile` changed (`debian:trixie-slim`, `ca-certificates`,
   a real `kirin` 1000:1000 entry in `/etc/passwd` and `/etc/group`; nothing secret; the Dockerfile goes in on stdin, so no
   folder is sent as a build context).
3. Starts the app build (`pwa-pages-try.yaml`, dispatched from the base branch) unless `--no-app`, and waits for its
   `deploy` job. The run is found by its title, exactly `try PR <n>`; none within 60 s fails with the workflow's URL.
4. Builds the daemon from `refs/pull/<pr>/merge`: the commit is exported with `git archive` (a plain folder, no `.git`) and
   compiled in `fy-try-build-<slot>`, a `--rm` container with `/nix/store` read-only, the tree at `/src`, the named volume
   `fy-try-bun-cache-<pr>` (one per PR) for bun's download cache, `HOME=/tmp/home`, the bridge network (bun install needs it) and 8 g of
   memory. Its PATH is the `/nix/store` entries of the dev-shell PATH of a **trusted** checkout of the base branch,
   `~/.fy-try/base`, which `up` keeps at `origin/rebuild/5.0-after` under a lock, with a minimal environment (`HOME`, and
   `PATH` of the direnv, git and nix folders plus `/usr/bin:/bin`): direnv and nix run there and never on a PR's tree.
   `FY_BUILD_TIME` (the merge commit's own time) is passed in because the export has no git history.
5. Copies `fy`, `fyd`, `fyd-browser-worker` into `~/.fy-try/<slot>/bin.new/` (each must be a regular file with one name:
   a symlink, FIFO, device or hard link left by the PR's build is refused, and the copy never follows a link) and checks the app origin is compiled into
   `fyd`. Only when the compile, that check and the app have all passed: removes the old container (exact name), swaps
   `bin.new/` in for `bin/`, and starts `fy-try-<slot>`. A failure before the swap leaves the old instance running and
   `slots.json` unchanged; one after it puts the old binaries back. Ctrl-C undoes what `up` started the same way.
6. Reads the running container back from `docker inspect` and refuses (and removes) an instance that is not exactly the
   shape below.
7. Seeds it: `gate.yaml` (no passkey), `limits.yaml` (`enabled: false`), `runtime link claude-code` and `codex`, and a
   sample project.
8. Proves the logins are personal, before and after linking (below).

## The container

| Rule      | Value                                                                                                  |
| --------- | ------------------------------------------------------------------------------------------------------ |
| name      | `fy-try-<slot>` (build: `fy-try-build-<slot>`); only these two shapes are ever acted on, by exact name |
| flags     | `--init --user 1000:1000 --restart no --memory 8g --memory-swap 8g --pids-limit 4096 --cpu-shares 256` |
| network   | bridge; no `-p`: the daemon only dials out (the hosted relay)                                          |
| never     | no docker socket, no `--privileged`, no docker-in-docker, no `--network host`, no added capability     |
| env       | `HOME LANG PATH FY_HOME FY_PORT`, nothing from the caller (`CLAUDE_CONFIG_DIR`, `CODEX_HOME`, tokens)  |
| `FY_HOME` | `/home/kirin/.ferretry` inside (see below); the host side is `~/.fy-try/<slot>/home`                   |

Mounts, and nothing else of the home:

| Host                    | In the container        | Mode |
| ----------------------- | ----------------------- | ---- |
| `/nix/store`            | `/nix/store`            | ro   |
| `~/.fy-try/<slot>/bin`  | `/fy/bin`               | ro   |
| `~/.fy-try/<slot>/home` | `/home/kirin/.ferretry` | rw   |
| `~/.claude`             | `~/.claude` (same path) | rw   |
| `~/.codex`              | `~/.codex` (same path)  | rw   |
| `~/.claude.json`        | `~/.claude.json`        | rw   |

Only `/nix/store`, never `/nix`: `/nix/var` holds the host's nix-daemon socket, `kirin` is a trusted nix user, and a
read-only mount does not stop `connect()`. `up` refuses (and removes) a container whose mounts expose `/nix/var` or `/nix`,
and refuses any mount path holding `,` or `=` (they would add `--mount` keys) or a `HOME` that is not uid 1000's passwd home.

The tools (tmux, git, claude, codex, bun) come through `/nix/store/...`; `PATH` is `/fy/bin`, then `readlink -f
~/.nix-profile` resolved ON THE HOST plus `/bin`, then `/usr/bin:/bin`.

Why `FY_HOME` is `~/.ferretry` inside: a ferret's own `fy` is given no `FY_HOME`, `FY_URL` or `FY_PORT`, so it finds its
daemon through the default home's run record. At any other path it dials 7457 and is refused (measured: every `fy` call a
ferret made failed with `ECONNREFUSED`).

Why `~/.claude.json` is mounted as a single file: a rename onto a bind-mounted file fails with `EBUSY`, but Claude Code
then writes the file in place (measured: the file changed, stayed valid JSON, no temp file was left). No copy of any
credential is made, and none is ever baked into an image.

Every `fy` call at an instance is `docker exec` into its container (with `FY_URL` set), so nothing can start a stray
daemon on the host. `pair` uses `docker exec -it` and still runs `tmux clear-history` on the HOST pane.

## Where things live

| What          | Where                                                                         |
| ------------- | ----------------------------------------------------------------------------- |
| state         | `~/.fy-try/slots.json` (pr, slot, built sha, created, app run id)             |
| a slot        | `~/.fy-try/<slot>/` with `bin/` and `home/`                                   |
| trusted base  | `~/.fy-try/base`: a worktree of `origin/rebuild/5.0-after`, only for its PATH |
| port          | `7600 + slot` (inside the container; nothing is published)                    |
| cache         | the docker volume `fy-try-bun-cache-<pr>` (one per PR; `down` removes it)     |
| the allowlist | `~/.fy-try/allowed-accounts`: one address per line, `0600`, never printed     |
| sample        | `/home/kirin/sample` in the container's own layer (made again by every `up`)  |

## Rules it keeps

- **Containers are acted on by exact name.** No pattern, no `prune`, no `docker rm $(…)`, no `pkill`.
- **PR code never runs on the host.** The compile is a throwaway container over an exported copy of the merge commit.
- **Personal logins only.** The host Claude account (`~/.claude.json`) and the host Codex account (the `id_token` `email`
  claim in `~/.codex/auth.json`) must each be a line of the allowlist, must not end in `@liftoff.ai`, and Claude's
  organization must not name liftoff. After linking, each runtime must be a plain `store: host` login and the daemon's
  environment must hold no `CLAUDE_CONFIG_DIR` or `CODEX_HOME`, which makes its homes `~/.claude` and `~/.codex`. A
  failure unlinks, removes, and names the check, never the address.
- **Nothing steers the paths.** No environment variable sets the root, the home or the repository.
- **No code outside the terminal.** `pair` refuses unless stdin and stdout are both terminals ("run this in the owner's
  terminal"), hands the terminal to `fy pair`, clears the screen and tmux's history after
  every code, and wipes both on Ctrl-C.

## What does not work in a container

- **The harnesses' own sandboxes.** `bwrap` fails inside (`No permissions to create a new namespace`: Docker's default
  seccomp profile), and `codex sandbox linux` fails the same way. On this host it fails too (`setting up uid map:
Permission denied`), so a container changes nothing here.
- **Docker inside a ferret.** There is no socket, so `docker ps` says it cannot connect; `docker` the program exists in
  the nix profile but has nothing to talk to. That is the point.
- **Ferret limits and systemd.** There is no user systemd inside; the daemon says "ferret limits are not enforced" and
  `limits.yaml` is `enabled: false`. The container's own cap (8 g, 4096 pids, cpu-shares 256) is the limit.
- **Codex ferrets.** The 5.0 daemon refuses a `store: host` Codex login ("not in 5.0 yet") on the host and in the
  container alike. The Codex CLI itself, with the mounted `~/.codex`, signs in and answers inside the container.
- **A browser sandbox.** The product starts Chromium with `--no-sandbox` on Linux everywhere; it starts and loads pages in
  the container.
- **Notifications and voice audio** are not tried: a container has no sound device or desktop session (guess).

## Known limits

- **The two logins are mounted read-write, so the instance can reach them.** `~/.claude`, `~/.claude.json` and `~/.codex`
  are the host's own, mounted at the same paths. PR code, or any ferret inside the instance, can therefore plant hooks,
  plugins or `mcpServers` in `~/.claude/settings.json` / `~/.claude.json`, or a notify command or MCP server in
  `~/.codex/config.toml`, and the owner's host Claude and Codex (v4, fy5, his own shells) will later run them as `kirin`.
  It can also read `~/.claude/.credentials.json` and `~/.codex/auth.json` and send them out over the bridge network. The
  container is not a boundary for these three paths. What limits it: only branches of `kirinnee/ferretry` are built (a fork
  PR is refused), so the code is the owner's own team's.

- `fy runtime link codex` makes a runtime that cannot launch yet (above). Claude Code launches.
- Not here yet (later pieces): evicting the oldest instance (a fourth request is refused), the hourly `reap`, and the
  `try-<n>` terminal on the owner's v4.

Tests: `bun test scripts/local/try`.
