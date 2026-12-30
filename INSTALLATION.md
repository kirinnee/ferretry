# Installing the CLI

The product is **ferretry**; it ships the **`fy`** CLI, the **`fyd`** per-host daemon and the daemon's
**`fyd-browser-worker`** (and **`fyw`**, the worker program for a machine that dials a daemon: [remotes](docs/remotes.md)) as standalone binaries (no Bun/Node runtime required). Supported targets: linux amd64, linux arm64,
macOS arm64 (no Intel mac).

> **macOS caveat — unsigned binaries.** The binaries are not code-signed. On macOS, Gatekeeper
> quarantines them on first run. The Homebrew cask clears the quarantine attribute automatically;
> for manual installs run:
>
> ```bash
> xattr -d com.apple.quarantine "$(command -v fy)"
> ```

## Quick start

Install with the method you already use, then run `fy setup`. It installs the daemon as a user
service (launchd on macOS, systemd on Linux), waits for it to answer, offers the QR code for your
phone, then runs the first run (`fy onboard`).

Homebrew (macOS):

```bash
brew tap kirinnee/ferretry https://github.com/kirinnee/ferretry
brew install --cask kirinnee/ferretry/ferretry@5
fy setup
```

nix profile (macOS or Linux):

```bash
nix --extra-experimental-features "nix-command flakes" profile install github:kirinnee/ferretry
fy setup
```

These lines name the two features they need, so they also work on a Nix where they are switched off.

Home Manager or nix-darwin: add the flake input and the package to your configuration (pass `inputs`
to Home Manager through `extraSpecialArgs` if you have not already), then rebuild:

```nix
inputs.ferretry.url = "github:kirinnee/ferretry";
home.packages = [ inputs.ferretry.packages.${pkgs.stdenv.hostPlatform.system}.default ];
```

```bash
home-manager switch --flake .
fy setup
```

On nix-darwin, rebuild with this instead (it asks for your password):

```bash
darwin-rebuild switch --flake .
```

The one-line installer (any Mac or Linux) puts both programs in `~/.local/bin`:

```bash
curl -fsSL --connect-timeout 30 --max-time 600 https://github.com/kirinnee/ferretry/releases/download/v5.0.0/install.sh | VERSION=v5.0.0 bash
PATH="$HOME/.local/bin:$PATH" fy setup
```

An Ubuntu desktop has no `curl`: run `sudo apt install curl` first.

