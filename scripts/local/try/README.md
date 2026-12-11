# fy-try

One real Ferretry 5.0 test instance per pull request, on this box, **each inside a Docker container**. A lead runs it;
the owner opens one link.

```
fy-try login claude|codex              sign a try login in (once; personal accounts only)
fy-try login status                    is each try login signed in and allowed?
fy-try up <pr> [--no-app] [--slot=0-2] [--real-logins]   build the PR's merge commit, start its container, seed it
fy-try pair <pr>                       show a fresh pairing link until one device pairs
fy-try link <pr> --out <file>        write ONE connect link into a new private file (two hours); prints nothing secret
fy-try link <pr> --forget <file>     delete such a file
fy-try status                          one line per instance
fy-try down <pr>                       remove its container and everything of it
```

Run it from a checkout of this repository, inside its dev shell (`direnv exec . scripts/local/try/fy-try …`).

## Try logins (read this first)

Try instances sign in with **their own try logins, never yours.** A PR's code runs in the container. If your real
`~/.claude`, `~/.codex` and `~/.claude.json` were mounted, that code could read your tokens, rewrite them, or plant
hooks and MCP servers that your own ferrets later run on the host. So they are not mounted.

Sign the try logins in **once**, on the host, in your terminal (never in a container):

1. `fy-try login claude`: it prints a link. Open it, authorise, paste the code back.
2. `fy-try login codex`: it prints a link and a device code. Open the link, type the code.
3. `fy-try login status`: each says "signed in (allowed)", "signed in (NOT allowed: <rule>)" or "not signed in". No address is printed.

Only **personal** accounts pass: the address must be a line of `~/.fy-try/allowed-accounts` and must not be at a
liftoff domain (`liftoff.ai`, `liftoff.io`, sub-domains), and Claude's organization must not name liftoff. A refused
login is not kept: sign in again with a personal account. A login that is already
signed in and allowed is left alone (`fy-try login` says so and exits 0). `up` refuses, before building anything,
until both are signed in: "Sign in the try logins first: fy-try login claude && fy-try login codex".

**`--real-logins`** (on `up`, per call) mounts your real homes as before and prints a loud warning. Use it only for a PR
whose review is READY and CI is green, one instance at a time, and only when the owner asks for it on that PR. Never for
an unreviewed PR. A rebuild uses only the flag of that call: `fy-try up 3049 --slot=0` with no flag moves a real-login
slot onto the try logins and keeps its home (pairing kept). `status` shows `logins: try` or `logins: REAL (owner's)`.

