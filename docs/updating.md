# Updating the daemon

How a machine learns that a newer Ferretry exists, and how it gets onto it — by one click, by one
command, or by the steps its install method needs. Read this before changing anything under
`fy update`, `/v1/daemon/update` or Settings › Machines › _machine_ › About.

## The one-sentence version

**The daemon works out how it was installed, asks GitHub for the latest release at boot and at most
every six hours, and updates itself only where its install method can be updated without `sudo` and
without rewriting somebody's configuration — every other method gets the exact steps instead.**

## Install methods

The daemon and `fy` classify the same facts with the same pure function
(`classifyInstallMethod` in `packages/plugins/updates/contract/install.ts`), so `fy daemon status` and
the app can never disagree about what a machine is.

The facts are: the path the daemon was **launched as** (what the unit file or `PATH` names), the same
path with **symbolic links resolved**, the **chain of links between the two**, the user's home, the
platform, the nix profile element that holds a store path on that chain (from `nix profile list
--json`), and whether a system package manager owns the file.

**Read the chain, not just the end of it.** The `ferretry` flake package is a symlink join:
`~/.nix-profile/bin/fyd` → `/nix/store/<hash>-ferretry/bin/fyd` → `/nix/store/<hash>-fyd-<version>/bin/fyd`.
The profile element holds the OUTER path, which the fully resolved file is not under — so an element is
matched against every store path the launched path passes through, never against the resolved file
alone. The `home-manager-path` element is home-manager's own generation; it is never "the element".

**How home-manager is told apart from a system install.** home-manager always builds a package
environment named `<hash>-home-manager-path`, and every executable it installs is linked through it.
Walking the launched path's links therefore shows it (`passes through home-manager-path`) with no
`sudo` and no command: a single `readlink` per component. That one fact separates the two things
`/etc/profiles/per-user/<user>/bin` can be:

- **home-manager inside nix-darwin or NixOS** (`home-manager.useUserPackages = true`): the chain
  passes through `home-manager-path`. Reported as **home-manager (via nix-darwin|NixOS)**.
- **a package the system itself puts in the user's profile** (`users.users.<u>.packages`), and
  anything under `/run/current-system/sw/bin` (`environment.systemPackages`): no `home-manager-path`
  on the chain. Reported as a **nix-darwin** or **NixOS** module.

| method           | how it is recognised                                                                                           | update                                                                          |
| ---------------- | -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `homebrew`       | the resolved path is under `…/Caskroom/<cask>/`, where `<cask>` is `<product>`, `<product>@4` or `<product>@5` | **self**: `brew update`, `brew upgrade --cask <cask>`, restart                  |
| `nix-profile`    | a store path reached through the user's nix profile, held by a profile element                                 | **self**: install a guarded locked revision, replace the element, then restart  |
| `nix-shell`      | the launched path is itself a `/nix/store/…` path (an ephemeral `nix shell`)                                   | **switch**: offer a nix profile install; never silently                         |
| `nix-module`     | a store path reached through home-manager, nix-darwin or NixOS (see above)                                     | **manual**: bump the flake input, then switch                                   |
| `system-package` | `dpkg` or `rpm` owns the file (`/usr/bin/<daemon>` from the deb/rpm)                                           | **manual**: the exact `sudo apt`/`sudo dnf` command                             |
| `standalone`     | a release archive or `install.sh` binary anywhere else                                                         | **self**: download, verify the signature, swap, keep a rollback of the programs |
| `unknown`        | a development build (`bun …/fyd.ts`) or anything the rules above do not recognise                              | **manual**: none — said so                                                      |

Two things deliberately do NOT self-update:

- **A home-manager / nix-darwin / NixOS module** is pinned by the flake input in someone's own
  configuration. Changing that pin is changing their configuration, which is theirs. The app shows
  `nix flake update <input>` and the one switch command for that flavour. When home-manager runs
  inside nix-darwin or NixOS the switch is the **system** rebuild (`darwin-rebuild switch --flake .` /
  `sudo nixos-rebuild switch --flake .`) — there is no separate `home-manager switch`, and the
  step says so. Standalone home-manager uses `home-manager switch --flake .`.
- **A deb or rpm** needs `sudo`, and the daemon never asks for root. The app shows the command.

## Why the nix profile, and never a store path

`nix shell github:kirinnee/ferretry` puts a `/nix/store/<hash>-ferretry/bin` directory on `PATH`.
A unit file must record an absolute path, so it records that store path — and the next
`nix-collect-garbage` can delete it (the GC root `fy` takes is a mitigation, not a fix). Updating
means running `nix shell` again and reinstalling the unit by hand.