On a first install it asks one question, and only if `curl` is missing — `Install curl now? [Y/n]` — and installs it with
your package manager, showing the command first (`sudo` asks for your password itself; the installer never sees it). `tmux`,
`git` and Google Chrome are not asked for: the setup that opens next in the browser (Settings, Computer tools) brings them, and
the last lines of the install say what is missing and the one line to run if you never open it. An update asks as it always did
(a missing `curl` or `tmux`). If
`~/.local/bin` is not on your `PATH`, it asks `Add it to ~/.bashrc now? [Y/n]` the same way. On Linux it also asks
`Keep Ferretry running after you log out? [Y/n]` when that is off. Details under
[GitHub release](#github-release-one-line-installer).

Sharing one Linux machine between several people, each with their own daemon? Follow
[docs/multi-user-host.md](docs/multi-user-host.md) before the second person runs `fy setup`.

### What `fy setup` does

It runs four steps in order: install the daemon as a user service, wait for `/healthz`, show the pairing
QR (at a terminal, without `--yes` or `--json`), then run the first run (`fy onboard`).

| Flag      | Effect                                                                                                        |
| --------- | ------------------------------------------------------------------------------------------------------------- |
| (none)    | Needs a terminal. Installs the daemon, offers the pairing QR, then runs the first run.                        |
| `--yes`   | Goes ahead without asking. Required when there is no terminal. Shows no QR.                                   |
| `--check` | Changes nothing: says whether the daemon answers and, if it does, what `fy onboard --check` finds is present. |
| `--json`  | Prints what `fy onboard --json` prints (`complete`, `exitCode`, `steps`, `linkedSignIn`, `next`).             |

Exit status: `0` every step settled, `1` the daemon did not install or did not answer, `2` waiting for
you (no terminal and no `--yes`, or the first run still needs you). With `--json` the progress lines go
to stderr, so stdout is only the JSON. The JSON has no field for a pairing code or a token: pairing is
`fy pair`, run by a person in their own terminal.

```bash
fy setup --check
fy setup --yes
PATH="$HOME/.local/bin:$PATH" fy setup --yes
```

## Debian, Ubuntu, Fedora and RHEL (apt, dnf): later

Not offered yet. The apt and dnf packages give **version 4** while 5.x is held, so no 5.x install line points at them. They come later,
from the same Gemfury repositories: `deb [trusted=yes] https://apt.fury.io/kirinnee97/ /` with `sudo apt install fy`, and
`https://yum.fury.io/kirinnee97/` with `sudo dnf install fy`. Until then use the installer script above.

## Homebrew (macOS)

The cask lives in this repo (no separate tap repository) and installs `fy`, `fyd`, `fyd-browser-worker` and `fyw`:

```bash
brew tap kirinnee/ferretry https://github.com/kirinnee/ferretry
brew install --cask kirinnee/ferretry/ferretry@5
```

Use the full name, as above: Homebrew refuses the short name from a tap you have not trusted.

`ferretry@5` is the 5.x cask. The plain `ferretry` and `ferretry@4` casks give version 4 while 5.x is held.

## Nix

The default flake package installs both executables:

```bash
nix --extra-experimental-features "nix-command flakes" profile install github:kirinnee/ferretry
```

Running straight from an ephemeral shell is also supported:

```bash
nix --extra-experimental-features "nix-command flakes" shell github:kirinnee/ferretry
```

A `nix shell` leaves the executables in the Nix store with nothing holding them, and a user service
has to record an absolute path — so the path a unit file names is exactly the path a later
`nix-collect-garbage` can delete, after which the service stops launching at login with nobody there
to read the error. `fy daemon install`, `start`, and `restart` therefore resolve the installed `fyd`,
classify what it really points at, and pin the Nix output containing it. The indirect root lives at
`$XDG_STATE_HOME/ferretry/nix/fyd` (`~/.local/state/…` when that is unset). This is a per-user
operation and needs no `sudo`. If `nix-store` is unavailable, the daemon still starts and `fy` warns
that garbage collection may remove runtime dependencies; a Homebrew or release-archive install is
outside the store, is left alone, and releases any root an earlier Nix installation left behind.

`fy daemon uninstall` does NOT release the root. Removing supervision does not uninstall the daemon,
and `fy daemon start` still runs that same executable as a direct child; the message names the root
so you can remove it by hand if you are uninstalling Ferretry entirely.

## The browser worker and Chrome

The browser pane and the agents' browser tools run a real Chrome, driven by `fyd-browser-worker`.
Every channel above installs the worker **beside `fyd`** (the archive, the cask, the deb/rpm packages,
the installer and the Nix package all carry it), and the daemon looks for it there — next to the path
it was started from and next to that path with symlinks resolved. A daemon with no worker beside it
says so in one sentence and names the fix: reinstall or upgrade Ferretry.

Chrome itself is not bundled. The daemon finds Google Chrome or Chromium in the usual install
locations, `/snap/bin`, and on its own `PATH`; when there is none, the browser refuses with the one
install command for this machine, for example:

```text
Chrome is not installed on this machine: install it with `brew install --cask google-chrome`, or set FY_CHROME_BIN to the path of a Chrome or Chromium program named one of "chrome", "chromium", "chromium-browser", "google-chrome", "google-chrome-stable", "Google Chrome", "Chromium".
```

`FY_CHROME_BIN` in the daemon's environment points it at another Chrome or Chromium install; otherwise a
real Google Chrome is preferred over Chromium. The program it names must be called one of `chrome`,
`chromium`, `chromium-browser`, `google-chrome`, `google-chrome-stable`, `Google Chrome` or `Chromium`:
those are the only browser names the Browsers plugin may start, so any other name (`brave-browser`, a
wrapper script such as `chrome-wrapper`) is refused with a sentence that lists them. The agent browser runs headless by default, so no display server is
required. Browser mode "Real window" ([docs/browser-mode.md](docs/browser-mode.md)) runs it as a real
window instead — for an owner who browses and signs in through it — and on Linux that needs **Xvfb**
(`sudo apt-get install -y xvfb`), which the daemon starts privately on first use.

## cloudflared and the tunnel carrier

The daemon can also be reached through a Cloudflare Tunnel that Ferretry's hosted service provisions
for it ([docs/relay-protocol.md](docs/relay-protocol.md) §15). **The tunnel is opt-in, per machine:** a
daemon runs none until you turn it on, with `fy tunnel on` or in the app under Settings ›
Connection. It applies at once, without a restart; `fy tunnel off` turns it off and releases it,
and `fy tunnel status` (or `fy daemon status`) shows where it is. The daemon runs
**`cloudflared`** for that. Ferretry never fetches it by itself: it comes with some installs, and
otherwise a person presses for it.

**By a press:** Settings › Computer tools › Extras › Cloudflare tunnel, or the button in the Connection settings when the tunnel is on
and the program is missing. Ferretry then loads one release file from Cloudflare's GitHub releases, checks its size and SHA-256
against the numbers built into Ferretry, and puts it in its own folder. It needs no password and no package manager. On a Mac with
Homebrew the press uses Homebrew. Your own `cloudflared` is always used first and never changed.

| Install route      | How `cloudflared` arrives                                                                                                                                          |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Homebrew cask      | The cask depends on the `cloudflared` formula, so `brew install --cask kirinnee/ferretry/ferretry@5` installs it.                                                  |
| Nix                | The `fyd` package names the store's own `cloudflared` through `FY_CLOUDFLARED`; nothing to install.                                                                |
| deb / rpm          | Recommended, not required: neither distribution ships it by default. Add [Cloudflare's package repository](https://pkg.cloudflare.com/) and install `cloudflared`. |
| One-line installer | By the press above; or install it yourself so it is on the daemon's `PATH`, or point `FY_CLOUDFLARED` at it.                                                       |

The daemon looks at `FY_CLOUDFLARED` first (an absolute path to the binary, in the daemon's own
environment — for a service, the unit's or plist's environment), then searches its `PATH`, and last uses the copy Ferretry
installed by a press. A
`FY_CLOUDFLARED` that names nothing runnable is reported as such; the daemon does not fall back to
`PATH` behind your back. Without `cloudflared` the tunnel carrier is simply off — direct and relay
sessions are unaffected — and both the boot log and `fyd --check` say so in one line with the remedy:

```text
tunnel       off — cloudflared is not on this daemon’s PATH, so this daemon has no tunnel carrier — install it in the app (Settings › Connection, or Computer tools), …
```

`fy tunnel on|off` writes `{ "kind": "tunnel", "source": "discovery", "enabled": true|false }`
into the `carriers` list in `config/daemon.json` for you; it needs the daemon running, and adds nothing
else to the file. A daemon updated from a release where the tunnel came on by itself, and whose file
names no tunnel, releases the tunnel it held on its first boot and says how to turn it back on.

## Updating

```bash
fy update --check   # how this host installed Ferretry, the latest release, what updating takes
fy update           # update the way it was installed, restart, and roll the programs back if it does not come up
```

Homebrew and nix profile installs, and standalone binaries, update themselves: `fy update`
runs `brew update` then `brew upgrade --cask kirinnee/ferretry/ferretry@5` (the cask it was installed from), or `nix profile upgrade`, restarts the daemon, and checks that the
new version serves within 30 seconds — rolling back the nix profile or the previous binary when it does
not. A daemon running from a temporary `nix shell` is offered a switch to a nix profile install, which
fixes updates for good (`fy update --switch-to-profile`; `fy daemon install` offers the same).
home-manager, nix-darwin, NixOS and apt/dnf installs are shown the exact steps instead: their version
is pinned by your own configuration, or needs `sudo`.

A rollback puts back the programs only. Homebrew keeps no previous version, so nothing is put back there.
**Before an update, keep a copy:** stop the daemon (`fy daemon stop`), copy your Ferretry folder (run no other `fy` command while you copy: it starts the daemon again), then update. With the daemon stopped the update does not try the new version on your folder, so start it yourself afterwards with `fy daemon restart`: it starts a stopped daemon too, under its service. Why a copy: an older build can refuse a database that a newer one has changed, see [Going back to an older build](docs/updating.md#going-back-to-an-older-build).

If a Homebrew update does not land the latest version, refresh the tap and upgrade by hand:

```bash
brew update && brew upgrade --cask kirinnee/ferretry/ferretry@5 && fy daemon restart
```

If the tap is wedged, remove it and install again:

```bash
brew untap kirinnee/ferretry && brew tap kirinnee/ferretry https://github.com/kirinnee/ferretry && brew reinstall --cask kirinnee/ferretry/ferretry@5
```

`fy daemon status` says how the daemon was installed and when an update is available, and the app
shows the same under Settings › Machines › About with a one-click Update. The whole design, including
the standalone signing setup, is [docs/updating.md](docs/updating.md).

## Which daemon runs

Ferretry runs the `fyd` this host has installed. `fy daemon install`, `start` and `restart` resolve it
— `FY_DAEMON_BIN` first, then `PATH` — and record that absolute path in the systemd unit or launchd
agent. Upgrading is your package manager's job; `fy daemon restart` picks the new one up. Going back
needs more than the older programs: see [Going back to an older build](docs/updating.md#going-back-to-an-older-build). `fy update` upgrades
and restarts for you where the install method allows it (see [Updating](#updating)).

```bash
fy daemon which           # installed and running identities, and whether they agree
fy daemon which --json
```

`fy daemon start` and `fy daemon status` say so when the daemon already serving is an older version
than the installed one, and never act on it — a `start` that killed a working daemon to apply an
upgrade nobody asked for is a worse surprise than the stale version.

`FY_DAEMON_BIN` must be an absolute path. A relative one is refused when you type the command rather
than at the next boot, because `systemd` fails such a unit with 203/EXEC and `launchd` behaves the
same way.

### One owner per host

Once a systemd unit or launchd agent is installed, it is the only thing that runs `fyd`. A daemon
answering for the state home that the service manager did not start — typically one `fy daemon start`
spawned before the first `fy daemon install` — holds the state home's lock, so the manager's own
daemon exits at once (systemd marks the unit `failed`, status 78) while the stray serves unsupervised.

`fy daemon status` reports that as serving **outside** systemd or launchd and names the remedy. A daemon that
another systemd user unit of this same home holds (one you wrote yourself) is named with that unit and is not
reported as outside.
`install`, `start`, `restart` and `stop` hand it over: they stop the stray the way a direct child is
stopped (only once it is proved to hold this state home's lock) and then let the manager own the
daemon. On systemd, `fy daemon restart` is one `systemctl --user restart` after rewriting the unit.

```bash
fy daemon status          # "serving, but OUTSIDE systemd" when a stray holds the state home
fy daemon restart         # stops the stray, then systemd starts its own
```

### Upgrading from a release with the daemon snapshot store

Earlier releases kept a content-addressed copy of `fyd` under
`$XDG_STATE_HOME/ferretry/daemon-snapshots/fyd` and launched the copy. Nothing reads it any more, and
the `fy daemon snapshot …` verbs are gone: `fy` runs the daemon executable installed on the host.

If that directory is still there it is safe to delete by hand, but only once no service definition
names it. First run `fy daemon install` or `fy daemon restart` with the new `fy` (either rewrites the
systemd unit or launchd plist to the installed executable's absolute path), or `fy daemon uninstall`.
`fy daemon start` is not enough: when the daemon is already running it returns without rewriting the
definition.

Then delete the snapshot store and its Nix GC roots (symlinks into `/nix/store` that keep the retired
closures alive; `rm -rf` removes the links and never follows them). The store is sealed read-only, so
make it writable first:

```bash
state="${XDG_STATE_HOME:-$HOME/.local/state}/ferretry"
chmod -R u+w "$state/daemon-snapshots/fyd"
rm -rf "$state/daemon-snapshots/fyd" "$state/nix/snapshots/fyd"
```

Keep `ferretry/nix/fyd` (the live GC root of the installed daemon) and the `.…lifecycle.lock` file
in `daemon-snapshots/`: an older `fy` and this one use that file to exclude each other.

## GitHub release (one-line installer)

Downloads the right archive for your OS/arch, verifies the checksum, and installs both `fy` and
`fyd` to `~/.local/bin` (override with `BIN_DIR`):

```bash
curl -fsSL --connect-timeout 30 --max-time 600 https://github.com/kirinnee/ferretry/releases/download/v5.0.0/install.sh | VERSION=v5.0.0 bash
```

The address and `VERSION=` name the release to install; change `5.0.0` for another 5.x. Do not use `releases/latest`: while 5.x is held it is still version 4, and the installer's own default (`latest`) installs version 4 too.

Every Mac, Fedora and Ubuntu Server have `curl`. An Ubuntu desktop has none (the line says `curl: command not found`): run
`sudo apt install curl` first, or use the same line with `wget`, which an Ubuntu desktop has:

```bash
wget -nv -O- https://github.com/kirinnee/ferretry/releases/download/v5.0.0/install.sh | VERSION=v5.0.0 sh
```

What it may change on your machine, and only after a yes:

- **Packages, in ONE question, and only what the installer needs itself.** On a first install that is `curl` when it is missing:
  `Install curl now? [Y/n]`. `tmux`, `git`, Google Chrome, a sign-in window and fonts are not asked for and a missing `tmux`
  does not stop the install: the setup in the app (Settings, Computer tools) installs them, and the last lines say what is
  missing (`tmux is missing, and no ferret can start without it …`) with the one line to run for whoever never opens the setup.
  One line before the question says where the package comes from, and the commands are printed in full before anything asks for a
  password. The answer is read from your terminal, so it works through `curl | sh`. Enter or `y` is yes; anything else is no. A no
  prints the command to run yourself and stops. On yes it runs your package manager in plain view — `apt-get` (after
  `apt-get update`), `dnf`, `yum`, `pacman`, `zypper` or `apk` — with `sudo` unless you are root, and checks again before it goes
  on. On a Mac (which has `curl`) only `tmux` can be asked for, on an update or with `FY_INSTALL_YES=1`, and it comes from Homebrew when you have it; Homebrew itself is never installed or run with `sudo`. An
  **update** (Ferretry is already installed there) asks as it always did: a missing `curl` or `tmux`, in the same one question,
  and never the recommended ones. `FY_INSTALL_YES=1` (no one at the keyboard) still brings `tmux`, and only names the rest;
  `FY_INSTALL_EXTRAS=1`, given by hand, brings `git`, Chrome, the sign-in window and fonts too, in the same one question (the
  commands are the same text the app's Computer tools page runs); unset or `0` it only names them. With no `sudo`, no known package
  manager or no terminal, it only prints the lines. A computer with Nix is only told the line: nothing is installed behind its
  configuration. An account that may not use `sudo` (or has none, and is not root) is not asked for a password twice: it is told
  to ask whoever looks after the computer to run one exact line, then run the installer again.
- **The `PATH` line.** If `BIN_DIR` is not on `PATH`, `Add it to ~/.bashrc now? [Y/n]` (the file for your shell; fish uses
  `fish_add_path`). The line is added once: only a file that already holds exactly that line is left alone (other `PATH` lines are never read, and a second entry is harmless).
  Open a new terminal afterwards.
- **Running after you log out (Linux).** systemd stops a user service when you log out, and starts it with the computer only if
  lingering is on. When it is known to be off, the installer shows `loginctl enable-linger <you>` and asks
  `Keep Ferretry running after you log out? [Y/n]`, before anything is copied. Only where the system refuses that
  without a password it runs the same with `sudo`, which asks for your password itself. It stays on, also after an uninstall, until
  `loginctl disable-linger <you>`. After a no, without a terminal, with `FY_INSTALL_YES=1` and
  with `fy update` nothing is changed and the last lines name the command. Where the system refused it without a password (and `sudo` is there), the last lines name it with `sudo`, once: `sudo loginctl enable-linger <you>`. `fy setup` does not ask; `fy doctor` says while it is off.
- `FY_INSTALL_YES=1` answers every other question yes (it also brings `tmux`), for a run with no one at the keyboard (`curl … | FY_INSTALL_YES=1 sh`).
  With no terminal and no `FY_INSTALL_YES=1`, no package is installed and no startup file is edited (the `fy` programs themselves are still installed).
- **The recommended ones never stop the install, and are not asked for by default.** `git`, Chrome, the sign-in window and fonts are optional: only branches, worktrees and pull requests need git, and projects, the board and chat work without it. Unless `FY_INSTALL_EXTRAS=1` was given by hand the installer never asks about them; a run that is an update (Ferretry is already installed there), a Nix computer, an unknown package manager, no `sudo` and no terminal never ask either. In every such case the last lines say what is missing and, for git, offer (never run) the command of the package manager found on your computer: `brew`, `apt`, `dnf`, `yum`, `pacman`, `zypper`, `apk` or `nix`; a Mac with none of them is pointed to Homebrew, or to `xcode-select --install` said as what it is (several hundred megabytes). On a Mac that means no wait for Apple's Command Line Tools and no window from Apple (the installer never runs the stub `/usr/bin/git`, which is what opens it).
- A tmux older than 3.2 (see [First run](#first-run)): an update refuses it, including the one it has just installed from an old distribution release, says so and asks for a newer tmux; a first install says so and goes on, because the setup in the app is where it is put right (no ferret can start until a newer tmux is here, and `fy doctor` shows it). The release is asked of the tmux the installer found (on `PATH`, or in `~/.nix-profile/bin` or `~/.local/bin`), not only the one on `PATH`.

Or grab a specific archive manually from the
[releases page](https://github.com/kirinnee/ferretry/releases) — `fy_<os>_<arch>.tar.gz` —
verify it against `checksums.txt`, and extract both binaries onto your `PATH`.

### Test builds (the rolling 5.0 preview)

The current 5.0 test build is one pre-release, `v5-preview`, replaced each time the app of a newer build goes live. Install it, or update to the
newest, with the same command:

```bash
curl -fsSL --connect-timeout 30 --max-time 600 https://github.com/kirinnee/ferretry/releases/download/v5-preview/install.sh | CHANNEL=preview bash
```

On an Ubuntu desktop, which has `wget` and no `curl`, use this line; the installer then offers to install `curl` with the rest:

```bash
wget -nv -O- https://github.com/kirinnee/ferretry/releases/download/v5-preview/install.sh | CHANNEL=preview sh
```

It prints the commit it installed. It is **unsigned** (checksums only). To take the next build, run `fy update`, or press **Update now** in the app; on a Mac run the command again.
It is never GitHub's "latest", so no Ferretry 4 machine, package manager or updater is offered it, and it touches no Homebrew cask, apt or yum
package. Use a fresh machine: nothing carries over from 4.x. The design is [docs/updating.md](docs/updating.md#the-rolling-preview-build).

### The real 5.0 by Nix (Linux and Apple silicon)

For real use of 5.0 today, not for testing: an empty machine, passkey on, `~/.ferretry` as usual.
The output is defined for `x86_64-linux`, `aarch64-linux` and `aarch64-darwin`. It has been built and run on Intel Linux. On ARM Linux the Nix install, the update and the way back ran on a GitHub ARM computer (Dec 25), and so did the installer line and its update.
Not tried: a small ARM computer of a person, and the Mac (`aarch64-darwin`): both are defined, not tried, until somebody has seen them work.

```bash
nix --extra-experimental-features "nix-command flakes" profile install "github:kirinnee/ferretry/rebuild/preview#v5"
```

- The line names the two Nix features it needs (`nix-command` and `flakes`), so it works on a Nix where they are switched off.
- Use the branch `rebuild/preview`, not `rebuild/5.0-after`: the live app is built from this branch, a few minutes after each move of it, and
  the app refuses a daemon whose plugin contracts differ, so a daemon built from any other commit may not be able to talk to it.

- `#v5` is the same build as the test build `#preview` (the same hosted app), **without** the test switch.
  The test build turns the passkey off, keeps pairing codes for two hours and starts only with `FY_PREVIEW_INSTANCE=1`; this one does none of that.
- Do not use plain `github:kirinnee/ferretry` yet: it still links to the version 4 app, which cannot talk to a 5.0 daemon.
- `#v5` keeps existing: if a tree has no preview app, `#v5` is the production build, so the name `#v5` keeps working.
- **`fy update` takes the newest commit of the branch**, with a copy first. A branch other than this one is refused as a source.
- How this machine updates: one line that makes a copy first, see [docs/updating.md](docs/updating.md#going-back-to-an-older-build). How it moves to the main branch later is not decided yet.

## Daemon credential

On first boot, `fyd` issues a local API token at `${FY_HOME:-~/.ferretry}/api-token` with
owner-only permissions. `fy` reads that token automatically for local commands. Set `FY_TOKEN`
to explicitly override it for a remote daemon or CI; `FY_HOME` changes the local token path for
both programs.

## Verify

```bash
fy --version
fy --help
fyd --version
```

## First run

A few commands take you from a fresh install to a phone watching an agent work. Install `claude`
(Claude Code) or `codex` first, and `tmux`, which runs each session — 3.2 or newer works, 3.7 or newer is best.
The one-line installer does not install `tmux` on a first install (the setup in the app does, and the installer's last lines say it is missing; an update asks for it first, and `FY_INSTALL_YES=1` brings it); the Homebrew cask brings `tmux`, and the deb and rpm bring it and recommend `git` (optional). The tmux your
distribution ships is fine: Ubuntu 22.04 (3.2a), Debian 12 (3.3a) and Ubuntu 24.04 (3.4) all work. What they lack is
a fix: tmux 3.6 and older can crash their whole server, ending every session at once, when one session ends from
outside Ferretry (Ferretry's own stops are made safe, and a pane that finishes is kept, so this is rare);
`fy doctor` says which release you run. 3.2 is the hard floor, and the installer refuses anything older: session
workers attach with `attach-session -f ignore-size`, which first appeared in 3.2, and a pane's environment and the
keys typed into it reach tmux through `source-file -` on stdin (never on a command line), which first appeared in 3.1.
Ubuntu 20.04 (3.0a) and Debian 11 (3.1c) are too old. To move to a newer tmux, install it and let the running server end on its own
(after the last session, or at the next restart): never kill it to switch.

1. **Start the daemon.**

   ```bash
   fy setup
   ```

   This installs a user service (launchd on macOS, systemd on Linux), starts the daemon under it, and
   brings it back after a restart, then checks it (see [What `fy setup` does](#what-fy-setup-does)).
   It runs `fy daemon install` for you; `fy daemon start` runs the daemon once without a service
   instead.

   Starting the daemon sets nothing up by itself. A new machine is **not set up** until you choose
   what to bring in. `fy doctor` checks what else the
   host is missing, and says what each missing program stops.

2. **Set the machine up.** Ferretry asks, one question at a time, whether to use what it found:

   > We found Claude Code on _this machine_. Use your login and setup? **Import** · **Skip**

   Import brings in your own instructions, settings, MCP servers and skills, shares your existing
   login in place (it is never copied), and creates one **runtime** for each tool you import,
   `claude-default` and `codex-default`. Skip both and nothing is set up; you can come back any time.

   Answer it in whichever place suits you:
   - **In the app.** Pair your phone (step 4) and the app opens these questions by itself. A tool
     that is installed but not signed in offers **Sign in now** right there.
   - **In the terminal.** `fy daemon setup` asks the same questions.
   - **In a script**, with no questions: `fy runtime link claude` or `fy runtime link codex`. Add
     `--name <runtime>` to name the runtime yourself.

   `fy runtimes` lists what was made.

3. **Check the logins.**

   ```bash
   fy login ls
   ```

   This shows each login's status (**Ready**, **Refresh due**, **Needs sign-in** or **Checking**)
   and its usage, without running a model, so it costs nothing. Your own `claude` and `codex` logins
   are shared with Ferretry rather than copied: signing out in one signs out the other. **Refresh
   due** needs nothing from you; the login renews itself the first time it is used.

   A login that shows **Needs sign-in** is fixed with one command, such as
   `fy login signin <id>`. That one sign-in covers every runtime that uses the login. You can
   do the same from the browser: Settings → **Machines** → your machine → **Sign-ins**.

4. **Pair your phone.**

   ```bash
   fy pair
   ```

   At a terminal it asks one question: **1** a link, for a browser on this computer, or **2** a QR code, for a phone's
   camera (Enter takes the link), and prints only that, with one line saying it works once and for how long. Answer ahead of
   time with `fy pair --link` or `fy pair --qr`. The link and the code in it last two minutes and work once. The phone
   does not need to reach this machine directly: when it cannot, it pairs through Ferretry's hosted
   relay, which never sees the code or anything you send. There is no password to set first: the phone
   registers a passkey, and the dangerous acts it can do later ask for that passkey. If the machine is not set up yet, the app
   asks step 2's questions as soon as the phone is paired.

   `fy pair` waits up to two minutes for the scan. From a script or an agent (no terminal: no question is asked, and the
   full screen below is printed as it always was), `--no-wait` prints the QR code and the link and exits instead:

   ```bash
   fy pair --no-wait
   ```

   When you are sitting at this machine, add `--open` to hand the link to its browser too:

   ```bash
   fy pair --open --no-wait
   ```

5. **Start a session** on an agent runtime (the ones the setup made are):

   ```bash
   fy start --agent claude-default "your task"
   fy ps
   ```

   Add `--mode interactive` for a session you drive yourself, and `fy attach <id>` to open it in this
   terminal. List your runtimes with `fy runtime ls`; make one with
   `fy runtime add <name> --login <id> --profile <name>`.

The hosted app at `https://ferretry-v5.pages.dev` is the only browser origin a daemon accepts by default.
If you serve the PWA yourself, add that page's origin to `corsOrigins` in
`${FY_HOME:-~/.ferretry}/config/daemon.json` and restart the daemon, or the browser's requests are
refused.

## Troubleshooting

Whether the daemon is serving, and what supervises it:

```bash
fy daemon status
```

It says one of:

- **serving**: everything answers. A recent event-loop stall is shown with the work it happened during,
  and where the code spent the time.
- **starting**: the daemon is booting. It names the step and how long that step has taken. A step
  that runs for minutes is called stuck, with the restart command.
- **busy**: its liveness check answered but its full health report did not in time.
- **wedged**: the process exists but answered nothing. Run `fy daemon restart`. A daemon whose event
  loop stops for five minutes also ends itself, so systemd or launchd can start a fresh one.
  (`FYD_WATCHDOG_SECONDS` changes that limit; `0` switches it off.) A computer that was asleep does
  not count as a stopped loop.
- **stopped**: no daemon process is running.

The same facts without the CLI: `curl -s -m 2 http://127.0.0.1:7431/healthz`. It answers from the
moment the daemon binds its address, with HTTP 503 and the boot step while starting, and 200 after.

The daemon's log (add `--follow` to keep streaming it). It names every boot step, and every stall
longer than a quarter of a second with the work that was running and the code it was in:

```bash
fy daemon logs
```

Settings for the daemon's environment:

- `FYD_BACKGROUND_DELAY_SECONDS`: how long after it starts serving the daemon waits before its
  background work (analytics, usage refresh, cleaning up finished terminals). The default is `120`.
  That work then runs one job at a time.
- `FYD_STACK_SAMPLER=0`: stop sampling where stalls happen. Sampling costs a few percent of CPU, and
  only while the daemon is busy.
- `FYD_SESSION_ARCHIVE_AFTER_HOURS`: automatic archiving is **off by default** (unset, empty or `off`).
  Set `24` in the daemon's service environment to enable it; Linux file:
  `~/.config/systemd/user/fyd.service.d/archive.conf`. The owner plans to enable it on **2026-11-07
  after a clean day**. Archive routes, revival, `fy` commands and the app footer stay available while off.
  See [the archive setting](docs/session-archive.md#setting) for the file contents, macOS setup and restart steps.
  Changes take effect at the next daemon start; a release update restarts it anyway.

macOS refuses to open `fy` or `fyd`: the binaries are not code-signed. The Homebrew cask clears the
quarantine flag for you; after any other install, clear it once:

```bash
xattr -d com.apple.quarantine "$(command -v fy)"
```

`fy attach` refuses with "the live pane no longer matches the daemon attach proof": the message lists
which check failed (tmux session, pane id, pid, or process start identity). If the session is running
and you just need its terminal, attach to the daemon's private tmux server yourself. Its socket is
`tmux.sock` in the state home and the tmux session is `fy-` followed by the session id:

```bash
tmux -S "${FY_HOME:-$HOME/.ferretry}/tmux.sock" attach -t fy-<session-id>
```

Detach with `Ctrl-b d`, which leaves the agent running.

Start over completely. This removes ALL of Ferretry's data on this machine — configuration, sessions
and transcripts, stored secrets and paired devices — after listing what will go and asking first:

```bash
fy daemon reset
```

The app's `/start` stepper (one question at a time: which computer, install, start, pair) shows the install lines of this
document, and so does the static `/get-started/` page, which only forwards to it. Both read ONE owner,
`packages/std/src/install-lines.ts`, so a line changes there and here together. Every command the stepper shows must appear here, in a fenced block, exactly as
written — `scripts/validate/cli-contracts.sh installation-parity` refuses one that does not, so change a command here first.