**How a sign-in is kept safe.** The try containers can write the try-login folders, so the host CLI never runs in them.
`fy-try login` signs in into a fresh folder, `~/.fy-try/staging/<harness>-…` (0700, never mounted), proves the account
there, and only then puts the credential files into the try login: Codex `auth.json`; Claude `.claude/.credentials.json`
and `.claude.json`. Each is written as a temp file in its folder and `rename`d over the name, so a link a container planted
there is replaced, never followed. The staging folder is deleted, also on Ctrl-C, SIGTERM or SIGHUP (the harness is ended first; exit 130 / 143 / 129;
a **second** signal while the harness is still running kills it outright, so Ctrl-C twice always gets out),
and every `login` first sweeps staging folders older than an hour that an earlier crash left (real folders you own only; a link is never followed). The host reads a try-login file (and the slot's own login yaml) only without following
a link: a link, FIFO or other non-plain file is reported as "tampered: <path>; delete the try-login folder and sign in
again" and is never read. A plain file over its cap is "too large: <path>", never "tampered": 16 MiB for `.claude.json`
(Claude keeps its history there and it grows), 1 MiB for `auth.json`, `.credentials.json` and a slot yaml.
**The slot home (`~/.fy-try/<n>/home`) is the container's.** A name taken from it (a runtime's login id) is checked as ONE
entry name (not empty, at most 128 bytes, no `/` or `\`, not `.` or `..`, no control character) before it is part of a host
path, or the login is "unknown". The read walks `home` → `config` → `logins` → file **by file descriptor** (Linux): the
home is opened `O_DIRECTORY|O_NOFOLLOW`, each next folder and the file are opened as `/proc/self/fd/<parent>/<name>` with
`O_NOFOLLOW`, and each descriptor is judged by its own `fstat` (a folder you own; a plain single-link file within the cap).
No step looks a path up a second time, so a container that swaps a folder for a link while it is read (even with
`renameat2(RENAME_EXCHANGE)`) can only cause a refusal or the bytes of its own file, never a read outside the slot home
(measured: 0 of 200,000 reads leaked; the earlier `lstat` + `realpath` walk leaked 3 % of them). Anything a container wrote
that is printed (a runtime's name or store, an environment name) is shown with control characters replaced by `?`, so it
cannot move the cursor or forge a line on your terminal.
`.claude.json` is mounted as a single file and the sign-in replaces it, so an instance that is **already running** keeps the
old file until its next `fy-try up`.
A failed rebuild puts the old container back with the **try** logins unless that same call passed `--real-logins`; if the
try logins are missing it stays stopped, with a sentence.
**A rebuild never deletes or rewrites what it did not create.** When the slot's home already exists, `up` removes no
runtime, login, profile, project or config file, whatever a check says: a failed login check removes only the new container and
any runtime that very call linked, leaves the home byte-identical, and starts the old instance again (a failure about the
environment or the account leaves it stopped instead). `gate.yaml` and `limits.yaml` are written on a rebuild only when they
are absent from the home (read from the disk, not from `config status`: a held, broken or unreadable file is still the owner's and is never rewritten). The ferrets of the old instance are stopped (the binary changes), named in the output, and kept: they
can be resumed once the new instance is up.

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
   sample FOLDER (`/home/kirin/sample` in the container). It is NOT registered as a project: you do the Project step yourself
   and pick it from the list.
8. Proves the logins are personal, before and after linking (below).

## The connect link (`fy-try link`)

`fy-try link <pr> --out <file>` puts **one** connect link for the instance into a file, so a lead can hand it to the owner on his
agenda without a terminal step. **Nothing secret is printed**: the only output is `wrote a 120-minute single-use link for PR <n> to
<file>`. The code is minted with `fy pair --no-wait` inside the container, its screen is held in memory, the one link line is cut
out of it and the rest is dropped.

```
fy-try link 3100 --out ~/links/pr-3100.txt             one link, one new file
fy-try link 3100 --out ~/links/pr-3100.txt --replace   a fresh link over the old file (temp file + rename; a link planted there is replaced, never followed)
fy-try link 3100 --out ~/links/pr-3100.txt --roll 240  keep a live link in the file for up to 240 minutes (1-720), see below
fy-try link 3100 --forget ~/links/pr-3100.txt          delete the file (only a plain file of yours; never through a link)
```

**What the link is.** The ordinary pairing link (`https://try-pr-<n>.ferretry-try.pages.dev/pair#v1;…`), valid **120 minutes (two hours)** and
**single use**. The two hours are **the code only**: once a device has paired it keeps its grant until it is revoked or sits unused
for a day (`idleExpiryDays: 1`). To end it sooner: `fy device revoke` inside the container, or `fy-try down <pr>`, which removes the
whole instance. The file is a live credential for its two hours (and, copied onto the owner's agenda item, so is the copy: an
owner-accepted residual for try instances only, closed once the code is paired or expired).

**What the holder gets.** A **full device grant on that instance, with no passkey** (the instance is seeded with the unlock and
per-act step-up off): a terminal as the container user, its files, a browser, ferrets on the logins mounted there, and network out.
**Not** the host's other files, docker, the other instances, or the owner's Ferretry 4 / `fy5`: those are not mounted. The file is
`0600`, made `O_CREAT|O_EXCL|O_NOFOLLOW` in an existing folder you own that nobody else can write, and `--out` refuses `/dev`,
`/proc` and `/sys` (the link must never reach a terminal or a pipe). A second `link` on the same name needs a new name or `--replace`.

**Which instances get two hours.** All of them: the lifetime is a property of the daemon build (`docs/pairing.md`, "Try builds only"); there is no
shorter option on any daemon, and every `fy-try` build is a try build.

- Every instance, try logins or the owner's real ones (`up --real-logins`), is compiled with the try switch (owner order, 2026-12-11). It boots
  only here: try origin, port 7600-7602 and `FY_TRY_SLOT` 0-2 (`fy-try` sets that variable on every container). No flag is needed.
- A real-login instance prints one extra line on `link` saying its real logins are mounted. **`--owner-asked` is accepted and ignored** (old
  commands still work); nothing refuses any more.
- Nothing a container can write changes any of this: the compile define is that build's, and `slots.json` lives in `~/.fy-try/`, outside every container mount (only `<slot>/bin` and `<slot>/home` are mounted),
  and is read without following a link (a link, FIFO or hard link is refused with a sentence).
- `link` also reads the clock on the code the daemon actually minted: a build without the switch writes its 2-minute link and says
  to rebuild, and a code that is neither 2 minutes nor 2 hours is refused and nothing is written.

**`--roll <minutes>`** (1-720) keeps the file holding a live link, and **mints a new code only when it must**, because a newer
mint kills the live one: when a device has paired since the last mint (the code is spent; it prints `paired; fresh link written`),
or when the current code is within 5 minutes of expiring, and never earlier. It stops at the end of the time (or on Ctrl-C/TERM, or
if the container stops) and **deletes the file**. It prints only start, paired, stopped and done lines.

**One minter per instance.** `link` and `pair` both take a lock (`~/.fy-try/<slot>/link.lock`, `O_EXCL`, holds the pid; a dead pid
is stale and taken over) and refuse while another holds it, because a second mint replaces the code the first is showing.
`fy-try pair` (the terminal loop) works as before otherwise.

## The container

| Rule      | Value                                                                                                             |
| --------- | ----------------------------------------------------------------------------------------------------------------- |
| name      | `fy-try-<slot>` (build: `fy-try-build-<slot>`); only these two shapes are ever acted on, by exact name            |
| flags     | `--init --user 1000:1000 --restart no --memory 8g --memory-swap 8g --pids-limit 4096 --cpu-shares 256`            |
| network   | bridge; no `-p`: the daemon only dials out (the hosted relay)                                                     |
| never     | no docker socket, no `--privileged`, no docker-in-docker, no `--network host`, no added capability                |
| env       | `HOME LANG PATH FY_HOME FY_PORT FY_TRY_SLOT`, nothing from the caller (`CLAUDE_CONFIG_DIR`, `CODEX_HOME`, tokens) |
| `FY_HOME` | `/home/kirin/.ferretry` inside (see below); the host side is `~/.fy-try/<slot>/home`                              |

Mounts, and nothing else of the home:

| Host                                   | In the container           | Mode |
| -------------------------------------- | -------------------------- | ---- |
| `/nix/store`                           | `/nix/store`               | ro   |
| `~/.fy-try/<slot>/bin`                 | `/fy/bin`                  | ro   |
| `~/.fy-try/<slot>/home`                | `/home/kirin/.ferretry`    | rw   |
| `~/.fy-try/logins/claude/.claude`      | `/home/kirin/.claude`      | rw   |
| `~/.fy-try/logins/claude/.claude.json` | `/home/kirin/.claude.json` | rw   |
| `~/.fy-try/logins/codex`               | `/home/kirin/.codex`       | rw   |

That is the default. With `--real-logins` the last three rows are instead `~/.claude`, `~/.claude.json` and `~/.codex`
(same paths, rw), the mounts of before. In the default mode `up` refuses (and removes) a container with any mount source
that is, or lies under, the real `~/.claude`, `~/.codex` or `~/.claude.json`.

Only `/nix/store`, never `/nix`: `/nix/var` holds the host's nix-daemon socket, `kirin` is a trusted nix user, and a
read-only mount does not stop `connect()`. `up` refuses (and removes) a container whose mounts expose `/nix/var` or `/nix`,
and refuses any mount path holding `,` or `=` (they would add `--mount` keys) or a `HOME` that is not uid 1000's passwd home.

The tools (tmux, git, claude, codex, bun) come through `/nix/store/...`; `PATH` is `/fy/bin`, then `readlink -f
~/.nix-profile` resolved ON THE HOST plus `/bin`, then `/usr/bin:/bin`.

Why `FY_HOME` is `~/.ferretry` inside: a ferret's own `fy` is given no `FY_HOME`, `FY_URL` or `FY_PORT`, so it finds its
daemon through the default home's run record. At any other path it dials 7457 and is refused (measured: every `fy` call a
ferret made failed with `ECONNREFUSED`).

