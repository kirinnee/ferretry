This is a **pre-release of Ferretry 5.0**, for a clean machine. It is not the latest release: GitHub's "latest" is still the 4.x
line, so no Ferretry 4 machine, installer or package manager is offered this build.

### Install (Linux x64 or arm64, macOS arm64; no nix or Homebrew needed)

```bash
curl -fsSL https://github.com/kirinnee/ferretry/releases/download/TAG/install.sh | VERSION=TAG bash
```

Replace `TAG` with this release's tag (shown at the top of this page, for example `v5.0.0-rc.1`). The installer checks the archive
against `checksums.txt` before it installs `fy` and `fyd`.

### Things to know

- **Nothing carries over from 4.x.** Set the machine up from scratch; do not run this on a machine whose Ferretry 4 home you need.
- **Updates are by installer for now.** A pre-release is not signed yet, so it will not update itself. To take the next
  pre-release, run the line above again with the new tag. Once the owner creates the signing key, the updater picks up newer
  pre-releases of the same major (for example 5.0.0-rc.2 to 5.0.0-rc.3) on its own.
- **No Homebrew cask, apt or yum package and no nix pin is published for it.**
- **The 5.0 app is served from its own address,** not from the Ferretry 4 app's.
