<!-- The wordmark ships in two inks and GitHub picks by the reader's theme: a
     single image would be near-invisible for half of them. Both files are
     committed under `docs/brand/fleet-grid/` — no external image host. -->
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/brand/fleet-grid/png/wordmark-dark-960.png">
  <img src="docs/brand/fleet-grid/png/wordmark-960.png" alt="Ferretry" width="360">
</picture>

# ferretry

Personal agent-orchestration product: a per-host daemon, one PWA, and a single CLI binary
(**`fy`**; the daemon will be `fyd` later). This repo is a Bun-workspaces monorepo scaffolded
from the diene `bun-cli` conventions.

> **Two-name model.** The PRODUCT name (`ferretry`) lives in the root `package.json` `name`
> field; the BINARY name (`fy`) lives in the `bin` key of `packages/cli/package.json`. Taskfile
> vars, compile, goreleaser shim, and smoke scripts all derive the binary name with
> `jq -r '.bin | to_entries[0].key'`. To change either, run
> `scripts/local/rename.sh --product <name>` and/or `--bin <name>`; nothing else hardcodes them.

## Layout

| Path                 | What                                                                                                                                                              |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/cli`       | The CLI binary (commander composition root, three-layer dirs)                                                                                                     |
| `packages/app`       | The web app and the shared app shell, hosted as static files with a daemon-served fallback                                                                        |
| `packages/core/*`    | The six core ids: kernel, gate, vault, ferrets, mailbox and asks (`CORE_IDS`)                                                                                     |
| `packages/plugins/*` | Every feature, one folder each (38 today, all compiled in): `contract/`, `daemon/`, `app/`, `cli/` halves; relay, pairing, accounts, board and catalogs live here |
| `packages/std`       | Shared helpers                                                                                                                                                    |
| `scripts/release`    | Compile, GoReleaser shim, publish, smoke, installer, bump                                                                                                         |
| `scripts/validate`   | Repo invariants run by pre-commit                                                                                                                                 |
| `Casks/`             | Homebrew cask, committed in-repo by GoReleaser on release                                                                                                         |

## Development

Everything runs inside the nix devshell (direnv loads it automatically):

```bash
task setup          # install locked dependencies
task check          # typecheck
task lint           # every pre-commit gate
task test           # unit + integration + SIT (compiled binary)
task compile        # the 3 standalone binaries into dist/bin/
task preview -- --help
```

## Connecting to a daemon

A browser tries a **direct** connection to the daemon first and falls back to Ferretry's **hosted
relay** when the daemon has no inbound route. Both ends are built: `fyd` finds the hosted relay on
its own at boot and dials it, and the PWA carries requests, the live event feed and terminals over
it. **Pairing works over the relay too**, so a phone that can never reach your machine's address can
still scan `fy pair`'s QR code, pair, and then reconnect as an ordinary signed-in device. The relay
never sees the pairing code, your device key or anything you send; it does see connection
metadata such as timing and sizes. the Connection panel on the machine’s Machine tab in Settings names the connection a live session is
actually using.

Still missing, as [docs/relay-protocol.md](docs/relay-protocol.md) §13 lists in full:

- There is no `fy` command for the daemon's relay list yet; you edit `config/daemon.json` by hand.
- Some browser screens (for example files, skills and remote transcript correction) still connect
  directly only, so they show an error over the relay.
- When the relay refuses a new session because this daemon already has too many, no screen says so,
  and the live event feed fails silently.

§13 is also the wire contract and the full disclosure of what a relay operator can and cannot see.

Running a relay of your own remains supported as an **expert opt-in path**, with one declared limit: a
device that has never paired cannot find a relay you run yourself, so it can only pair from a
network that reaches the daemon directly.
[docs/cloudflare-relay-self-hosting.md](docs/cloudflare-relay-self-hosting.md) is the runbook.

## Security

How Ferretry protects your machines — device keys, end-to-end encryption, passkey confirmation,
least privilege, the audit log and signed releases — what to do when a phone is lost or a machine is
hacked, and what is **not** protected: [docs/security.md](docs/security.md).

## Releasing

- CI green on `main` → `release.yaml` runs semantic-release → tags `vX.Y.Z`.
- The tag triggers `cd.yaml` → GoReleaser publishes the GitHub release, archives, checksums,
  the curl|bash installer, and commits the Homebrew cask into `Casks/` in this repo.
- Offline dry run of the whole pipeline: `./scripts/release/publish.sh --snapshot`.

See [INSTALLATION.md](INSTALLATION.md) for the user-facing install channels.

## License

Ferretry is free software under the [GNU Affero General Public License v3.0 only](LICENSE) (`AGPL-3.0-only`).
Copyright (C) 2026 kirinnee. If you run a modified Ferretry for other people, including as a network service, you must
offer them its source. Third-party code keeps its own licence and notices.