Why the Claude account file is mounted as a single file: a rename onto a bind-mounted file fails with `EBUSY`, but Claude Code
then writes the file in place (measured: the file changed, stayed valid JSON, no temp file was left). No copy of any
credential is made, and none is ever baked into an image.

Every `fy` call at an instance is `docker exec` into its container (with `FY_URL` set), so nothing can start a stray
daemon on the host. `pair` uses `docker exec -it` and still runs `tmux clear-history` on the HOST pane.

## Where things live

| What          | Where                                                                                                              |
| ------------- | ------------------------------------------------------------------------------------------------------------------ |
| state         | `~/.fy-try/slots.json` (pr, slot, built sha, created, app run id, logins)                                          |
| a slot        | `~/.fy-try/<slot>/` with `bin/` and `home/`                                                                        |
| trusted base  | `~/.fy-try/base`: a worktree of `origin/rebuild/5.0-after`, only for its PATH                                      |
| port          | `7600 + slot` (inside the container; nothing is published)                                                         |
| cache         | the docker volume `fy-try-bun-cache-<pr>` (one per PR; `down` removes it)                                          |
| the allowlist | `~/.fy-try/allowed-accounts`: one address per line, `0600`, never printed                                          |
| try logins    | `~/.fy-try/logins/{claude,codex}` (`0700`): `claude` is a HOME (`.claude/`, `.claude.json`), `codex` a CODEX_HOME  |
| sample        | `/home/kirin/sample` in the container's own layer (made again by every `up`; a folder, never a registered project) |

