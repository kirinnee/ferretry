# Ferretry 4 to 5: you do not have to move

**You can stay on Ferretry 4. Nothing here is urgent, and nothing happens to your machine by itself.**

Ferretry 5.0 starts **empty**. It takes nothing over from version 4: not your ferrets, sessions, logins, devices or settings.
There is no migration tool and none is planned. 5.0 never reads, changes or deletes a version 4 folder.

This page is what a version 4 daemon points you to when it says 5.0 is a new major version. It is a page you read, not a prompt you paste.

## What `--major` means

The version 4 message mentions `--major`. It only takes away version 4's refusal to move to a new major version.
It does not choose 5.0 (the update still goes to what your install way offers: apt, dnf and the `@4` cask never offer 5.0), and it brings no data.

## Stay on version 4

Pick the way you installed Ferretry. `fy daemon status` names it.

| You installed with    | To stay on 4                                                                                                                           |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Homebrew              | Nothing, for now: the plain cask stays on 4.x. To be safe, pin it (below).                                                             |
| apt (Debian, Ubuntu)  | Nothing: no 5.x package is published there. `sudo apt-mark hold fy` stops `apt upgrade` for good.                                      |
| dnf (Fedora, RHEL)    | Nothing: no 5.x package is published there. `sudo dnf versionlock add fy` does the same (needs the versionlock plugin).                |
| Nix profile or flake  | Nix follows `main`: 5.0 comes with your next `nix profile upgrade` (or flake update), not by itself. To stay on 4, pin it now (below). |
| Script (`install.sh`) | Do not run the `latest` line again. Install 4 by name (below).                                                                         |

**Homebrew, pin to 4.** `brew list --cask` shows which cask you have. If it shows `ferretry`:

```bash
brew tap kirinnee/ferretry https://github.com/kirinnee/ferretry
brew uninstall --cask ferretry && brew install --cask kirinnee/ferretry/ferretry@4
fy daemon restart
```

If it already shows `ferretry@4`, you are done.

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

The script puts the programs in `~/.local/bin`. If you ran it on top of an apt or dnf package, two copies exist: `fy daemon which` shows which one runs.

A version 4 daemon (4.291.10 or newer) refuses to update itself to 5.0 unless you pass `--major`.
Older version 4 builds have no such guard: if you run one, update to 4.297.4 first.

**About Nix and updates.** If version 4's own updater ever updated your Nix install, the profile entry is pinned to one commit, and plain `nix profile upgrade` does not move it. An entry you installed yourself from `github:kirinnee/ferretry` does move. Also, when the service restarts the daemon by itself, it may start the old program from its old store path; `fy daemon restart` (run by you) picks up the new one.

## Try 5.0 without losing 4

**Use another machine.** Install 5.0 there (see the [5.0.0 release notes](../release-notes/5.0.0.md)). Nothing on your first machine changes. This is the one way we recommend.

## Replace 4 by 5 on this machine

Only for **Homebrew** and **Nix**. Any other way (apt, dnf, script, or a mix): use another machine for now.
Nothing on disk is lost: you move the version 4 folder aside. But 5.0 starts empty.

1. **See what you have.** `fy daemon which` and `fy daemon status`. Note the version and the path.
2. **End every ferret, with version 4's own commands, while its daemon runs.** Stopping only the daemon is not enough: the ferrets keep running and write into the folder again.
   `fy ps` lists them. For each one: `fy stop cascade <id>` (it asks you to type a confirmation). Run `fy ps` again: **it must list none.** If any is left, stop here.
3. **Stop the daemon:** `fy daemon stop`. Go on only if it says it stopped (`fy daemon status` shows it is not serving).
4. **Find the folder.** It is `$FY_HOME` if you set one (shell profile, unit file or plist), else `~/.ferretry`. Not sure which? Use another machine.
5. **Move it to a name that does not exist yet.** Look first: `ls -d ~/.ferretry-v4-saved` must answer "No such file or directory". Then `mv ~/.ferretry ~/.ferretry-v4-saved` (use your own folder if you set `FY_HOME`).
   If the name already exists, `mv` puts the folder _inside_ it. Choose another name. Write down the name and the old path.
6. **Change the program.**
   - Homebrew: `brew list --cask` shows `ferretry` or `ferretry@4`. Uninstall the one that is really installed, then install 5:
     `brew uninstall --cask ferretry` (or `ferretry@4`), then `brew install --cask kirinnee/ferretry/ferretry@5`. They own the same program names, so both cannot be installed.
   - Nix (once 5.0 is on `main`): `nix profile list`, `nix profile remove <the ferretry element>`, `nix profile install github:kirinnee/ferretry`.
7. **Check before you start.** `fy daemon which` must show a 5.x version at the path you expect. Then `fy daemon start`.

## What you see if you point 5.0 at a version 4 folder

5.0 refuses, says why in one sentence, and **changes nothing in the folder**. For a version 4 folder (no `home.json`) it prints:

> `<folder>` is not empty and has no home.json, so Ferretry will not use or change it.
> Ferretry 5 does not read an older Ferretry's home: move this folder aside or delete it, or point FY_HOME at another folder, and Ferretry starts empty.
> If it is a Ferretry 5 home whose home.json was lost, restore home.json from a backup.

So a wrong jump loses no data. Do not "point FY_HOME at another folder" for a daemon that your service manager starts: it supervises one home per machine. Move the folder as above.

## The way back to 4

In this order, and the order matters:

1. **End 5.0's ferrets:** `fy ps`, then `fy stop cascade <id>` for each; `fy ps` must list none.
2. `fy daemon stop`, and see that it stopped.
3. **Move 5.0's folder away** to a name that does not exist yet (look with `ls -d`, as above), for example `mv ~/.ferretry ~/.ferretry-v5-saved`.
4. **Put the same saved folder back:** `mv ~/.ferretry-v4-saved ~/.ferretry`. The path `~/.ferretry` must not exist now (step 3 moved it), else `mv` nests the folder.
5. **Only now change the program.**
   - Homebrew: `brew uninstall --cask ferretry@5`, then `brew install --cask kirinnee/ferretry/ferretry@4`.
   - Nix: `nix profile rollback`. If you moved no folder (5.0 just refused to start), this alone is enough; if you moved one, do it after step 4, never before.
6. `fy daemon start`. `fy daemon which` must show 4.x.

Anything you did in 5.0 stays in the folder you moved away. Version 4 never sees it.

## Not run by the author of this page

Read from the version 4 and 5 code and docs, never run:

- `sudo apt-mark hold fy` and `sudo dnf versionlock add fy` (standard tools; the package name `fy` is from INSTALLATION.md).
- `nix profile list`, `nix profile remove`, `nix profile install` and `nix profile rollback` on a real profile.
- `fy ps`, `fy stop cascade`, `fy daemon stop|start|which`, and every `mv` step; the whole replace and the way back.
- The `brew uninstall` and `brew install --cask` lines for `ferretry`, `ferretry@4` and `ferretry@5`.

Seen: the tag `v4.297.4` exists, and its `install.sh` answers HTTP 200.
