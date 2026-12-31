# Workspace agent guide

Use the repository's nix shell for every command (`direnv exec . <cmd>` or the loaded devshell).
This file is a pure index — the linked documents own their subjects.

## Non-negotiable invariants

- **Name single-sourcing (two-name model)**: the PRODUCT name (`ferretry`) is the root
  `package.json` `name`; the BINARY name (`fy`) is the `bin` key in `packages/cli/package.json`.
  Scripts, Taskfiles, and tests derive the binary name (`jq -r '.bin | to_entries[0].key'`).
  Renames go through `scripts/local/rename.sh --product <name> | --bin <name>` — never
  hand-sprinkle either name. See [Architecture](docs/standards/architecture/index.md).
- **IMPORTANT: one feature, one folder**: a feature lives in its own plugin folder; touching a shared or
  cross-plugin file is the exception and the PR body must name each such file under `## Outside files` with a
  reason (enforced by `scripts/ci/one-folder.ts`). See [Architecture](docs/standards/architecture/index.md).
- **A feature adds files and lines; it never rewrites shared code**: each package declares its composition files in
  `<package>/composition.tsv`; a PR that edits one needs a `## Contract change` section (enforced by
  `scripts/ci/composition-guard.ts`). See [Architecture](docs/standards/architecture/index.md).
- **No `@semantic-release/github`**: GoReleaser owns the GitHub release (`cd.yaml` on the `v*.*.*` tag).
  See [Semantic Release](docs/standards/semantic-release/index.md).
- **The Homebrew cask is committed into this repo** under `Casks/` — there is no separate tap repo.

## Engineering doctrine

`docs/standards/` is the living doctrine — keep it current as decisions are made.

| Subject                                                                          | Owns                                                |
| -------------------------------------------------------------------------------- | --------------------------------------------------- |
| [Software Design Philosophy](docs/standards/software-design-philosophy/index.md) | Why every other rule exists — start here            |
| [SOLID Principles](docs/standards/solid-principles/index.md)                     | Dependency management, coupling, cohesion           |
| [Functional Practices](docs/standards/functional-practices/index.md)             | Immutability, pure/total functions, railway results |
| [Domain-Driven Design](docs/standards/domain-driven-design/index.md)             | Ubiquitous language, domain modelling               |
| [Three-Layer Architecture](docs/standards/three-layer-architecture/index.md)     | `src/lib` / `src/adapters` / `bin` seams and ports  |
| [Stateless OOP with DI](docs/standards/stateless-oop-di/index.md)                | Constructor injection, no hidden state              |
| [Architecture](docs/standards/architecture/index.md)                             | Two-name model, package layout, repo-wide machinery |
| [Fact Ownership](docs/standards/fact-ownership/index.md)                         | One fact, one owner, when two programs must agree   |
| [Validation](docs/standards/validation/index.md)                                 | Parse-don't-validate at boundaries (zod)            |
| [Datetime](docs/standards/datetime/index.md)                                     | Instants, timezones, durations                      |
| [Utilities](docs/standards/utilities/index.md)                                   | Shared helpers and what belongs in one              |
| [Testing](docs/standards/testing/index.md)                                       | Unit / integration / SIT tiers and coverage ledgers |
| [Contracts](docs/standards/contracts/README.md)                                  | The `scripts/validate/` repo invariants             |
| [Linting](docs/standards/linting/index.md)                                       | Generated pre-commit gates                          |
| [Nix](docs/standards/nix/index.md)                                               | Flake, devshells, pinned toolchain                  |
| [Taskfile](docs/standards/taskfile/index.md)                                     | Task surface and authoring rules                    |
| [Shell Scripts](docs/standards/shell-scripts/index.md)                           | Script conventions and safety                       |
| [CI/CD](docs/standards/ci-cd/index.md)                                           | Workflows, jobs, action pinning                     |
| [Conventional Commits](docs/standards/conventional-commits/index.md)             | Commit grammar and the commit-msg gate              |
| [Semantic Release](docs/standards/semantic-release/index.md)                     | Versioning and the release pipeline                 |
| [Contributor Docs](docs/standards/contributor-docs/index.md)                     | How to write documentation in this repo             |
| [Theme](docs/standards/theme/index.md)                                           | Round-safe geometry: write for the highest rounding |