## Rules it keeps

- **Containers are acted on by exact name.** No pattern, no `prune`, no `docker rm $(…)`, no `pkill`.
- **PR code never runs on the host.** The compile is a throwaway container over an exported copy of the merge commit.
- **Personal logins only.** The try Claude account (`~/.fy-try/logins/claude/.claude.json`; with `--real-logins`, `~/.claude.json`) and the try Codex account (the `id_token` `email`
  claim in `~/.fy-try/logins/codex/auth.json`; with `--real-logins`, `~/.codex/auth.json`) must each be a line of the allowlist, must not be at a liftoff domain, and Claude's
  organization must not name liftoff. After linking, each runtime's login must be `store: host` with only the keys `harness`, `store`, `pool` and
  `label` (the last two only describe the login; `home`, `path`, `env` or a nested block, which includes a `disabled:` block, could point it at another
  folder or account, so they are refused, and the sentence names them), and the daemon's environment must hold no
  `CLAUDE_CONFIG_DIR` or `CODEX_HOME`, which makes its homes `~/.claude` and `~/.codex`. The check may refuse to START a new
  instance (the runtimes that call linked are removed, and the container); on a rebuild it only fails with a sentence. It names the
  check, never the address.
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

- **The try logins are mounted read-write, so every try instance can reach them.** PR code, or any ferret inside an
  instance, can use them, read `logins/claude/.claude/.credentials.json` and `logins/codex/auth.json` and send them out over
  the bridge network, and plant hooks, plugins or MCP servers in them. Those run only in other try instances (they share the
  try logins), not on the host. The owner's own `~/.claude`, `~/.claude.json` and `~/.codex` are no longer reachable in the
  default mode, which is what closed the way out of the container. Try accounts are personal, so a leak costs that
  account, not the owner's. Only branches of `kirinnee/ferretry` are built (a fork PR is refused).
- **`--real-logins` is the old exposure, on purpose.** The PR's code gets the owner's real logins read-write: it can read and
  rewrite them and plant hooks or MCP servers that his own Claude and Codex run on the host. That is why it is only for a
  READY, green, reviewed PR the owner asked for.
- A try login is signed in on the host with the harness's own CLI and a minimal environment, never by PR code, and never
  in a folder a container can write (see "How a sign-in is kept safe"). Before a start, each try-login mount source is
  resolved and must be exactly its own path, with no link in it.
- A container can still plant a link where a try-login file should be. The host then says "tampered", `up` refuses, and the
  next `fy-try login` replaces the link without touching its target.

- `fy runtime link codex` makes a runtime that cannot launch yet (above). Claude Code launches.
- Not here yet (later pieces): evicting the oldest instance (a fourth request is refused), the hourly `reap`, and the
  `try-<n>` terminal on the owner's v4.

Tests: `bun test scripts/local/try` (and `scripts/validate/try-instance.test.ts` for the guard that keeps the try switch off every other build).
