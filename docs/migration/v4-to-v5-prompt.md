# Ferretry 4 to 5: you do not have to move

**You can stay on Ferretry 4. Nothing here is urgent, and nothing happens to your machine by itself.**

Ferretry 5.0 starts **empty**. It takes nothing over from version 4: not your ferrets, sessions, logins, devices or settings.
There is no migration tool and none is planned. Your version 4 folder is never read, changed or deleted by 5.0.

This page is what a version 4 daemon points you to when it tells you that 5.0 is a new major version.
It is a page you read, not a prompt you paste.

## What the `--major` word means

The version 4 message says "The migration uses --major to allow this move". There is no migration that does the move for you.
`fy daemon update --major` only lets version 4 install 5.0. **Do not use it to keep your data: you will not keep it.**
Use it only if you have decided to start empty.

## Stay on version 4

Pick the way you installed Ferretry. `fy daemon status` names it.

| You installed with    | To stay on 4                                                                                                            |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Homebrew              | Nothing, for now: the plain cask stays on 4.x. To be safe, pin it (below).                                              |
| apt (Debian, Ubuntu)  | Nothing: no 5.x package is published there. `sudo apt-mark hold fy` stops `apt upgrade` for good.                       |
| dnf (Fedora, RHEL)    | Nothing: no 5.x package is published there. `sudo dnf versionlock add fy` does the same (needs the versionlock plugin). |
| Nix profile           | Nix follows `main`: 5.0 comes with your next `nix profile upgrade`, not by itself. To stay on 4, pin it now (below).    |
| Nix flake input       | Same: point the input at the v4 tag (below).                                                                            |
| Script (`install.sh`) | Do not run the `latest` line again. Install 4 by name (below).                                                          |

**Homebrew, pin to 4:**

```bash
brew tap kirinnee/ferretry https://github.com/kirinnee/ferretry
brew uninstall --cask ferretry && brew install --cask kirinnee/ferretry/ferretry@4
fy daemon restart
```

**Nix profile, pin to 4:** find the element, remove it, install the v4 tag.

```bash
nix profile list
nix profile remove <the ferretry element>
nix profile install github:kirinnee/ferretry/v4.297.4
fy daemon restart
```

**Nix flake (Home Manager, nix-darwin, NixOS):** set the input to `github:kirinnee/ferretry/v4.297.4`, then switch as you always do.

**Script:**

```bash
curl -fsSL https://github.com/kirinnee/ferretry/releases/download/v4.297.4/install.sh | VERSION=v4.297.4 bash
```

A version 4 daemon (4.291.10 or newer) refuses to update itself to 5.0 unless you pass `--major`.
Older version 4 builds have no such guard: if you run one, update to 4.297.4 first.

## Try 5.0 without losing 4

Two safe ways. Both leave version 4 as it is.

**1. Another machine.** Install 5.0 there (see the [5.0.0 release notes](../release-notes/5.0.0.md)). Nothing on your first machine changes.

**2. The same machine, version 4 folder moved aside.** Version 4 keeps everything in `~/.ferretry`.

1. Stop version 4: `fy daemon stop`.
2. **Move** the folder, never delete it: `mv ~/.ferretry ~/.ferretry-v4`.
3. Install 5.0 and start it. It makes a new, empty `~/.ferretry`.

Do not install 5.0 over version 4 and hope for the best: both want the same folder and the same port.

## What you see if you point 5.0 at a version 4 folder

5.0 refuses, says why in one sentence, and **changes nothing in the folder**. For a version 4 folder (no `home.json`) it prints:

> `<folder>` is not empty and has no home.json, so Ferretry will not use or change it.
> Ferretry 5 does not read an older Ferretry's home: move this folder aside or delete it, or point FY_HOME at another folder, and Ferretry starts empty.
> If it is a Ferretry 5 home whose home.json was lost, restore home.json from a backup.

So a wrong jump loses no data. Follow the second line: move the folder aside, or set `FY_HOME` to another folder.

## The way back to 4

1. Stop 5.0: `fy daemon stop`.
2. Move the 5.0 folder aside: `mv ~/.ferretry ~/.ferretry-v5`.
3. Put version 4 back: `mv ~/.ferretry-v4 ~/.ferretry` (if you moved it aside).
4. Install version 4 again with the line for your install method above.
5. `fy daemon restart`.

Anything you did in 5.0 stays in `~/.ferretry-v5`. Version 4 never sees it.
**Nix:** `nix profile rollback`, then `fy daemon restart`, is the shortest way back if you only just updated.

## Not run by the author of this page

Read from the version 4 code and docs, never run by the author of this page:

- `sudo apt-mark hold fy` and `sudo dnf versionlock add fy` (standard tools; the package name `fy` is from INSTALLATION.md).
- `nix profile list` and `nix profile remove <element>` on a real profile.
- `fy daemon stop` followed by the `mv` steps, and the whole way back.
- The `brew uninstall` and `brew install --cask kirinnee/ferretry/ferretry@4` pair (it is the line version 4's own updater prints).

Seen: the tag `v4.297.4` exists, and its `install.sh` answers HTTP 200.
