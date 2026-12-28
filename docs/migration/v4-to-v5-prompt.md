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
nix --extra-experimental-features "nix-command flakes" profile list
nix --extra-experimental-features "nix-command flakes" profile remove <the ferretry element>
nix --extra-experimental-features "nix-command flakes" profile install github:kirinnee/ferretry/v4.297.4
fy daemon restart
```

These lines name the two features they need, so they also work on a Nix where they are switched off.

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

Only for **Homebrew**, a **Nix profile** (`nix profile install`), the **install line** (`install.sh`) and a **deb or rpm package**, and only if your folder is the default `~/.ferretry`. Not for Home Manager, nix-darwin, NixOS, a unit file you wrote yourself, a mix of ways, or **anybody who set `FY_HOME`**: use another machine for now.
To know: `echo "$FY_HOME"` prints nothing, and the `FY_HOME` line in the service's file is exactly your own `~/.ferretry`, written out in full (like `/home/you/.ferretry` or `/Users/you/.ferretry`). Another path, or no such file: use another machine. The file is `~/.config/systemd/user/fyd.service` on Linux (under `XDG_CONFIG_HOME` if you set it) and `~/Library/LaunchAgents/com.ferretry.fyd.plist` on macOS.
Nothing on disk is lost: you move the version 4 folder aside. But 5.0 starts empty.

Ferrets and terminals run on after a daemon stop, so **restarting the computer** is what ends everything.

1. **Finish your work.** What your ferrets are doing is cut off at step 4, and every Ferretry terminal closes too. If you made a login task, a script or a terminal that reopens by itself and runs `fy`, switch it off first.
2. **Write down** the version (`fy daemon which` shows the program) and how you installed it.
3. **`fy daemon uninstall`.** It takes the service away; it removes no data. A daemon started by hand may still run, which is why step 4 is needed. Go on only if it says it removed the service.
4. **Restart the computer.** Then `fy daemon status` must say that **nothing serves**. If it says running or starting, or you are not sure: move nothing, use another machine. `fy daemon which` and `fy daemon status` only read; run no other `fy` command until step 7.
5. **Move the folder to a name that does not exist yet.** Look first: `ls -d ~/.ferretry-v4-saved` must answer "No such file or directory". Then `mv ~/.ferretry ~/.ferretry-v4-saved`. If the name exists, `mv` puts the folder _inside_ it: choose another name. **Write the name down.**
6. **Change the program.**
   - Homebrew: `brew list --cask` shows `ferretry` or `ferretry@4`. Uninstall the one that is really installed, then `brew install --cask kirinnee/ferretry/ferretry@5`. They own the same program names, so both cannot be installed.
   - Nix profile (once 5.0 is on `main`): `nix profile list`, `nix profile remove <the ferretry element>`, `nix --extra-experimental-features "nix-command flakes" profile install github:kirinnee/ferretry`.
   - Install line: run the 5.0 install line of the Get started page again (it installs over the programs in `~/.local/bin`); it runs `fy daemon install` for you.
   - Package (deb, rpm): remove the 4 package, then install the 5 package you downloaded from the release (apt and dnf themselves offer only 4).

   Then `fy daemon which` must show a 5.x version.

7. **`fy daemon install`**, then `fy daemon status`: 5.x must serve.

## What you see if you point 5.0 at a version 4 folder

5.0 refuses, says why, and **changes nothing in the folder**. For a version 4 folder (no `home.json`) it prints:

> `<folder>` is not empty and has no home.json, so Ferretry will not use or change it.
> Ferretry 5 does not read an older Ferretry's home. If it is Ferretry 4's, do this in this order: first `fy daemon uninstall` (a stop alone lets its service come back at the next login), then restart the computer (that ends its ferrets), then move this folder aside or delete it, then `fy daemon install`, and Ferretry starts empty. Or point FY_HOME at another folder.
> If it is a Ferretry 5 home whose home.json was lost, restore home.json from a backup.

That is the order of "Replace 4 by 5 on this machine" above: `fy daemon uninstall`, restart the computer, move the folder (keep it, do not delete it), `fy daemon install`. A wrong jump loses no data. "Or point FY_HOME at another folder" is for a computer without a Ferretry 4 service; if Ferretry 4 runs as a service, follow the order. When the install line is what refuses, the last step reads "run it again" instead of `fy daemon install`: Ferretry 5 was not put in place, so `fy` is still version 4 and `fy daemon install` would start an empty version 4. Homebrew says both, in this order: run the Homebrew command again, then `fy daemon install`.

## The way back to 4

The same steps in the same order:

1. Finish your work, and switch off any login task, script or terminal that runs `fy` by itself. Then **`fy daemon uninstall`** (5.0's); go on only if it says it removed the service.
2. **Restart the computer.** Then `fy daemon status` must say that nothing serves; if not, or you are not sure, move nothing and use another machine. `fy daemon which` and `fy daemon status` only read and are fine; run no other `fy` command until step 6.
3. **Move 5.0's folder away** to a name that does not exist yet (look with `ls -d`), for example `mv ~/.ferretry ~/.ferretry-v5-saved`.
4. **Put the same saved folder back:** the name you wrote down in step 5 above, for example `mv ~/.ferretry-v4-saved ~/.ferretry`. The path `~/.ferretry` must not exist now (step 3 moved it), else `mv` nests the folder.
5. **Change the program.**
   - Homebrew: `brew uninstall --cask ferretry@5`, then `brew install --cask kirinnee/ferretry/ferretry@4`.
   - Nix profile: `nix profile remove <the ferretry element>`, then `nix --extra-experimental-features "nix-command flakes" profile install github:kirinnee/ferretry/v4.297.4`.
   - Install line: `curl -fsSL https://github.com/kirinnee/ferretry/releases/download/v4.297.4/install.sh | VERSION=v4.297.4 bash`.
   - Package (deb, rpm): remove the 5 package, then install the 4.297.4 package from its [release page](https://github.com/kirinnee/ferretry/releases/tag/v4.297.4).

   `nix profile rollback` is right for exactly one case: one plain `nix profile upgrade` brought 5.0 and you moved no folder. After a remove and an install, one rollback lands on a profile with no Ferretry at all.

   Then `fy daemon which` must show **4.x before you start anything**.

6. **`fy daemon install`**, then `fy daemon status`: 4.x must serve.

Anything you did in 5.0 stays in the folder you moved away. Version 4 never sees it.

## Not run by the author of this page

Walked on test Linux machines: 5.0 refusing a version 4 folder from the install line and from the deb, the install line run again after the folder was moved, and the way back to 4 that `fy` prints for the deb. On GitHub's Macs: `ferretry@5` by its full name, its refusal of a version 4 folder, and the way back to `ferretry@4`. Not the rpm.

Read from the version 4 and 5 code and docs, never run:

- `sudo apt-mark hold fy` and `sudo dnf versionlock add fy` (standard tools; the package name `fy` is from INSTALLATION.md).
- `nix profile list`, `nix profile remove`, `nix profile install` and `nix profile rollback` on a real profile.
- `fy daemon uninstall|install|status|which`, the computer restart and every `mv` step for Homebrew and a Nix profile: the whole replace and the way back. (Read in both versions: `uninstall` takes the service away and may leave a daemon running that was started by hand, which is why the restart is needed; `install` installs the service and starts the daemon under it.)

Seen: the tag `v4.297.4` exists, and its `install.sh` answers HTTP 200.