A nix profile gives a **stable** path: `~/.nix-profile/bin/<daemon>` is a link that moves when the
profile moves. `fy daemon install` records the path it finds on `PATH` without resolving it, so a
profile install's unit names the profile link. Guarded updates replace that profile element with an
immutable revision before restarting (see [artifact checks](#the-version-judged-is-the-version-installed)). `fy daemon install` on a `nix-shell` daemon therefore offers to run
`nix profile install github:kirinnee/ferretry` first (it asks; `--yes` does not answer it for you).

`fy update` on a `nix-shell` daemon explains this and offers the same switch; it changes
nothing unless asked (`--switch-to-profile`, or answering yes). The app's button for it is labelled
as a switch, not as an update.

## Knowing the latest version

- **Source**: the GitHub releases list, `GET /repos/<owner>/<product>/releases?per_page=20` (newest first) — the same
  releases GoReleaser publishes (see [Semantic Release](standards/semantic-release/index.md)). A stable build is offered the
  newest STABLE release of **its own major**: never an older or later major, a draft or a pre-release. It does not ask
  `releases/latest`, because while 5.x is held that stays on 4.x and a 5.x would hear "up to date" for ever. A test build
  (`5.0.0-rc.1`) is offered the newest release of its major, pre-releases included. `fy daemon update` reads the same list
  once and also hears of a later major (told, never installed unasked). One release is about 17 KB, so 20 are about 420 KB; the
  answer is capped at 1 MiB, in the daemon and in `fy`. **Only the newest 20 are read, on purpose:** once 5.x is being released
  the newest releases are 5.x, so the first page holds the newest of the running major; paging would cost megabytes for nothing.
  "Stable" is read from the tag itself — `vX.Y.Z`, no pre-release part, with the `v` — AND GitHub saying it is neither a draft nor a
  pre-release. If the list is read well and holds releases but none of the running major, the check stays a **failed** one (no new
  state), with one sentence as its reason ("No 5.x release found yet. This looks like a test build."; the number is the running
  major, "found" because only the 20 newest are read), so the check time and the last good answer stay on screen. Settings › Updates
  and `fy` read it as "no release yet", not as a failure. Garbage, an empty list, drafts only, a refused answer and no network keep
  their old sentences ("GitHub did not name a published release", "GitHub answered 403", "could not reach GitHub"). The changelog link is the release page.
- **When**: once at boot, then at most every six hours — at the daemon's first look after that, which is
  never more than fifteen minutes late. A version compare only — nothing is
  downloaded until somebody asks for the update.
- **Cache**: `<state home>/state/updates/update/latest.json` (beside it: `report.json`, the last outcome; `state/updates/update.log`, the client's output; the setting is `config/updates.yaml`, `autoInstall`, off by default and turned on by a held edit the owner confirms), so a restart inside the six hours does not ask again.
- **Failure**: the check never fails a boot and never retries in a loop. A failed check is reported
  as such ("could not reach GitHub"), and the last good answer, if any, stays on screen with its age.
- **Off**: a development build run from source never asks (it has no release to compare with), and
  `FY_UPDATE_CHECK=off` in the daemon's environment switches the check off — which is also how a
  suite that boots a real daemon stays off the network. The kernel reads the switch and folds it into
  `kernel.updateHost.checks` (a compiled build AND not `off`), so the Updates plugin never reads the environment.

## The rolling preview build

A test build of 5.0 is the GitHub pre-release `v5-preview`, replaced each time the preview app of a newer green build goes live
([CI/CD](standards/ci-cd/index.md#rolling-preview)). Install it, or update to the newest, by running the installer again:

```bash
curl -fsSL --connect-timeout 30 --max-time 600 https://github.com/kirinnee/ferretry/releases/download/v5-preview/install.sh | CHANNEL=preview bash
```

An Ubuntu desktop has no `curl`; there the same line starts with `wget -nv -O-` in place of `curl` and its options.

- **After v5.0.0 exists** a preview machine reports 5.0.0 as well, and is offered 5.0.1: it moves to the release by running the release's install line once (the installer with `VERSION=v<version>`, as on the get-started page), because the preview is unsigned and not on any package manager.
- **It updates by installer only.** It is unsigned, so the standalone updater refuses it (no signature, no trusted key), and the binaries report
  `5.0.0`, which is not a pre-release version, so the daemon reads the stable list of its own major (a v4 release is another major, never offered).
- **No updater names it.** v4's checks read `releases/latest`, which never lists a pre-release (`parseGitHubLatestRelease` drops `prerelease: true`).
  The tag is not `v<semver>`, so the 5.0 readers (`parseGitHubNewestRelease`, `parseGitHubNewestTag`) skip it through `VersionSchema`.
- **Which build you hold** is the commit the installer printed; `preview.txt` on the release page names the current one.

## The real 5.0 by Nix

`nix profile install github:kirinnee/ferretry/rebuild/preview#v5` is the real 5.0 for use: the preview's hosted app, passkey on,
`~/.ferretry` as usual ([INSTALLATION.md](../INSTALLATION.md#the-real-50-by-nix-linux-and-apple-silicon)). It is the `-preview` build
without the test switch. Plain `github:kirinnee/ferretry` is the production build and still links to the version 4 app.
The branch is `rebuild/preview` because the live app is built from that branch, and the app refuses a daemon whose plugin contracts differ.
It is built and run on Intel Linux; `aarch64-linux` and `aarch64-darwin` are defined, not tried.
Nix needs its `nix-command` and `flakes` features switched on for the install line to work.
The test build turns the passkey off, keeps pairing codes for two hours and starts only with `FY_PREVIEW_INSTANCE=1`; this one does none of that.

**fy daemon update cannot update an install that follows a branch: it compares release numbers and does not see new commits, and it refuses a branch as a source.**

- **Update to a newer commit of the branch:** _to be decided by the test run; no command is claimed here yet._
- **Move to the main branch once 5.0 is merged:** _to be decided by the test run; no command is claimed here yet._
- **Go back:** putting the old programs back is not enough, see [Going back to an older build](#going-back-to-an-older-build).
- **`#v5` never disappears:** with no preview workflow in the tree, `#v5`, `#fy-v5` and `#fyd-v5` are the production build.
- **Both builds say `5.0.0`.** A version compare cannot tell the test build from the real one, or one commit from the next.

### Going back to an older build

A newer build may change the shape of a database in your Ferretry folder, for example by adding a table. An older build then refuses that database and leaves it as it is, and the part of Ferretry that needs it does not work. Putting the old programs back is therefore not enough, and Ferretry makes the copy itself.

**The copy before an update.** A daemon whose build is not the one that had the folder last copies it, under the folder's lock and before it opens a single file, into `backups/<time>-<version it came from>-<commit stamp>/` inside the Ferretry folder. It is the same code however the daemon was started (`fy update`, a package manager, a service restart).

- **What it holds:** `state/`, `config/` and `home.json`, databases whole with their `-wal`. A `copy.json` inside lists every file with its size, the rules the copy followed and what they left out.
- **What it never holds:** whatever a plugin declares private (sign-ins, device keys, tokens, the vault, ledgers of money spent, the daemon's identity), because a copy would be a second place a credential lies and an old device list would let a revoked device in again; and whatever another program writes (a harness's own home, the shared chat history pool, the conversation leases `fy history claim` writes), because a copy of a file somebody keeps writing is stale the moment it is made. One list, `composeCopySkips`, built from the plugins' own declarations.
- **Who can read it:** it holds your chats and settings, so it is a second place they lie. Folders are `0700`, files `0600`: you alone. To remove a copy, delete its folder; `fy update` and the daemon's log say where it lies.
- **Whole before it has a name:** it is written under a temporary name; the file count and sizes must equal the list, and every database must open from the copy and pass `PRAGMA quick_check`. Otherwise it is removed and the start is refused with one sentence; nothing in the folder was changed. A database another program has open is waited for about ten seconds, then named with its process id (Linux; macOS has no way to ask).
- **Room is counted first:** copy + reserve (the biggest file plus 64 MB). Not enough and the stored forms differ from the last build's: the start is refused with the number to free. Not enough but the forms are the same: it starts without a copy and says so in the log. `fy update` counts this with the same function and sentence before it swaps anything, from the rules the running daemon last wrote (`state/kernel/copy-rules.json`); a daemon that never wrote them is not counted for, and the new daemon decides.
- **A refused start, or one that went on with no copy, says so where you look.** The sentence is on the error stream and in the log, and the daemon leaves it in `backups/last-start.json` (owner-only), so `fy daemon status` repeats it when no daemon answers ("the last start was refused: …") and while one does ("start    the last start went on without a copy of your data: …"). The next start that copied, or needed no copy, removes it. Under systemd a refused start is not restarted (the unit says `RestartPreventExitStatus=78`), so it is not a loop; under launchd the daemon waits idle instead of exiting.
- **Once per home as it lies:** a record of the build that opened the folder last (`state/kernel/last-build.json`: version, commit stamp, a digest of every stored form, whether it ever served) is written right after the copy is whole and before the folder opens. A start that dies after it copies nothing more; one that dies before it copies again (still one copy of that pair). A copy is never reused: it is only ever of the folder as it lies now.
- **Two copies are kept.** An older one goes only after the new build served, and the newest copy of a folder whose build had served is never removed by the program.

**The way back.** `fy update` calls the new build healthy when it reports the right version **and** refuses no more stores than the old one did (`/healthz` says `refusedStores`, a number). Otherwise it stops the new daemon, puts the old programs back, leaves **one request** (`backups/put-back-request.json`) naming the copy THIS update's new daemon made, and starts the old daemon, which at its start, under the lock, before it opens anything:

- looks first at every private file it can read and at every configuration file it declares: one the newer build wrote in a form this build cannot read (and, for configuration, that differs from the copy) stops the put-back **before anything moves**, with the names; the start is refused and the one thing to do is to start the newer build again. A stop **keeps the request**: its sentence tells you to do one thing and start again, and with the request gone the old build would serve on what the new one touched without a word. A request meant for another build is removed by the build that finds it, so starting the newer one ends it;
- counts the room it needs (the files it writes, counted like a copy of them: the set-asides are renames and free nothing) **before the first move**, and stops with the same kind of sentence as a copy when there is not enough; free the room and start again;
- waits about ten seconds for a program that has a database open and then names it and its process id; end it and start again: the request is still there, so the data is put back then;
- sets aside, never deletes: what the new build changed or added in `state/` goes whole into `backups/undone-<time>/`, and the copy's `state/` takes its place; a database goes back as one unit (main file, `-wal`, `-shm`; a `-wal` the copy lacks is set aside too);
- leaves exactly as they are: every private place, every place another program writes, and all of `config/` (a right narrowed a minute ago must not become wide again by itself);
- keeps a journal (`backups/put-back-journal.json`), so a start that dies halfway is finished by the next one and no start serves a half put-back folder. A rename is not durable until its folder is synced, and the journal says "done up to here", so every folder a rename changed is synced **before** each journal write and before the end, and `backups/` after the journal is removed: a power loss never leaves a journal ahead of its renames. A newer build that finds a journal under way says which version can finish it and moves nothing. A name in the request or the journal is input: one plain copy name inside `backups/`, never a link, made from this very build; a path outside `state/` is refused.

It says "rolled back to X, which is serving" only when the programs, the data and the serving all proved (the same `refusedStores` measure holds); otherwise one sentence with one way out. The health deadline of 30 seconds does not count a start that is copying or putting back while it keeps making progress (at most thirty minutes more; measured on a server, with 16 files written and synced side by side, the copy of 10 MB in 615 files took 0.9 s, 100 MB in 6 108 files 5.5 s and 1 GB in 61 040 small files 71 s; one file at a time it was 11 s, 40 s and 6 minutes. A start that is dead, hung, or not copying anything never gets the extra time: only a copy that is seen to grow, or a put-back that is seen to move, does). The way back is automatic only inside the update's own run, only when the new daemon was never healthy, and only for a copy that update's new daemon made.

**What this does not do.**

- **What you did after the copy is not in it.** It is set aside in `backups/undone-<time>/`, never deleted by Ferretry. It can hold whole chats, only you can read it (`0700`/`0600`), and you may delete that folder when you no longer need it: the sentence after a put-back says where it is and says this.
- **Going back by hand with an older `config/` can bring back a wider right** than you have now. The copy keeps the older files; put one back only after reading it.
- **Homebrew keeps no previous version**, so there are no old programs to put the data back for: the sentence says so and where the copy lies.
- **The first update onto a build that has this** cannot put data back: the old build has no put-back code. The sentence says so.
- **A build older than this piece writes no record**, so B → such a build → B makes no new copy.
- **An undeclared secret with an innocent name** in a file no plugin declares is in neither list ([Security](security/update-copy.md)).
- **macOS** has no `/proc`: nobody can prove no other program has a database open, so the copy does not try.

Without a copy there is no safe way back. Keep your folder as it is and install the build that wrote it, or a newer one: a database that was only refused is still whole.

<!-- going-back-lines: magaly -->

Tested commands for this do not stand here yet. Until they do, do not go back without a copy.

## Major versions

**A new major is held back from everybody until one line is changed.** `scripts/release/everyone-major` holds one number, the
major that everybody gets (today `4`), and `scripts/release/is-held.sh` is the only place that says what "held" means: a release
whose major is not that number (a 5.x now; a late 4.x repair once everybody has 5). A held release is published, but:

- it is not GitHub's "latest" (so `releases/latest`, the installer and every v4 updater still see the 4.x release),
- the plain Homebrew cask `ferretry` is not updated (it stays on 4.x),
- nothing is pushed to the apt/yum channel.

A person who wants a held major installs it by name: `brew install --cask kirinnee/ferretry/ferretry@5` (a stable 5.x release
updates that cask, held or not, unless a newer 5.x on main has overtaken it; until the first one has run, install by the exact tag). If the fact file or the tag cannot be read, the release stops and nothing is published as open.
To give everybody the next major, change the number in `scripts/release/everyone-major` (4 to 5) in a pull request titled
`feat(release): ...`; the release it makes goes everywhere. Until a 5.x release has run, `Casks/ferretry@5.rb` does not exist.

**The updater refuses a jump to a new major version.** From 5.x that means 6.0 and later. This
applies to the latest release and to an explicit `fy update --to 6.0.0`, including `--yes`:
`--yes` only answers the confirmation and never allows the jump. The refusal happens before a
package installation, binary swap or restart, and leaves the running daemon on its current
version. Package metadata may be refreshed to make that decision. Patch and minor updates continue
as before. Homebrew and Nix also judge the exact artifact they will install, even with `--to`
naming the current major. Unreadable or unparseable manager metadata refuses the update. A failed
latest-release check also refuses an update without an explicit target; GitHub tags are never a
substitute for a Nix revision check. The daemon's own check, the app and automatic installation
never offer a new major as an update: it has no badge, no button and no automatic installation.

The refusal says that the next major is not a plain update (it comes with its own steps), to read that release's notes, that the
daemon stays on the current version, and that `--major` allows the move. No migration document
exists yet for a 5-to-6 move, so nothing here links one; the release notes of that release are the
place it will be described.

`--major` is a plain flag and combines with `--to`: `fy update --major --yes --to 6.0.0`.
It only removes this version guard; consent, install-method checks and health checks still apply.
Use it as part of that release's migration instructions, after preparing the home. The app never
passes it.

**Package managers bypass this guard.** Plain `brew upgrade`, `brew upgrade --cask ferretry` and
tools such as topgrade move the unversioned cask to the major that everybody gets (while a new major is held, see above,
that is still the old one; then the way to the new major is `ferretry@5`). The same holds for the others, once a major is for
everybody. So do `nix profile upgrade`
(including `--all`), a home-manager/nix-darwin/NixOS flake-input update followed by a switch,
`apt upgrade`, `dnf upgrade`, and re-running `install.sh`. None calls the guarded updater. Keep
those sources pinned until a migration is intended. While a major is held, the apt/yum repositories and the plain cask stay on
the old major, and `install.sh` without a version takes GitHub's latest, which is the old major too; only a named version
(`VERSION=v5.0.0`), `ferretry@5`, or Nix (which follows the main branch) reach the held one.

### The version judged is the version installed

Homebrew first ensures the tap exists, then runs `brew update`. It reads the refreshed local cask
with `HOMEBREW_NO_AUTO_UPDATE=1 brew info --cask --json=v2 <full-cask-name>`, validates its version
and guards its major. After confirmation or `--when-idle`, it reads the local cask again and refuses
if the version changed. It then runs `HOMEBREW_NO_AUTO_UPDATE=1 brew upgrade --cask <full-cask-name>`.
There is no later tap refresh. The plain cask, `kirinnee/ferretry/ferretry@4` and `kirinnee/ferretry/ferretry@5` keep their full
names in every cask command; `@4` can still update within v4 when the global latest release is v5. While 5.x is held, 5.x is
installed from `ferretry@5` (the plain cask and `@4` give version 4), and a machine on it updates with
`brew upgrade --cask kirinnee/ferretry/ferretry@5`.

Nix reads the existing profile element's source, attribute and priority (or uses the product flake
for a shell switch), then runs `nix flake metadata --refresh --json <source>`. It requires an immutable
`locked.rev` for this repository and reads `VERSION` from that exact revision with `nix eval --raw`.
A failed source, revision or version read refuses before prompts or profile changes. The newest tag
is never treated as proof of what an unlocked branch contains.

After judging that version, Nix installs only `github:kirinnee/ferretry/<locked-revision>`, with
`--no-update-lock-file` and no later `--refresh`. For an existing profile it first runs
`nix profile install --no-update-lock-file --priority <old-priority+1> <locked-reference>#<attribute>`.
The higher numeric priority gives the new element lower precedence, so the old binaries remain active.
Then `nix profile remove <old-element>` switches to the new artifact. If removal fails, staging is
rolled back. After a successful switch, one `nix profile rollback` restores the old element's precedence
from the intermediate generation (the programs only). A shell switch installs the locked reference directly.

**Nix updates leave a revision-pinned profile element, and guarded updates remain repeatable.**
Plain `nix profile upgrade` cannot advance that immutable reference. `fy daemon update` and app updates
recognise `github:kirinnee/ferretry/<40-hex-revision>` as the updater's own pin: they resolve the product
flake again, read and guard the next revision's version, then replace the element by the same safe
sequence. A second patch update works just like the first; a next-major candidate still requires its migration.
Tags, other repositories and unsupported sources remain explicit user pins and refuse an automatic
source change.

Immediately before every restart, including service-definition repair and rollback, the updater reads
the installed executable's version again. Without `--major`, an unexpectedly installed newer major is
refused without restarting: the running daemon stays up, and the message names the way back —
`nix profile rollback`, putting the previous binaries back, or for Homebrew reinstalling the previous release (these put back the programs only: see
[Going back to an older build](#going-back-to-an-older-build))
(a v4 install has the `ferretry@4` cask for it: `brew uninstall --cask ferretry && brew install --cask kirinnee/ferretry/ferretry@4 && fy daemon restart`). An unreadable
version also refuses a restart. Manager installs must report exactly the judged version in the final
health check; a newer major can never pass merely by being greater than the requested version.

Another process can refresh the Homebrew tap in the instant between the final local version check
and `brew upgrade`. In that remaining race, brew can still install the next major, just as a manual
`brew upgrade` can. The updater does not restart it: it leaves the running daemon up and prints the way back
(for a v4 install `brew uninstall --cask ferretry && brew install --cask kirinnee/ferretry/ferretry@4 && fy daemon restart`).

### Homebrew: the way back to v4

There are three casks, and they conflict with each other (each links the same four programs): `ferretry` (what everybody gets),
`ferretry@4` and `ferretry@5` (stable 5.x releases only, never a pre-release). The text below is about `ferretry@4`.

Starting with the guarded v4 release, every **4.x release** generates and commits
`Casks/ferretry@4.rb`, with that release's archive URLs and SHA-256 checksums. GoReleaser publishes
this second cask only for major version 4; all v5 releases leave it untouched. Both casks declare
mutual conflicts because each links `fy`, `fyd`, `fyd-browser-worker` and `fyw`; they cannot be installed together. The `homebrew-cask`
validation contract checks the major gate and, once the generated file exists, that its version is 4.x.

To replace an accidentally installed unversioned v5 cask with v4:

```bash
brew tap kirinnee/ferretry https://github.com/kirinnee/ferretry
brew uninstall --cask ferretry && brew install --cask kirinnee/ferretry/ferretry@4
fy daemon restart
```

The two casks install the same executable names, so remove the unversioned cask first. If migration
already happened, restore the v4 home backup as the migration prompt explains before restarting v4.
An unmigrated v4 home needs no conversion to run v4 again. The `@4` cask follows v4 patch and minor releases;
`brew upgrade` of the plain `ferretry` cask follows the major that everybody gets (`scripts/release/everyone-major`), not a held one.
The committed plain cask has no `ferretry@5` line in its conflicts: a person who installs `ferretry@5` is checked by that cask's own list.

A `ferretry@4` package cannot deliver v5. Both `fy daemon update --major --to 5.0.0` and a latest-v5
update with `--major` refuse before refreshing or changing anything. After preparing the home as
the migration explains, switch the cask explicitly:

```bash
brew uninstall --cask ferretry@4 && brew install --cask kirinnee/ferretry/ferretry@5
fy daemon restart
```

`ferretry@5` is the way while 5.x is held (the plain cask is still 4.x then). Once 5 is for everybody the plain `ferretry` cask is 5.x too, and either works.

On a normal Homebrew install, the v4 launchd plist records the selected PATH link, usually
`/opt/homebrew/bin/fyd`, without resolving it into a versioned Caskroom path. The cask swap relinks
that stable path. `fy daemon restart` resolves the installed daemon again, rewrites the plist and
runs `launchctl bootout` then `bootstrap`, so launchd reloads the new executable. A legacy plist
that names a versioned Caskroom path is rewritten by the same restart. If `FY_DAEMON_BIN` was also
manually pinned to that removed Caskroom version, override it with the stable link while repairing:

```bash
FY_DAEMON_BIN="$(brew --prefix)/bin/fyd" fy daemon restart
```

This path/reload behavior is covered by binary-resolution and launchd-supervisor tests with fakes;
it does not require a still-existing old Caskroom executable.

## Applying an update

`fy update` is the one implementation. The app's **Update** button asks the daemon, which
starts `fy update --run --to <version> --report <file>` (the `fy` beside the daemon
executable; `<file>` is the path Updates declares for its `report` state file) as a detached process and answers at once. Both service managers let that process
survive the daemon's own restart: the systemd unit uses `KillMode=process` and the launchd agent
`AbandonProcessGroup`, for the same reason the session panes do.

Every self-update is the same transaction:

1. **Check** the target is newer than what runs, and the method can self-update. Refresh and judge
   the package manager's exact artifact before asking for confirmation or installing anything.
2. **Say what happens to ferrets mid-turn** — they keep running (see
   [Ferrets keep running](#ferrets-keep-running)) — or, with `--when-idle`, wait until none is.
3. **Upgrade** with the method's own tool (`brew`, `nix profile`) or, for a standalone binary, by
   downloading and verifying the release archive.
4. **Restart** through the service manager, exactly as `fy daemon restart` does.
5. **Health check**: a package manager must install exactly the artifact version judged above; a standalone
   install may report the target or a newer version within the running major. A newer major always requires
   `--major`. Before any restart the installed version is read again. After restarting, `/healthz` must
   report that installed version within 30 seconds. Wrong, unreadable or older versions fail validation.
   A newly discovered newer major leaves the running daemon up and prints recovery instructions.
6. **Roll back** when it does not: `nix profile rollback`, or putting the previous standalone binary
   back, then restart the old daemon, which puts the copy of your data back (the new daemon made it before it opened the folder) and is judged by the same measure as the new one: right version, no more refused stores than before. Homebrew has no old programs: see [Going back to an older build](#going-back-to-an-older-build).
7. **Report** the outcome. The new daemon reads the report file and shows it in the app.

The restart in step 4 is made by the `fy` that is running the update — the **previous** release — so
it writes the service definition with that release's engine options (the `BUN_JSC_*` variables in
`DAEMON_RUNTIME_TUNING`, which a daemon reads only as it starts). The new release's engine options
therefore apply from the next restart made by the new `fy`: `fy daemon restart`, `start` or `install`
once the update has finished.

### A restart keeps the port the daemon had

A daemon that no service manager owns (started by hand, or by `fy daemon start`) is restarted — by `fy daemon restart`, an
update or its rollback, which all take the one restart — on the address the OLD daemon really had, read from its run
record before it is stopped. Without this the new daemon fell back to 7457: a daemon started with `FY_PORT=7873` came
back on 7457 and, when another daemon held it, died with the home left empty.

**The port**, in this order: `FY_PORT` in the shell that runs the restart (blank counts as not set), the port
`config/connections.yaml` `direct.port` has in effect (only when that file exists), the old daemon's port. With no daemon
running there is no port to keep: only the shell's `FY_PORT` is handed on, and `fyd` reads the file itself. An update that
finishes the recovery of ANOTHER home never gives that home this shell's `FY_PORT`. When one of
them is known it is ALWAYS handed on as `--port`, the default 7457 included: the CLI does not guess what `fyd` would have
chosen alone, because `fyd` judges that from the file on disk first. It is never put in the new daemon's environment, so
nothing the daemon starts can inherit it, and every `fyd` a rollback can reach (v4.99 on) knows the flag. The one
exception is a shell `FY_PORT=0` (any free port): no `--port` parser accepts 0, so it goes on as the variable the shell
had, and the real port is said once the daemon runs. The old daemon's host follows the same rule (`--host`, when it is not
127.0.0.1); `direct.host` is advertised, never bound, so it has no say.

**Before anything is stopped** the restart looks at what it can: a shell `FY_PORT` that is no port is refused, and when the
port MOVES (to another than the old daemon's) the new bind is tried — a taken port, a port this user may not bind, a host
that is no address of this computer are each refused in one sentence naming the port, what named it and the reason, and
the old daemon keeps running, the same process. A restart that moves the port says so in one line (old port, new port,
what named it) only AFTER the new daemon runs there.

**The restart follows the PROCESS, never an address.** The old daemon is read once, inside the claim that stops it: its pid,
its start identity and the address it has. The stop is over when THAT process (pid and start identity) has ended — not
when nothing answers at some address: with `FY_HOME` unset and the old record gone the address falls back to 7457, where
another home's daemon may answer, and the wait does not mistake that answer for the old daemon. The time limit and the
harder second stop stay. A daemon under a service manager keeps the old rule (the manager owns its process).

**An update that fails restarts a second time** (its way back). By then nothing answers, so the address read inside the
first claim is carried back — handed out even when the start after it fails: the old build returns on ITS port and host,
whatever the shell and the configuration say now. The way back looks at what is live first: when the replacement serves
on another port B and the old address A cannot be bound (taken or denied), A is tried BEFORE B is stopped and B keeps
running, said in one sentence. If the old build still serves (the first restart was refused before it stopped anything),
it is not restarted again — judged at the SAVED address and by the very pid that was serving, so another daemon of the
same version answering at the fallback address never makes a daemon that is down look "still serving". The old build is asked at the SAVED host and port (never through the general lookup, which
falls back to 7457), so an old build that writes no run record (v4) still counts.

**Success counts only for the process this start launched.** The new daemon counts as serving when the answer comes from
the process the start launched: the same pid and, where the handle has one, the same start identity (a pid used again
is not it). Where the launched process is a launcher that started `fyd` as a child, the answer counts when this home's run
record names the answering pid, it is not the daemon replaced, and the launcher still lives — also when the way back
asks at the saved address. **Changed rule: with a
start awaited, "no run record" is no longer a pass** — an answer from a process this start did not launch (another child
of the same home, another home's daemon) is never ours. A new daemon that does not come up is said plainly: its port, the reason when its log names one,
what is true now (looked at, not assumed: no daemon, or which pid answers) and the next step; the command exits non-zero
and never says "restarted". A daemon under systemd or launchd is restarted by the manager, as before, and none of this
applies to it.

**What this cannot close.** The look, the stop and the start are three steps: a port that was free when looked at can be
taken before the new daemon binds it. The restart then fails with the words above, and an update's way back returns to
the old address if that is free. Declared GAP: `fy daemon start` after a crash, and the daemon a first command starts on
its own, do not read the old record: they still choose the port by the daemon's own rule.

Homebrew keeps no previous cask version, so a failed Homebrew update cannot be rolled back
automatically. That is a declared GAP: the outcome says so and names `fy daemon logs`.

### An up-to-date daemon on a stale service definition

`install`, `start` and `restart` rewrite the service definition every time, but a daemon its service
manager respawned onto a newer executable never passed through any of them. The one such definition
that matters is a launchd plist with no `ProcessType`, which macOS answers by throttling the daemon's
CPU and I/O — and every agent's, because children inherit it. The plist now declares `Interactive`,
`fy daemon status` names the job's `ProcessType` and warns "macOS is throttling the daemon — run
`fy update`" when it is anything else, and `fy update` on an up-to-date daemon with
such a plist restarts it (behind the same `--yes` or prompt an update asks for) so the plist is
rewritten. A stopped daemon is left alone: its next start rewrites the plist.

### Homebrew refreshes its tap first

Homebrew only auto-updates its taps about once a day (and never with `HOMEBREW_NO_AUTO_UPDATE`), so a
bare `brew upgrade --cask` can answer "already up to date" or install an old cask. The update therefore
prints a progress line and runs `brew update` first (tapping `kirinnee/ferretry` again if the tap has
gone missing), then `brew upgrade --cask`, then proves the installed version is the target. A failure
at any step names the manual recovery. The cask clears macOS quarantine in its own `postflight`.

By hand:

```bash
brew update && brew upgrade --cask ferretry@5 && fy daemon restart   # use the cask you installed from
# if the tap is wedged:
brew untap kirinnee/ferretry && brew tap kirinnee/ferretry https://github.com/kirinnee/ferretry && brew reinstall --cask ferretry@5
```

### The standalone binary

The release carries `checksums.txt` (GoReleaser) and `checksums.txt.sig`, an Ed25519 signature over
`ferretry-daemon-release-v1\n` followed by the exact bytes of `checksums.txt`. The prefix is what
keeps a signature made for this file from meaning anything anywhere else. The update:

1. downloads `fy_<os>_<arch>.tar.gz`, `checksums.txt` and `checksums.txt.sig`;
2. verifies the signature against a key compiled into `fy` (`packages/plugins/updates/contract/keys.ts`);
3. verifies the archive's SHA-256 against its line in `checksums.txt`;
4. unpacks `fy` and `fyd` next to the current ones as `*.new`, and `fyw` and `fyd-browser-worker` too **when they are already installed beside `fy`**
   (a worker machine; an update never puts a worker where there was none), each verified by the same signature and checksum.
   Every extracted executable's contents are fsynced, then its executable mode is set and fsynced, before any live replacement.
   A sync failure is a staging failure: the installed set stays unchanged;
5. hard-links each current binary as `*.previous`, then atomically renames each `*.new` over its live name on the same
   filesystem; every executable, including `fy` itself, remains callable throughout activation;
6. restarts and health-checks; on failure renames `*.previous` back; only after the new daemon serves does it mark the update **committed**.

**A stopped daemon stays stopped.** To prove its new executable serves, the updater launches it directly once in its own empty temporary
`FY_HOME`, with a temporary user home and an OS-assigned loopback port (`FY_PORT=0`; the daemon rejects `--port 0`). It installs no service, disables discovery and update checks,
and waits for the same `/healthz` answer as the normal restart path. It stops that probe and removes its home before committing.
The owner's home, configuration, listener and stopped state are untouched. A failed probe restores the previous binaries and says why.
The probe is the updater's own child. The updater closes its private stdin pipe to ask it to stop, then waits for its exit before committing or restarting
anything. The probe sends SIGTERM only to itself, with the kernel's bounded stop. The updater never sends TERM or KILL by PID (Bun's waiter can reap a child
before JavaScript observes its exit). Cleanup waits for the child's exit promise: a signal exit can leave Bun's `exitCode` null even after the process ended.
If the probe has not stopped after five seconds, the update fails, keeps its home and says to let it exit before retrying.
An updater killed during the probe cannot clean up after itself, so the probe daemon
is started with `FY_EXIT_WITH_PARENT=<updater pid>` and ends itself (the same SIGTERM a stop uses) once its parent is no longer that process: the OS reparents a child whose
parent died, so there is no pid lookup to go wrong. Probe homes live in a private `fy-p-<uid>` folder the updater makes and checks without following links
(its own, a real folder, closed to others). The probe and state folder names are short so a normal macOS temporary path fits the local socket's path limit.
A file, a link, an unwritable private folder (including mode `0500`) or any other unusable entry on that name is left alone
and the probe uses a fresh private folder instead. Each home holds a
`probe.json` marker (the updater's pid and, once started, the probe's). The next update sweeps only that folder, and removes a home only when the marker proves BOTH the updater and
the probe gone: a live pid, a marker that cannot be read or understood, a marker with an unknown probe PID (`probe: null`), or a pid it may not judge keeps the home.
Only an absent marker ages out after ten minutes: spawning happens only after the initial marker is published. An unknown-PID marker can therefore leave a small
folder indefinitely. A probe whose event loop is paused or hung cannot read EOF or run its parent watch; its home stays until its recorded PID is proved gone.

Every required binary, including each installed worker component, must be present in the archive before staging begins. Activation records a
durable `.update-transaction.json` undo journal before touching live paths. A rename failure restores the complete old set within that attempt. Rollback itself records its intent before restoring anything. A prior committed generation's journal is removed before its backups
are cleaned, so a failed second update cannot undo only part of an earlier generation. One stable-inode OS lock per installation is held from preflight and recovery through health verification. A refused preflight owns no undo, and only the attempt that changed the installation can roll it back. Recovery runs only while holding that lock.

**Committed means verified.** The journal reads `swapping` while live names are replaced, `activated` once all are, and `committed` only after the
health check passed. Anything short of `committed` — a crash during activation, after it, during the restart or before the verdict — is an update nobody
verified: the next updater invocation, under the lock and before version planning, puts the whole old set back (even if the next build cannot verify a
new download), and the backups of an uncommitted activation are never discarded. When that restores files while the unverified build still runs,
the journal becomes **restored**: the old files are back, but the running daemon may still be the new one. Under the same lock, recovery
uses the original daemon's running state and state-home path, durably recorded before activation can stop anything. If it was running,
recovery starts or restarts that home's daemon through the normal lifecycle and checks it reports the restored version before clearing
the journal or looking up a release. If it was stopped, recovery leaves it stopped, **unless** a daemon is running that reports another version than the restored one: the owner started it
from the build that never proved itself, so recovery restarts it on the restored set and says so. A failure leaves `restored` for the next invocation and
says how to get out for the journal's recorded home (`FY_HOME=<that home> fy daemon logs`, then `FY_HOME=<that home> fy daemon restart` until it reports the restored version), then run `fy update` again; that retry finishes once the recorded home already reports the restored version and restarts nothing. If the restored version refuses a database, more restarts do not help: see [Going back to an older build](#going-back-to-an-older-build).
Recovery restores a previously running daemon even if the owner deliberately stopped it after the crash: the journal preserves the
state before the interrupted update, and cannot distinguish a later owner stop from that interruption; the command says so before starting it.
Journals from earlier builds of this change without that field retain the health-probe behavior: restart only if a daemon answers now.
Standalone version planning always
uses the version installed on disk, including later invocations after a failed lookup.

**A healthy set is never undone because recording failed.** The final commit write or sync is retried once. If it still fails, the new
set and its backups remain, with the sentence: installed and healthy, but not recorded; the next update may first put the old version back.
Every undo first records `swapping` durably, regardless of the journal phase it finds; if that transition fails, no executable or backup is touched.

`fy update --check` is read-only: it takes no lock, creates no lock file, repairs nothing and works on a read-only install. It names the
waiting state: `swapping` or `activated` needs file restoration and daemon reconciliation; `restored` still needs daemon reconciliation;
an unreadable journal needs investigation. JSON keeps `unfinishedUpdate: true` and adds `unfinishedUpdateState` with that state.
The waiting state is still shown if the installed daemon cannot answer `--version` (JSON uses `current: null` and names that failure).

**First upgrade from a build without this journal:** that first update runs the older updater, so it has none of the transaction or recovery guarantees above. Stop the daemon and worker, install one complete matching release with the installer, then restart them. Later updates run this journal-aware updater and have the guarantee described here.

**No key, no self-update.** A build that carries no release key refuses the standalone update and
prints the `install.sh` command, which verifies checksums only. Signing is set up once by the owner:

```bash
openssl genpkey -algorithm ed25519 -out daemon-release-key.pem
openssl pkey -in daemon-release-key.pem -pubout -outform DER | openssl base64 -A | tr '+/' '-_' | tr -d '='
```

Put the private PEM in the `DAEMON_RELEASE_SIGNING_KEY` secret of the `daemon-release` environment,
add the printed public key to `DAEMON_RELEASE_KEYS` in `packages/plugins/updates/contract/keys.ts`, and delete the local PEM. `cd.yaml` signs when the
secret is present; `scripts/ci/sign-daemon-release.sh` refuses a key whose public half is not listed.

## Safety

- **Mid-turn is not a reason to refuse.** The daemon knows which ferrets are mid-turn
  (`turnState: working`) and the app and `fy` say so in one line, but an update asked for `now` goes
  ahead: ferrets keep running through the restart (below). **Update when idle** (`when: 'when-idle'`,
  `--when-idle`) is still there for whoever would rather wait for every turn to end.
  `--when-idle` fails closed: if the daemon is up but how many ferrets are mid-turn cannot be read, `fy daemon
restart` and `fy update` refuse with one sentence and change nothing (run again, or leave the flag out); a
  daemon that is down has nothing to wait for. When none is mid-turn, `--when-idle` says so.
- **Remote devices** may start an update or change the update setting only with the `fleet`
  capability's `configure` axis **and** a passkey step-up, like loosening a configuration file. A
  remote update downloads and runs new code on the machine, which is at least as much as the acts that
  rule already covers. `fy` at the machine is ungoverned, as everywhere ([grants.md](grants.md)).
- **Automatic installs still wait for idle.** Nobody chose that moment, so an automatic update starts
  only when no ferret is mid-turn.
- **No auto-update by default.** _Install updates automatically when idle_ is off until somebody turns
  it on. When on, the daemon starts the update only when no ferret is mid-turn, and only for a method
  that can self-update.
- **One update at a time.** A second request while one is running answers `409 update_in_progress`.

## Ferrets keep running

**A daemon restart — an update, `fy daemon restart`, or the service manager bringing a crashed daemon
back — no longer interrupts a ferret mid-turn.** "Update now" goes ahead with one line saying so.

What survives the restart, and why:

| piece                | where it lives                                | after the restart                                                                                                                |
| -------------------- | --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| the ferret itself    | the daemon's tmux server                      | still running; the service managers keep it (`KillMode=process`, `AbandonProcessGroup`) and the new daemon adopts its pane again |
| its turn state       | the session's state document, on disk         | unchanged; the turn watcher's next look confirms it (`lib/session/turn/service.ts`)                                              |
| a message sent to it | the send ledger, one file per send            | the tracker re-derives every open send from the transcript at boot and re-types nothing (`lib/session/send/tracker.ts`)          |
| its Ferretry calls   | `fy` and `fy mcp serve`, in the ferret's pane | **wait for the daemon to come back**, below                                                                                      |

### Calls made while the daemon is down

`fy` (every command group but `fy daemon …`) and the MCP tools server wait out a restart instead of
failing (`packages/protocol/src/lib/daemon-restart.ts`):

- **Who waits.** A ferret always does (`FY_SESSION_ID` is set): it only exists because a daemon ran
  it, so a daemon that refuses it is restarting. A person waits only while a restart is known to be
  underway — `fy daemon restart` (and so every update) leaves `<state home>/restarting.json`, which
  expires on its own after two minutes — so `fy list` against a daemon somebody _stopped_ still fails at
  once. `fy daemon …` itself never waits: those verbs are the restart.
- **How long.** Up to 60 seconds from the first failure, looking again after 250 ms, 500 ms, 1 s, then
  every 2 s. It says `fy: daemon restarting, retrying for up to 60s…` once, on stderr (never on the MCP
  server's stdout).
- **What is sent again.** A request the daemon **refused** never reached it, so it is always sent again.
  One it **dropped** mid-request may already have been applied: `fy`'s client sends it again under the
  same `x-fy-request-id`, the logical id the daemon applies a send or a start once by; the MCP
  tools, which carry no such id, repeat only the tools that change nothing (`terminal.list|read|wait`,
  `browser.list|read|screenshot`, `config.read|validate`). A dropped `terminal.send` is never typed
  twice; it fails with the original error.
- **The daemon comes back on another build.** Before a request is sent again after the daemon was away, `fy`
  checks the daemon's plugin list afresh, and a later request of the same command checks it again when the daemon's
  run record names another process. When that check finds another build (a contract that differs, a missing or newer
  core piece, a newer protocol, or a plugin list this `fy` can no longer read) in a process that had
  **already seen that package match** (the list: any package), the machine was updated
  while the command ran: `fy` sends nothing more and exits **69** with its own client-side code `machine_updated` —
  "The machine was updated while this fy command was running, so nothing more was sent: run the command again." It
  names no `fy daemon restart`: this process is the old build and a fresh `fy` is the remedy. The FIRST check of a
  command, and a plugin the owner turned off, keep the sentences they always had (`plugin_paused`). A ferret's own
  pane is never told to restart the owner's daemon or to turn a plugin on, not even on the first check: it is told what is
  wrong and to tell its lead or the owner. `fy mcp serve` words a `machine_updated` tool call, when it could hand its line to no fresh server, as
  "these tools are from before the machine was updated; nothing was sent; trying again right away will not help (it may in
  a minute, once the new fy is installed); the tools come back when this ferret is restarted".
- **`fy mcp serve` after an update.** A ferret keeps one tools server for its life, so after an update it is the old
  build and refuses every call. It does not stay refused: it passes the harness's line to a fresh `fy mcp serve` found
  on the pane's `PATH` and the same call is answered over the same line, also after a second update. Only when no fresh
  one can be started (the `fy` on the PATH is still old, or it dies) does the call get the plain "these tools are from
  before the machine was updated" answer, and the ferret must be restarted; a start is tried at most once in 30 s. The
  contract is [agent-tools.md](agent-tools.md#the-tools-server-in-every-agent-runtime).
- **`fy wait`** is a loop of short reads. The read that meets the restart waits like any call. If the daemon is
  still away after that, a wait that has read its ferret at least once goes on looking for up to **3 minutes** from
  the first look that failed (never past `--timeout`) and then continues as if nothing had happened; its journal
  cursor is kept, so a `fy signal help` raised around the restart is not lost. A look that ran out of time and any
  `503` count as the machine being away; 401, 403, 404 and 409 are answers and stay the caller's. A wait whose first read fails has
  nothing to wait for and ends as it always did. Away for longer, or back on another build (the `machine_updated`
  above), it exits **69** with the last state line on stdout and one sentence on stderr: "the machine was restarted;
  this wait does not know `<id>` to be finished; wait again: `fy wait <id>`" (with `--until-marker`, `--json` and
  `--timeout` as they were given, and the file named instead of "finished"). The result is read once, at the end:
  if that read meets the restart, the state and the exit code stay as they were and stderr says that
  `fy wait <id>` prints the result once the machine is back. `--json` keeps its shape.
- **A daemon that is still starting has not come back yet.** A new daemon binds its address before it
  mounts its routes, and until then answers every route `503` with code `daemon_starting` ("the daemon
  is starting (<boot step>); ask again shortly"). It ran nothing, so `fy` and the MCP tools alike read
  that answer as a refusal and keep waiting (`daemonStartingOf`); only a caller that does not wait sees
  the sentence.
- **A timeout, a cancellation and any other HTTP answer are never waited on.** The daemon answered, or
  the caller left.

### Declared GAPs

- **Event streams are not resumed.** `fy stream` ends with an error when the
  daemon goes down; run them again (`fy stream <id> --after <n>` resumes a session from its cursor).
  The app reconnects its own streams.
- A daemon that comes back on a **different port** (its preferred one was taken) is not followed by a
  call already waiting; the next `fy` invocation finds it.
- A browser waits through a restart with its own "restarting" state; it does not use this client policy.

## After the host restarts: auto-resume

A daemon restart leaves the ferrets running (above). A **host** restart — a reboot, a crash, a logout
that tears down the user's processes — does not: the daemon's tmux server goes with it, and every pane
is gone while the session records still say they were running. **Auto-resume brings those ferrets back
with their conversation intact.** It is a per-machine setting, **on by default**: Settings › Agents ›
_Auto-resume after restart_, or `fy machine set auto-resume on|off` (`fy machine` shows it, and the last
pass).

- **What counts as "was running".** The daemon's FIRST self-check after boot settles every session whose
  terminal is gone. Those it settles because the pane vanished — not a pane that exited with a status, not a
  session a person stopped or that finished — are written to `<state home>/auto-resume.json` _before_
  anything is attempted, so a second power cut mid-pass loses nothing. A pane that dies on a daemon that
  stayed up is an ordinary crash and is not auto-resumed.
- **How.** After the daemon is serving, never before. It uses the revive a send uses
  (`--resume <id>` / Codex resume; the bound conversation travels with it), two at a time, four
  seconds apart. Each entry is removed from the ledger when it has been dealt with, and an entry older than
  24 hours is dropped rather than revived.
- **What the ferret is told.** Nothing, unless it was mid-turn: then one short Ferretry notice that the
  machine restarted and the turn could not be checked (the same rule as a daemon restart). An idle
  interactive ferret is relaunched without a first message.
- **What is left alone.** A session someone stopped, one that finished, or one already revived by hand
  stays as it is: only a session still `failed` is resumed.
- **What is skipped, and said.** A session whose runtime or login is unavailable is not resumed; its
  journal gets `couldn't auto-resume: <reason>` (a `session.auto_resume_skipped` event), and so does a
  revive that failed. A resumed one gets `session.auto_resumed`.
- **Where it shows.** The Agents tab shows "Resumed 5 ferrets after restart" with the skipped ones and
  their reasons, from `lastAutoResume` on the machine view (`<state home>/auto-resume-summary.json`).
- **Turned off** it resumes nothing and clears the ledger, so turning it on later does not revive a
  reboot from days ago.

## Updating from an agent

An agent (Claude Code, Codex) never runs the update itself. Claude Code's auto-mode safety checks
block `brew update`, `brew upgrade`, package installs and service changes, and Codex's sandbox has
no network and no write access outside the project — both on purpose, and Ferretry does not try to get
around either. The agent hands the person the command instead:

- **Claude Code**: type `! fy update` in the chat. A `!` command runs as you, not as the
  agent, so nothing blocks it, and its output lands in the conversation for the agent to read.
- **Codex**: run `fy update` in your own terminal.
- **Either**: press **Update** in the app.

`fy setup` and `fy setup --check --json` report an available update (`update.available`,
`update.command`) but never apply one: an update restarts the daemon, which is its own decision.

## The app

- Settings › Machines › _machine_ › Machine › **About**: this machine's version, how it was installed,
  the latest release and when it was checked, **Update available vX → vY** with the changelog, the
  Update button or the steps, the automatic-install setting, and the last update's outcome.
- A small dot on the machine menu when that machine has an update.
- The app's own version beside the machine's, with a warning when they differ (a different version
  is a different protocol, see `version-skew.ts`).
- **App updated**: after the signed service worker swaps to a new release, the next load says
  "Ferretry updated to vX" once ([pwa-release-signing.md](pwa-release-signing.md)).
- **What's new**: About opens an in-app list of the newest releases (version, date, and short grouped
  changes with the scope as a tag), also in the command palette. It is bundled at build time from
  `Changelog.md` ([semantic-release](standards/semantic-release/index.md#the-in-app-page)), so it needs
  no network. A **New** chip marks versions newer than the last one this device viewed; that record is
  per browser (`localStorage`, `fy-whats-new-viewed-v1`) and a device that has never opened the page
  starts caught up, so only the next release is new. **Full release on GitHub** stays as a secondary link.

## Surface

| surface                            | what                                                     |
| ---------------------------------- | -------------------------------------------------------- |
| `fy daemon status`                 | adds the install method and, when known, the update line |
| `fy update [--check] [--yes] …`    | check, or apply the update for this install method       |
| `fy daemon restart [--when-idle]`  | restart now (ferrets keep running), or once all are idle |
| `fy daemon install`                | on a `nix-shell` daemon, offers the nix profile install  |
| `fy setup [--check] [--json]`      | reports the update and its command; never applies it     |
| `GET /v1/daemon/update`            | the `DaemonUpdateView`                                   |
| `POST /v1/daemon/update`           | start an update (`now` / `when-idle`)                    |
| `PATCH /v1/daemon/update/settings` | turn automatic install on or off                         |

## Declared GAPs

- Homebrew updates cannot be rolled back automatically (Homebrew keeps no previous cask).
- The standalone path refuses until the owner sets up the release key above.
- `apt`/`dnf` and module installs show steps; they never self-update.

## Updating Claude Code and Codex

How a machine shows, and updates, the `claude` and `codex` its ferrets run. Read this before changing
`GET`/`POST /v1/harnesses/update`, `fy harness`, or Settings › Machines › _machine_ › Machine ›
**Agent CLIs**.

### The one-sentence version

**The daemon finds the exact file a runtime launches for each harness, works out how that file was
installed with the daemon's own rules, asks npm for the newest version only when somebody looks, and
updates it with that install method's own tool — never past the version Ferretry verified without an
explicit yes, and never on a timer.**

### Which file, and how it was installed

- **Which file** is the ONE harness resolution rule ([harness-paths.md](harness-paths.md)):
  `FY_CLAUDE_BIN` / `FY_CODEX_BIN`, `harness.paths`, the declared search paths, then `PATH`. It is the
  file the wrapper `exec`s, so it is the one a new ferret runs; the panel names the rule that chose it.
- **How it was installed** reuses the daemon's own detection, not a copy of it: the same link-chain
  walk (`executableNixFacts` in `packages/plugins/updates/daemon/adapters/install-facts.ts`), the same
  `nix profile list --json` reading, the same store-path rule (`classifyNixStorePath`) and the same
  module steps (`nixModuleUpdate`) in `packages/plugins/updates/contract/install.ts`.
  `classifyHarnessInstall` (`packages/protocol/src/lib/harness-update.ts`) adds only what a harness has
  and the daemon does not.

| method             | recognised by (on the resolved path unless said)                                      | update                                                                               | rollback                         |
| ------------------ | ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ | -------------------------------- |
| Homebrew cask      | `…/Caskroom/<cask>/`                                                                  | **self**: `brew update`, `brew upgrade --cask <cask>`                                | none (declared GAP)              |
| nix profile        | a store path reached through the user's profile, held by a profile element            | **self**: resolve/guard the locked revision, install it, then remove the old element | `nix profile rollback`           |
| nix shell          | the launched path is itself a store path                                              | **manual**: `nix profile install nixpkgs#<attr>`                                     | —                                |
| Nix module         | home-manager / nix-darwin / NixOS, told apart exactly as for the daemon               | **manual**: `nix flake update nixpkgs`, then the ONE switch command                  | —                                |
| npm global         | `…/lib/node_modules/<package>/` — the prefix is reported, and nvm/fnm/asdf/mise named | **self**: `<prefix>/bin/npm install -g --prefix <prefix> <pkg>@<v>`                  | the same install of the previous |
| pnpm / Bun / Volta | `pnpm/global`, `.bun/install/global`, or a launched path under `.volta`               | **self**: `pnpm add -g`, `bun add -g`, `volta install` `<pkg>@<v>`                   | the same install of the previous |
| Homebrew formula   | `…/Cellar/<formula>/`                                                                 | **self**: `brew update`, `brew upgrade <formula>`                                    | none                             |
| Claude installer   | `~/.local/share/claude/…` (Claude Code only)                                          | **self**: `claude update`, or `claude install <v>` for a chosen one                  | `claude install <previous>`      |
| standalone         | anything else                                                                         | **manual**: Claude's `install.sh`, or Codex's release / npm                          | —                                |

**A store path is asked before the npm layout**, because nixpkgs' `claude-code` is itself a
`lib/node_modules/@anthropic-ai/claude-code` inside the store. A module install reports the flake
steps and never runs them: the pin is in somebody's own configuration. The package names are spelled
once, in `HARNESS_PACKAGES`, which the tool install (`fleet/tool-install.ts`) reads too.

### Verified versions

**Verified** means the harness contract guard (`packages/fleet/tests/contract`) measures that exact
version in every build — the `claude-code` and `codex` of the flake's locked nixpkgs.
`VERIFIED_HARNESS_VERSIONS` in `packages/protocol/src/lib/harness-update.ts` is the owner, and
`run.sh pinned` fails when what it measured is not that constant, so a `flake.lock` bump that moves the
pin moves the constant in the same change. Codex 0.163, for example, is newer than the 0.145.0 pin and
changed the trust screens (#621): it reads **Not yet verified by Ferretry**, with a link to the guard's
README. Codex **0.166** is likewise unverified, though its start-up screens are measured and handled
([message-delivery.md](message-delivery.md#codex-0166-a-submission-parked-until-startup-ends)): a
measurement on one machine is evidence for that behaviour, not the guard's claim about every mechanism,
so the constant moves only with the flake.

- An update **past** the verified version needs an explicit yes: a second question in the app
  ("Update anyway"), `--allow-unverified` for `fy harness update` (**`--yes` never implies it**), and
  `confirmUnverified: true` on the route, which otherwise answers `409 harness_update_unverified` with
  both versions.
- A method that installs a chosen version (npm, pnpm, Bun, Volta, Claude's installer) is offered the
  verified version as the primary button, beside the newest. Homebrew and nix install what they have,
  so they get one Update — and when Ferretry cannot know what that will be, it asks the same question.

### Knowing the newest version

- **Source**: npm's `latest` dist-tag for `@anthropic-ai/claude-code` / `@openai/codex`, where both
  publish first. Homebrew and nixpkgs follow it, sometimes days later, which a result says
  ("This install method does not have 0.163.0 yet").
- **When**: only when somebody looks — `GET /v1/harnesses/update` (the panel opening, the Machines
  list's update dot on a Settings visit, `fy harness status`). An answer is reused for five minutes.
  **There is no timer and no boot check**, and `FY_UPDATE_CHECK=off` switches the ask off.
- **The installed version** comes from running the located file's `--version` with a throwaway `HOME`
  and every proxy pointed at a port nothing listens on, so it can read no login and reach no network.
  This is the one place the daemon runs a harness outside a session, and only on a look.

### Applying an update

The daemon runs it **in-process**: replacing a harness restarts nothing, so there is no restart to
outlive. One update per harness at a time (`409 harness_update_in_progress`).

1. **Check** the method can update itself, the target is newer, and — past the verified version — the
   yes was given.
2. **Run** the method's commands with the package manager this daemon can find (an npm prefix's own
   `npm` first), no stdin and no `sudo`; a manager that needs admin rights is handed back with its
   command.
3. **Verify**: the located file's `--version` must read, and `--help` must exit 0 offline. A pinned
   method must have installed at least the version asked for; a newer one is accepted and said.
4. **Roll back** where the method allows: the previous version through the same tool, or
   `nix profile rollback`, then verify again.
5. **Report** honestly: `succeeded`, `unchanged` (the method had nothing newer), `rolled-back` or
   `failed`, in one sentence that always says **running ferrets keep the version they started with
   until they are restarted**.

### Surface

| surface                                                                               | what                                                           |
| ------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| `fy harness status [--json]`                                                          | each harness: path and rule, method, version, verified, newest |
| `fy harness update [claude\|codex] [--to <v>\|verified] [--yes] [--allow-unverified]` | update one or both, waiting for the outcome                    |
| `GET /v1/harnesses/update`                                                            | the `HarnessUpdateView`; asks npm when the last answer is old  |
| `POST /v1/harnesses/update`                                                           | start one harness's update                                     |
| Settings › Machine › **Agent CLIs**                                                   | the same, with the update dot on the machine list              |

Governance is the daemon update's own (`ownerOnly`): `fleet` `use` to read, `configure` plus a passkey
step-up from a remote device to start, and never a ferret. The start is audited as `security.changed`
(`harness-update`).

### Declared GAPs

- Homebrew keeps no previous version, so a broken Homebrew harness update cannot be rolled back.
- The last outcome lives in memory: a daemon restart forgets it (the update itself is unaffected).
- A Homebrew or nix update cannot be pinned to the verified version; it installs what that source has.
- Codex standalone binaries are shown steps, not updated: Ferretry does not download harness binaries.

## Where this lives in 5.0

The Updates plugin (`packages/plugins/updates`) owns `/v1/daemon/update` (view, start, settings), the six-hourly check
(a kernel job; the idle moment arrives as `ferret.changed`), `fy update`, and the Settings › Updates tab with the
`behind` notice. The harness CLIs' updates are the harness plugins' (`/v1/claude-code/update`, `/v1/codex/update`).

- **A new major is never a plain update.** `isNewerMajorVersion` and `isUpdateAvailable` live in the plugin's contract
  (`contract/version.ts`, `contract/release.ts`), so the daemon's check, the app and automatic installation never offer
  one; `fy update` (the shell's `DaemonUpdater`) refuses it unless given `--major` (see [Major versions](#major-versions)).
- **Automatic installs ship OFF.** `config/updates.yaml` has `autoInstall: false`; turning it on is a loosening, so the
  daemon holds the edit for the owner (`202` with the sentence) instead of applying it. Whether a remote device also
  confirms with a passkey is Gate's step-up decision for the act, not a handler's.
- **Two things the daemon half takes from the host, because the kernel ports do not carry them yet:** the running
  build's facts (release number, `argv0`, `execPath`, links, a detached launch of `fy update --run`) and the config
  write door. Without the first, the routes answer `503 update_host_unavailable` instead of guessing a version; without
  the second, changing the setting answers `503 update_config_unavailable`. `fy update --run` (the transaction that
  restarts the daemon) likewise needs the `fy` shell's machine ports and exits `69` without them.
- **Release signing.** `DAEMON_RELEASE_KEYS` (empty until the owner sets up signing) and
  `DAEMON_RELEASE_SIGNATURE_CONTEXT` are exported by the plugin's contract; `scripts/ci/sign-daemon-release.sh` finds
  each by name and refuses to sign with a key that is not listed.
