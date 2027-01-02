# Workspace agent guide

Run every command in the repository's nix shell (`direnv exec . <cmd>` or the loaded devshell).
This file is an index. **Before you change or describe a subject, read the document that owns it**; the lines here are
only the rules that are easy to break without knowing it.

## Non-negotiable invariants

- **Two names**: the product name (`ferretry`) is `name` in the root `package.json`; the binary name (`fy`) is the `bin`
  key in `packages/cli/package.json`. Scripts, Taskfiles and tests derive the binary name
  (`jq -r '.bin | to_entries[0].key'`). Rename only with `scripts/local/rename.sh --product <name> | --bin <name>`.
- **One feature, one folder**: a feature lives in its own plugin folder. A PR that touches a shared or cross-plugin file
  names it under `## Outside files` with a reason (`scripts/ci/one-folder.ts`).
- **A feature adds files and lines, it never rewrites shared code**: a PR that edits a file in a package's
  `composition.tsv` needs a `## Contract change` section (`scripts/ci/composition-guard.ts`).
- **No `@semantic-release/github`**: GoReleaser owns the GitHub release (`cd.yaml` on the `v*.*.*` tag).
- **The Homebrew cask is committed here** under `Casks/`; there is no separate tap repo.

## Layout

Bun workspaces monorepo ([README.md](README.md#layout)): `packages/app` (web app and app shell), `packages/cli` (`fy`),
`packages/std` (shared helpers), `packages/core/<id>/` (six cores: kernel, Gate, Vault, Ferrets, Mailbox, Asks; `CORE_IDS`
in `packages/core/kernel/contract/ids.ts`) and `packages/plugins/<id>/` (all compiled in). Each is split into `contract/`,
`daemon/`, `app/`, `cli/` as needed. The 4.x packages `protocol`, `daemon`, `fleet`, `pwa` and `relay` are gone.

## Engineering doctrine

`docs/standards/<subject>/index.md` is the living doctrine; keep it current as decisions are made. Start with
`software-design-philosophy`. Read the one you are about to touch:

- **Design**: `solid-principles`, `functional-practices` (immutable, total functions, railway results),
  `domain-driven-design`, `three-layer-architecture` (`src/lib` / `src/adapters` / `bin`), `stateless-oop-di`,
  `architecture` (two names, package layout), `fact-ownership` (one fact, one owner), `validation` (zod at boundaries),
  `datetime`, `utilities`, `theme` (write for the highest rounding)
- **Checks**: `testing` (unit / integration / SIT, coverage ledgers), `contracts/README.md` (`scripts/validate/`), `linting`
- **Tools**: `nix`, `taskfile`, `shell-scripts`, `ci-cd`, `conventional-commits`, `semantic-release`, `contributor-docs`
- Parked, read before reviving: `docker`, `authorization`

CLI work: [.claude/skills/cli-authoring/SKILL.md](.claude/skills/cli-authoring/SKILL.md). Tasks: `task --list`;
`task test` (unit + int + SIT), `task test:coverage`. Releasing: [README.md](README.md#releasing),
[INSTALLATION.md](INSTALLATION.md), [docs/updating.md](docs/updating.md).

## Contracts: read the document, then the code

**Connections** (`packages/plugins/connections`; `worker/` is the Cloudflare rendezvous)

- Wire protocol and carriers: [docs/relay-protocol.md](docs/relay-protocol.md). Implement against it, not the code. Every
  carrier, direct included, is the same end-to-end encrypted session. A tunnel or WebRTC arrival is ALWAYS remote, never
  on the API listener. An explicit relay entry in `config/connections.yaml` wins and is never overwritten.
- No carrier address is compiled in, only the discovery origin (`contract/hosted-directory.ts`, pinned by
  `scripts/validate/relay-config.sh`). Own relay: [docs/cloudflare-relay-self-hosting.md](docs/cloudflare-relay-self-hosting.md);
  tunnel pool: [docs/cloudflare-tunnel-pool.md](docs/cloudflare-tunnel-pool.md).
- Pairing: [docs/pairing.md](docs/pairing.md), why: [docs/design/zero-trust.md](docs/design/zero-trust.md). There is no device
  bearer value. A pairing code is a live credential: QR made locally, never announced, persisted or screenshotted for real.

**Who may do what**

- Grants: [docs/grants.md](docs/grants.md). Only the host's admin token over loopback is ungoverned; every "at the
  machine" decision calls `arrivedOnHost`, never a peer address, `Host` header or URL. A grant only narrows; an
  undetermined document fails closed.
- The way past a 403: [docs/bypass.md](docs/bypass.md); a new person-only door goes into `packages/core/kernel/host/bypass/doors.ts`.
- Secrets (`packages/core/vault`): [docs/secrets.md](docs/secrets.md). **Use, never read**: never add a getter; the named
  exceptions are in the document. MCP OAuth: [docs/mcp-oauth.md](docs/mcp-oauth.md).
- Audit log, names and ids only: [docs/audit.md](docs/audit.md). Reader-facing security model: [docs/security.md](docs/security.md);
  correct it when a contract it summarises moves (`bun scripts/validate/security-index.ts --write` after adding a page).
- Signed web releases: [docs/pwa-release-signing.md](docs/pwa-release-signing.md). Nothing the service worker stores is trusted.

**Logins, runtimes, settings**

- Account model: [docs/account-model.md](docs/account-model.md), why: [docs/design/account-model.md](docs/design/account-model.md).
  A credential is stored once and never copied. Starting a daemon imports nothing. A stray `fleet/config.yaml` is ignored.
- Harness sign-in: [docs/design/harness-login.md](docs/design/harness-login.md). One flow per harness, no shared abstraction;
  the daemon holds no token; `--with-access-token` and `--with-api-key` stay host-and-CLI-only.
- Finding `claude` / `codex`: [docs/harness-paths.md](docs/harness-paths.md). In 5.0 only `binary` and `searchPaths` in
  `config/harness-*.yaml` count (the document still describes the 4.x ways). A named path that resolves to nothing fails
  loudly; nothing is launched to find out.
- Config files: [docs/config-files.md](docs/config-files.md). The files are the source of truth. A broken file keeps its last
  good version, a loosening waits for the owner, a raw secret is refused, writes keep comments.
- When a setting reaches a running ferret, and the one launch-argv builder: [docs/launch-settings.md](docs/launch-settings.md).
  A project's own tools: [docs/project-tools.md](docs/project-tools.md). Memory and CPU limits: [docs/ferret-limits.md](docs/ferret-limits.md).
- Simple mode: [docs/simple-mode.md](docs/simple-mode.md). Settings a ferret may ask for but never set: [docs/chat-settings.md](docs/chat-settings.md).

**What people read and work with**

- References (`:agent`, `@file`, `&task`, `^attention`, `#topic`, `/skill`, `%terminal:`, `%browser:`):
  [docs/reference-standard.md](docs/reference-standard.md). One grammar, one proof-before-link gate; extend it, never add a second.
- Text and its parts: [docs/hypermedia.md](docs/hypermedia.md). Every text is Durian Markdown through one reader
  (`HypermediaProse`). Author code runs only in the part `interactive`, in its opaque frame. A stranger's text runs and
  fetches nothing. Chromium evidence is not Safari evidence.
- First page: [docs/home-page.md](docs/home-page.md). Board: [docs/board.md](docs/board.md). DDD: [docs/ddd.md](docs/ddd.md), through
  the general places ([docs/places.md](docs/places.md)). Tags: [docs/ferret-tags.md](docs/ferret-tags.md).
- The map (`packages/plugins/map`, `fy map`), what a ferret reads after a compaction: [docs/map.md](docs/map.md). It is built from
  the records each time; only a map that read every record says that it is complete.
- Lessons: [docs/lessons.md](docs/lessons.md). Accept never writes; Apply is a separate act.
- Registries: [docs/registry.md](docs/registry.md), design: [docs/design/catalogs.md](docs/design/catalogs.md). Signed by the
  publisher, pinned, never auto-updated.
- Archive and retention: [docs/session-archive.md](docs/session-archive.md), [docs/retention.md](docs/retention.md). Interactive
  sessions are never archived; the lineage index is the only archive record (no `archive.json`).
- MCP server (`packages/plugins/connector`): [docs/mcp-connector.md](docs/mcp-connector.md). Its public-door routes are never on
  the API listener.

## Project record

Mission and phase order: [docs/PROMPT.md](docs/PROMPT.md). Architecture and security design:
[docs/design/split-proposal.md](docs/design/split-proposal.md). Backlog: [handover.md](handover.md).