Parked subjects (deliberately stubbed, read before reviving):
[Docker](docs/standards/docker/index.md) · [Authorization](docs/standards/authorization/index.md).

## CLI authoring

See [.claude/skills/cli-authoring/SKILL.md](.claude/skills/cli-authoring/SKILL.md) — composition
root shape, three-layer architecture, terminal ports, test tiers, and release machinery doctrine.

## Task surface

See [Taskfile.yaml](Taskfile.yaml) (`task --list`). Tests: `task test` (unit + int + SIT);
coverage variants `task test:coverage`.

## Releasing

See [README.md](README.md#releasing) and [INSTALLATION.md](INSTALLATION.md).
Repo invariants live in [scripts/validate/](scripts/validate/) and run from pre-commit.
How an installed daemon learns of and applies a newer release, per install method (Homebrew, nix
profile, nix shell, modules, deb/rpm, standalone), is [docs/updating.md](docs/updating.md).

## Layout

Bun workspaces monorepo — see [README.md](README.md#layout). The live packages are `packages/app` (the
web app and the shared app shell), `packages/cli` (`fy`), `packages/std` (shared helpers),
`packages/core/*` and `packages/plugins/*`. There are **six core ids** (`CORE_IDS` in
`packages/core/kernel/contract/ids.ts`): the kernel and five pieces — Gate, Vault, Ferrets, Mailbox, Asks —
each under `packages/core/<id>/`. Everything else is a plugin under `packages/plugins/<id>/` (38 today,
all compiled in; none load at run time), each split into `contract/`, `daemon/`, `app/`, `cli/` halves as it
needs them. The old 4.x packages `protocol`, `daemon`, `fleet`, `pwa` and `relay` no longer exist; where this
guide names one below it names what replaced it.

`packages/plugins/connections` (its `worker/` is the Cloudflare rendezvous) owns how a browser reaches a
daemon: the end-to-end session protocol and the
Cloudflare rendezvous that can carry it. The wire contract is
[docs/relay-protocol.md](docs/relay-protocol.md) — implement against that document, not the code.
Carriers are a per-device, per-machine **choice** (owner decision 2026-10-21, protocol §15): **the default is
Relay, and where the machine published a tunnel it is the tunnel raced against Relay** (a later same-day decision: no Auto unless chosen, so Auto stays a value a person picks; the owner's 2026-12-10 words "also we should always go tunnel first -- can that work?" made the default tunnel first, raced since 2026-12-11 — the relay is dialled after a head start of 4 round trips, 0.25–2 s, and the first socket to deliver a frame wins — once per machine per page: that winner then carries every later walk alone, and only a failure, a changed preference or a cleared pairing races again; the tunnel itself stays an owner opt-in per machine, and a machine with none keeps plain Relay) and asks nothing — and an UNCHOSEN default that can reach neither
uses the direct address the device paired over (only a record carrying the positive `pairedOver: 'direct'` mark has one; older records behave as Relay only did) and says so for as long as any live lane or stream is on it, while a chosen "Relay only" never does; Auto walks direct →
the hosted Cloudflare tunnel when the daemon published one, raced against the relay, never waits for WebRTC, and moves off a relay
**once**, to the tunnel or WebRTC, when that way has answered (§15, "Auto moves once"); "Direct / WebRTC / tunnel / relay only"
narrow that walk; every surface still names
the live carrier and why the others were passed over. Pairing ignores the choice (direct, then the
hosted relay). A tunnel arrival reaches the daemon through `cloudflared` on loopback, so it lands on a
dedicated listener that stamps it remote — never on the API listener. A WebRTC arrival (§16) is one
data channel per session, introduced by a sealed `POST /v1/webrtc/offer` inside a session that already
reaches the daemon, so the rendezvous never sees SDP; it is ALWAYS remote and governed, uses STUN only
(no TURN), and falls back to the relay at an 8 s ICE deadline saying why. Its native engine
(`node-datachannel`) is embedded per release target and self-tested by `fyd --check`. The tunnel pool (several
Cloudflare accounts, one zone each) is Worker configuration — runbook
[docs/cloudflare-tunnel-pool.md](docs/cloudflare-tunnel-pool.md). No **carrier** address is compiled
in: each build carries only the
**discovery origin** it reads the advertisement from — a service address, never a user's — while the
relay endpoint and the daemon URL are runtime values. The hosted default therefore comes from a
no-store runtime advertisement whose operator can change or disable it without a release.
**Both ends discover it** from `HOSTED_RELAY_DIRECTORY_ORIGIN` in `packages/plugins/connections/contract/hosted-directory.ts`, compiled into
the PWA and daemon on every build route. It is temporarily Ferretry's personal `workers.dev`
subdomain; moving to a product domain changes that single source fact. Forks consequently discover
Ferretry's hosted directory too — an accepted owner trade-off until that move. A daemon that read
no advertisement was reachable from nothing but its own host, which is why
`scripts/validate/relay-config.sh` pins that source chain. An explicit relay
entry in `config/connections.yaml` **wins and is never overwritten**, `enabled: false` included —
and a transient failure to discover (network, timeout, 5xx, 429) is retried in the background with capped
jittered backoff and picked up without a restart, while every definitive one (relay switched off, an unreadable
advertisement, no usable origin) fails closed to direct-only with the consequence and the remedy said out loud.
Running your own relay stays supported as an **expert opt-in path** with its own runbook,
[docs/cloudflare-relay-self-hosting.md](docs/cloudflare-relay-self-hosting.md), and its fingerprint
allowlist remains independent of the hosted deployment. First-run onboarding asks no carrier
question: the three-way chooser and the self-hosting steps are gone, and the daemon step only says
how other devices reach it. The machine's **Connection** panel names the live carrier — direct, WebRTC,
tunnel, via relay (which, and why) or reconnecting — and holds this device's carrier preference for
that machine (§15); it links the runbook instead of offering a relay address setting. **Both carriers are sessions**: direct is a WebSocket session on the
daemon's own listener (`/v1/rendezvous/<daemonId>/client`), byte-for-byte the protocol a relay carries,
so the LAN is encrypted end to end too, and there are no socket tickets — every stream is its own
session. **First contact is no longer direct-only.** A session commits to one of three modes with its
first sealed record (protocol §14): a request session, one live event or terminal stream, or a one-attempt
`pair` — sent only after the daemon is proved against the QR-pinned fingerprint, never as an
anonymous routed request, with its own relay guess budget so an internet stranger cannot expire a
code a LAN device could still redeem. **The QR stays the ordinary one-version `v1` fragment** — daemon
address, code, fingerprint, no rendezvous — because the scanning device reads the SAME hosted
directory advertisement the daemon read and finds the fallback itself, so **a device that can never
reach the daemon's address pairs anyway** and then reconnects as an ordinary authenticated session.
The mint's `discoveredRelayUrl` is host-facing only: it exists so `fy pair`, Add Device and
`fyd --check` know a loopback daemon is redeemable and what to disclose, and it is derived from relay
provenance so a self-hosted rendezvous yields nothing. That is a **declared GAP** — a fresh device
cannot discover a self-hosted rendezvous, and naming one in the link is deferred, not promised. All
three modes are built on both ends; read §14 for the state machine and §13 for what is still
outstanding around it rather than restating either here.

`packages/plugins/runtimes` (with Logins, Accounts, MCP and Skills beside it) implements **the account model**: a machine owns
credentials, components, profiles and runtimes, and a runtime is one credential plus one profile. The
contract is [docs/account-model.md](docs/account-model.md); the why is
[docs/design/account-model.md](docs/design/account-model.md). **A credential is stored once and never
copied**. **Starting a daemon imports nothing**: a machine is "not set up" until somebody chooses.
The PWA opens New machine setup by itself (after pairing, and on Settings › Machines) — one rail whose
Claude Code and Codex steps import, sign in and name each runtime on one screen —
`fy daemon setup` asks the same questions at a terminal, and `fy runtime link claude|codex` is the
no-questions verb for scripts. Each import is of the host's own setup with `store: host`, so the
login is shared in place and never seeded. A stray `fleet/config.yaml` is **ignored**:
never read, converted or refused, so a machine that still has one boots as if it were not there.
There is no switch, no old reader and no migration: the old account system is deleted.

`packages/app` and Conversation's hypermedia reader read every reference — `:agent`, `@file`, `&task`, `^attention`, `#topic` (`#T12`), `/skill` or
`$skill`, `%terminal:<key>`, `%browser:<key>` — through one grammar, one proof-before-link gate and
one click behaviour. The authoring and implementation contract is
[docs/reference-standard.md](docs/reference-standard.md) — implement against that document, and
extend the grammar there rather than adding a second one.

A computer's first page (`/d/<daemon>`) is laid out by the app and filled by plugins through five `home.*` places; what each holds, and
the rules for a line in "Needs you", are [docs/home-page.md](docs/home-page.md).

A fenced `fy-render` block renders an illustration inline in an assistant's own chat message (and in one that waits
in that ferret's Queue panel). The chat reads a message as Durian hypermedia
(`HypermediaProse`), and `fy-render` is one of its fences, drawn only where a surface lends the fence
door (`ReferenceSurface.fences`, lent whole by the chat alone; a page, a letter and All queues lend a narrower one,
and the shell's `Markdown` shows a block as code),
and **author code runs in exactly one kind of frame, the interactive shell; the other frame is hash-pinned** — `svg` and
`image` become an `<img>`. `mermaid` and `lottie` are handed as **data** to a trusted library in the **library
shell** (`fy-render-sandbox`): its `script-src` lists nothing but build-time hashes, and those pin only the trusted
bootstrap and library code, so author bytes cannot become code _there_; the parent fetches the one pinned library and
transfers the bytes over a capability port. A compiled Mermaid diagram returns as SVG text and re-enters through the
measured `<img>` sink; Lottie stays live because an animation must. `html` without script is a sanitized static
fragment in a closed shadow root. `html` **with script runs author code** in the other frame, the **interactive
shell** (`fy-render-html`): its policy is `script-src 'unsafe-inline'` with `default-src 'none'` and
`connect-src 'none'`, so **no hash pins it and the author's own script executes** — the owner's stated decision, with
the residual declared, because no browser-only boundary that bounds author JavaScript's CPU and memory survived
measurement, so **handover row 65 stays open**. Both frames are opaque (`sandbox="allow-scripts"`, no
`allow-same-origin`: no app storage, cookies, document or daemon token) and both are denied every ordinary
**subresource**, which is not the same as having no network: self-navigation, prerender and WebRTC egress were
measured from that frame shape and remain a declared residual. What a request from the interactive frame can carry is
the page's own content, the reader's IP address and the values the parent hands it — the theme paint (colours, type,
radii, spacing, the colour scheme) and the fullscreen state — so it is **not** "nothing of the app". The watchdogs bound **wall-clock lifetime only**, never CPU or memory. Chromium evidence is not Safari
evidence, and a real `macos-15` `safaridriver` job is a release gate. The grammar, the measured `<img>` result and
its scope, and the declared gaps are [docs/fy-render.md](docs/fy-render.md). It is
**conversation-only**: a fence opener in any durable file outside the three teaching files fails
`scripts/validate/no-fy-render-in-docs.sh`.

`packages/core/vault` owns a secret store whose contract is **use, never read**: an agent names a secret
and Ferretry runs a command with the value in _that child's_ environment, so the agent never holds a
credential. **Ordinary routes, commands and APIs return no secret value** (the named exceptions: a running ferret’s own renewed MCP token or ChatGPT access token, one owner-chosen port member — a secret marked "In every terminal" that only Terminals is handed — and the owner’s per-act passkey reveal/export; all in docs/secrets.md) — that is enforced by the types, and
adding a getter would delete the feature. The threat model, the `${secret:NAME}` grammar and the
declared GAPs are [docs/secrets.md](docs/secrets.md); read it before describing what this protects
against, because the useful property is narrower than people assume.
A remote MCP server that needs OAuth is signed in to from the PWA with the daemon as the OAuth client,
and its tokens land in that same store: [docs/mcp-oauth.md](docs/mcp-oauth.md).

`packages/plugins/claude-code` and `packages/plugins/codex` locate the harness commands (`claude`, `codex`) through **one** rule an operator can
change: an explicit per-harness path, then declared search directories, then the inherited
environment — the contract is [docs/harness-paths.md](docs/harness-paths.md). It exists because a
daemon started by systemd or launchd inherits a minimal environment, so a harness that works in the
operator's terminal is invisible to their daemon. **In 5.0 the one surface is a file per harness** —
`binary` and `searchPaths` in `config/harness-claude-code.yaml` and `config/harness-codex.yaml`; the 4.x
`harness` block in `config/daemon.json` and the `FY_CLAUDE_BIN` / `FY_CODEX_BIN` / `FY_HARNESS_PATH` variables
are not read by the 5.0 code (the doc below still describes them: a declared doc GAP). **A named path
that resolves to nothing fails loudly and searches no further**, since a silent fallback leaves an
operator believing they configured something they did not. Boot, `fyd --check` and the doctor report
each name the resolved path AND the rule that produced it, and **nothing is ever launched to find
out**. It is discovery only: a start still launches the absolute wrapper the manifest publishes.

`packages/core/gate` also decides **what every caller but the owner may do**, per capability
(the ten: `fleet`, `terminal`, `browser`, `filesystem`, `warden`, `pairing`, `secrets`, `sharing`, `voice`, `device`; `CAPABILITY_NAMES` in
`packages/core/gate/contract/policy.ts`) and per axis (_use_ /
_configure_), and **per device**: a governed device gets the daemon-wide grant AND its own record's, and a
newly paired device holds every capability unless its code was minted `fy pair --limited` (`fleet.use` only). **Only
the host's admin token over loopback is ungoverned** (`arrivedOnHost`): a browser on the host is an ordinary
governed device, because a tunnel or proxy to `127.0.0.1` is indistinguishable from it. "Loopback" means
how the request ARRIVED, decided from the carrier: the relay terminates on the host it serves, so any check
reading a peer address, a `Host` header or a URL would hand a remote phone full control. Every "at the
machine" decision calls `arrivedOnHost`. **A governed device does nothing until it UNLOCKS the machine with a
passkey** (owner decision 2026-10-14; 8 h per device; a per-device setting since owner ruling 2026-12-17: on for a laptop, off for a phone, chosen by whoever mints the pairing code), and while unlocked it may do anything
its grants allow with no further prompt — the unlock is the step-up that guards configure and the
terminal/browser/pairing/secrets uses, unless the owner turns on a per-act step-up. A grant can only
ever narrow what a credential could already do, a device can only pass on what it holds, and an
undetermined document fails closed. The contract, the widen/narrow asymmetry and the declared GAPs are
[docs/grants.md](docs/grants.md).

A browser can also drive **the harness's own sign-in**, and the daemon holds no token while it does: it
launches the runtime's own wrapper with piped stdio and a sanitized environment, publishes a verification
URL — and for Codex a device code — accepts one short-lived authorization code straight into that child's
stdin, and lets the harness write its own credential into its own store. The contract is
[docs/design/harness-login.md](docs/design/harness-login.md). **There is one flow PER HARNESS and no shared
abstraction over them**: Claude prints a URL and reads a pasted code, Codex completes a device grant and has
no return trip, and a single parameterised flow would have needed both as options — a shape that can express
a Codex sign-in waiting for a paste. Whether a login applies
to a CREDENTIAL is decided by where it comes from: a token file or an environment variable means
there is nothing to sign in to, so no control is offered and the surface says where the credential DOES come
from instead. Every route that acts sits on `fleet.configure` behind the same passkey step-up and
**no second gate** — the remote risk is account substitution, not token
theft. `--with-access-token` and `--with-api-key` stay host-and-CLI-only at every layer.

What this machine records about who reached it — pairings, revocations, grant and fleet changes,
terminals opened, secrets used — is [docs/audit.md](docs/audit.md): a bounded `0600` append-only log of
**names and ids only**, read through `GET /v1/audit`, `fy daemon audit` and Settings › ‹machine› › Machine › Security log.

A machine's configuration is **one human-editable YAML file per building block** under
`$FY_HOME/config/` (`host.yaml`, `plugins.yaml`, `gate.yaml`, `runtimes.yaml`, `warden.yaml`, `lessons.yaml`, `writing.yaml`, `voice.yaml`,
`limits.yaml`, `harness-<harness>.yaml` and one file per plugin that has settings; the named folders `logins/`, `profiles/`,
`runtimes/`, `models/`, `mcp/`, `skills/`, `instructions/`, `model-sets/` and the per-harness `claude-code/` and `codex/`
settings and hooks), and **the files are the source of truth** — the app, `fy` and agents are
editors of them. A broken file keeps its **last good version** in effect, an edit that **loosens** spend or
authority is **held until the owner confirms it** (the tighter version stays in effect), a **raw secret in a
file is refused**, and every write edits only the changed keys so comments survive. The old
`fleet/config.yaml` is ignored, never read, converted or refused. The contract is
[docs/config-files.md](docs/config-files.md).

What a person sees and hears on their own device (the look, the voice) can be **asked for by a ferret, never set by one**:
`fy setting set voice.speed slower` sends nothing, the app reads the checked words off the transcript and draws a box with a button, and
the write is the person's press. The contract is [docs/chat-settings.md](docs/chat-settings.md).

**The way past a no** (`fy bypass <code> --why "<one sentence>"`): a `403` a ferret gets from the daemon carries that ready line. It raises one
Request, and Allow runs exactly the refused call, once, as the person who pressed. The dispatcher does it for every door; what each person-only door is
stands in one table (`packages/core/kernel/host/bypass/doors.ts`), and a new one is added there. The contract is [docs/bypass.md](docs/bypass.md).

**Simple mode** (`simple: on` in `config/plugins.yaml`; `fy daemon simple on|off`; Settings › General) turns off every plugin,
built-in ones too, and keeps only the core and a fixed chat set (`chatSet: true` in the manifest; closed by the
`chat-set-closed` check): just a chat. Turning it off is a loosening, held for the owner. The exact lists, where the
passkey UI lives and the declared gaps are [docs/simple-mode.md](docs/simple-mode.md).

**DDD** (`packages/plugins/ddd`) shows which bounded context of a project a task stands in, and puts its border into the plan and the ferret's
start. The project names its contexts in `CONTEXTS.yaml`, which Ferretry only reads. It is told, never a lock, and it **starts off**. It adds all of it
through the general places ([docs/places.md](docs/places.md)), so Board, Agenda and Topics know nothing of it. The contract is [docs/ddd.md](docs/ddd.md).

**Lessons** are rules learned from ferrets ([docs/lessons.md](docs/lessons.md)). The passive switch only
decides whether a ferret is **instructed** to file them (`fy lesson suggest "<rule>" --scope global|repo`);
the daemon attaches the evidence from the session credential, so it cannot be forged. **Accept never
writes**: **Apply** is a separate act — a diff preview with an etag, then a write of exactly that diff into
the fleet's global lessons component (`fleet.configure`) or the project's AGENTS.md/CLAUDE.md
(`filesystem.configure`, passkey step-up from a remote device). A scan shows its estimate and never starts
by itself.

How another device GETS that access is [docs/pairing.md](docs/pairing.md): a two-minute single-use code
redeemed inside a session, which registers a **non-extractable device key** the browser generated; the
daemon keeps only the public half, and the grant ends on revocation or after its idle period unused (30 days unless the owner changed it). **There is no
device bearer value at all** — each session's own transcript is signed by the device key, so nothing on the
wire replays — and the design and its threat model are [docs/design/zero-trust.md](docs/design/zero-trust.md).
A **pairing code is a live credential**, so its QR is generated locally and never by an image service, never announced to a screen
reader, never persisted — except a ≤10 s owner-only (`0600`, in a `0700` directory) redirect file for `fy pair --open`, swept if a crash leaves it — and never screenshotted for real (committed captures use a fixed fake code).
Minting is governed by the `pairing` capability rather than by an admin-token minimum, because a browser is
always a paired device and could otherwise never add a second one.

**Registries** share skills and MCP setups with people who are NOT your devices, and every one is
**signed by the publisher's daemon identity** over RFC 8785 canonical JSON, so the installer's own daemon
checks it whatever carried it. Installing is a trust step: every file and command shown in full, every
`${secret:NAME}` placeholder mapped by the installer to their own secret, and a pin that never
auto-updates. The contract and what is built are [docs/registry.md](docs/registry.md); the approved
design is [docs/design/catalogs.md](docs/design/catalogs.md).

The hosted PWA is a **signed release**: CI signs a list of every file's SHA-256 with an Ed25519 key that
lives only in the protected `pwa-release` environment and in a CI job that installs nothing. The
service worker answers every page load from the installed release, serves only bytes that list names
with the headers compiled into it, and refuses any update it cannot verify from the key compiled into
it. **Nothing it stores is trusted** — any page on the origin can write IndexedDB and Cache Storage, so
it keeps signed bytes and re-checks them on every read. It is **trust on first use**, and a deploy that
ships a new service worker is **not prevented and only occasionally detected**.
The runbook — key custody, rotation, compromise, and exactly what this does not protect — is
[docs/pwa-release-signing.md](docs/pwa-release-signing.md).

The **reader-facing security model** — every layer and what it stops, the threat table (one compromised
machine included), recovery steps and what is not protected — is [docs/security.md](docs/security.md); its long declared
residuals (what a device keeps, an MCP App's trust, the known gaps) are one page per topic in `docs/security/`, listed by a
generated [index](docs/security/index.md) (`bun scripts/validate/security-index.ts --write` after adding a page). It
summarises the contracts above and owns none of them: when one of them moves, correct that page too.

When a setting reaches a running ferret — live, on restart, or only for new ferrets — and how every launch
argv is built (one builder for start, Restart CLI, migrate and revive; a revive never replays):
[docs/launch-settings.md](docs/launch-settings.md).
How a ferret's commands find a project's own tools (its `.envrc`, only with the person's yes, only where nothing asks):
[docs/project-tools.md](docs/project-tools.md).

Ferrets are **limited by default** so the daemon stays reachable: each launches in its own memory-capped
slice sized from what the USER may really spend (not the RAM), with a fixed 4 GiB kept for the daemon, lowest
disk priority, and CPU weights that rank the daemon and voice above the ferrets. Configured in `limits.yaml`
(raising a cap is held for the owner); on macOS only CPU and disk priority are lowered and memory is watched.
What is enforced, the defaults with a worked example and the one optional owner `sudo` step are
[docs/ferret-limits.md](docs/ferret-limits.md).

`packages/plugins/board` also owns the **project board**: one board per project (Unfiled for work outside any git
repository), tasks with nine fixed lanes in five categories, authority from ownership and lineage, staleness, the
GitHub watcher that moves a task when its PR or release does, and the agenda and dependency links between tasks.
The contract, the CLI verbs and the declared gaps are [docs/board.md](docs/board.md). Implement against that document.

**Finished autonomous ferrets are archived (72 hours after they ended; `config/retention.yaml` `kinds.ferret.archiveAfter` changes the age,
`off` stops it; the kernel's one retention runner does it and `fy purge` deletes archived things, [docs/retention.md](docs/retention.md)), and an archived ferret leaves memory** — its record, summary and details leave the registry and the
session store's index and the live list (`GET /v1/ferrets`), while its directory, its documents and every read of it stay
(read by id from disk). A compact **lineage index** (id, parent, mode, state, ended-at, archived; one sqlite file and one
in-memory map) stays authoritative for `mayTouch` / `isAncestorOf`, so a live helper of an archived lead keeps the same
reach; an id it does not know is touched by nobody. **It is also the only archive record** — the archived flag, the purge
tombstone and a small `archive_info` row (when it left, its agent name, its configuration times) in the same transaction;
there is no `archive.json`. The pass picks due ferrets from the index by end time and runs only once
Board and Agenda both say what keeps a ferret live; a write or a pin brings one back. Interactive sessions are never
archived.
The rule, what keeps a session live, the timer and the declared gaps are [docs/session-archive.md](docs/session-archive.md).

**A ferret can carry tags**, short words to find it by and to hold the list to. A tag gives nobody anything, and it remembers who set
it: [docs/ferret-tags.md](docs/ferret-tags.md).

The **MCP server** (`packages/plugins/connector`, `fy mcp-server`) lets an app like Claude reach a machine's ferrets over
MCP, behind an OAuth server the daemon runs and a per-sign-in passkey approval. Its OAuth and `/mcp` routes are
**public-door routes** — served only to a door arrival (its own `127.0.0.1` listener, or the built-in tunnel while no
`publicUrl` is set), never on the API listener, with Gate reading no credential there — and its `/v1/connector` routes
are a person's. The contract, the pages a person sees and what is built so far are
[docs/mcp-connector.md](docs/mcp-connector.md); implement against that document.

## Project record

Mission and phase order: [docs/PROMPT.md](docs/PROMPT.md). Architecture, pairing, and security
design: [docs/design/split-proposal.md](docs/design/split-proposal.md). Feature backlog:
[handover.md](handover.md).
