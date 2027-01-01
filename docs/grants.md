# Capability grants — what a caller who is not on this host may do

Read this before describing what grants protect against, because the useful property is narrower
than the name suggests.

## The one-sentence version

**Only the owner at the machine — `fy` with the host's admin token — is ungoverned. Everything here is about
every other caller**: a paired phone, a browser across the network, a session carried over the relay, and a
browser on the host itself, and a remote MCP connector. For a **paired device**, being governed means needing an unlock **if its own setting says so**: a laptop browser
can do nothing until it unlocks the machine with a passkey, and then may do what the operator granted for the unlock
period, with no further prompt unless the owner asked for one per act; a phone's own screen lock is its check, so the
unlock is off for it by default ([per device](#the-unlock-is-per-device)).

## Why the host command line is exempt

Somebody standing at the machine already _has_ the machine. They can edit
`<FY_HOME>/config/daemon.json`, run `fy` directly, or start any program they like. A permission model
that gated the command line would add friction and no safety — and it would slam the one door a
**lost passkey** or a mis-narrowed device can still be repaired through, which is the whole reason this
feature cannot brick a machine. `fy` authenticates with the admin token, and reading that file already
requires being on the host.

## A worker machine reaches only its own route

A **worker** ([pairing.md](pairing.md#workers-another-machine-that-dials-in)) is a paired record with `platform: "worker"` and every
grant off. Gate answers what it is from `credentials:device` (`DeviceHolderStanding.platform`, required, so a provider cannot
leave a worker looking like a browser by omission) and applies one rule, **before the unlock, the grants and any handler**:

- **A route declares `principal: 'worker'` to admit a worker.** A worker session is admitted ONLY there, and refused on EVERY
  other route — the `unlockExempt` ones (`/v1/unlock`, `/v1/step-up`, `GET /v1/plugins`), the pairing mint (`POST /v1/pair/code`),
  every passkey route and the public reads alike — `403 worker_not_admitted`. A route that declares nothing is not a worker route,
  so a route nobody thought about fails closed.
- **A worker route admits ONLY a worker.** A browser device, the admin token, a ferret, a warden and a connector get
  `403 worker_only` there, and `minimum: 'none'` does not make it public. The route asks no unlock for a worker: a worker holds no
  passkey and could never open one, and no other caller reaches it. An added plugin cannot declare `principal` (as it cannot
  declare `unlockExempt`).
- **It holds for streams.** A re-ask of an open stream runs the same rule, so a worker link ends the moment its record does.
- **Declared gap.** A route with `privilegedOnly` or `minimum: 'admin-token'` answers its own `403 forbidden` to a worker first;
  the outcome is the same refusal, only the code differs. One shipped route declares `principal: 'worker'`: `GET /v1/remotes/link`
  ([remotes.md](remotes.md)). Its accept checks the session proved a device again, so the route does not trust the table above it.

**What a ferret may do on a worker is no grant of this page.** No capability here opens one. The owner says yes for one ferret, one worker and a
time, with a passkey the WORKER checks ([commands on a worker](remotes.md#commands-on-a-worker)), and the worker holds that yes. The daemon's doors around it:
asking, running and reading want `fleet.use` (opening a live terminal: `terminal.use`, a web page: `browser.use`) and act only as the ferret the credential names; answering, ending and writing what a computer
reaches are a person's, and want `fleet.configure` in the device's grants without the daemon's own passkey, since the worker asks for its own. The pane of a live terminal comes in
at a door of its own (`terminal.use`) that knows it by a word counted once, never by who it says it is; watching and typing into it are the
ordinary doors of Terminals.

## A browser on the host is an ordinary device

A **browser is a paired device wherever it runs**, including on the machine itself, and it is **governed like
every other device** (owner decision, 2026-10-13; [design/zero-trust.md](design/zero-trust.md) B4). The reason
is that nothing can tell it apart from a stranger: `ssh -L`, `socat`, `cloudflared`, `tailscale serve` or any
reverse proxy to `127.0.0.1` arrives exactly as a local browser does — a loopback peer, even on a
loopback-only bind. Only the host's admin token proves the owner, because reading it needs this machine's disk.

So a browser on the host confirms the dangerous acts with a passkey, as a phone does, and cannot widen a
grant: that is `fy` at the machine. There is still no password to set and **a fresh install needs no setup,
no questionnaire and no secret** to be useful.

**It is friction, not a boundary, and no comment in this repository may say otherwise.** A person at that
keyboard can open a terminal, read the admin token and do all of it anyway. What the model buys is that every
browser is bounded and deliberate, not that the host is defended against somebody sitting at it.

The answer has two cases:

| caller                                                 | governed?             | person routes?                   |
| ------------------------------------------------------ | --------------------- | -------------------------------- |
| `fy` on the host (admin token, loopback)               | no, always            | yes                              |
| a ferret session (its own `fys_` credential, on host)  | no — not a grant one  | never: `403 owner_only`          |
| the admin token naming a ferret's session (older `fy`) | no, always            | never: `403 owner_only`          |
| a remote MCP connector (delegated, off the host)       | yes, daemon-wide only | yes; never a step-up act         |
| anything else, a browser on the host too               | yes, unconditionally  | yes, a paired device is a person |

`GrantsView` carries `governed` (do the limits apply to me), `hostLocal` (did this request arrive on the
machine) and `steppedUp` (does this device hold a passkey step-up right now). Today `hostLocal` is exactly
`!governed`; the two stay separate fields because they are different questions, and a UI that derived one
from the other would have to be rewritten the day a third caller class appears.

### Writing through a pinned root

A program started with a held root needs that pin's **write authority**. Every program is treated as mutating
unless `permissions.readOnlySpawn` declares the whole program read-only or matches its exact argument shape and
required environment. The shared Git read declarations require `GIT_OPTIONAL_LOCKS=0` and `GIT_NO_LAZY_FETCH=1`;
they admit the declared queries, never `git` as a whole. This is a declaration contract, not an operating-system
sandbox. Missing, malformed or undetermined authority refuses with `PermissionError.code = pin_write_required`.

Git on a READ pin gets further guards, because Git runs programs a repository's own config names. What exactly is
switched off, and what is not:

- **Content filters, by name.** Before the child starts, the kernel lists the repository's config keys with a separate
  `git config --list --includes --name-only -z` (which runs nothing; include files and `config.worktree` are listed too;
  `-z` makes the listing NUL-separated, so a name holding a newline or any line terminator cannot split or hide a key),
  and switches every `filter.<name>.clean`/`smudge`/`process` driver it finds off on the command line
  (`-c filter.<name>.clean=` …, `required=false`). Git splits `-c key=value` at the FIRST `=`, so a name is only
  switched off when the WHOLE key is `filter.[A-Za-z0-9_.-]+.[A-Za-z0-9-]+`. The listing is judged by one total function
  with no skip branch: **every listed key that begins `filter.` (any case, any Unicode folding) and is not fully that
  shape refuses the call** (an empty name, an `=`, a space, a quote, a tab, a line terminator such as U+2028/U+2029,
  a control byte, non-ASCII), as does an empty key, a listing that is not well-formed UTF-8 or does not end in its last
  NUL, and a listing that fails, times out or is cut off. A property test over generated hostile names pins this.
- **Submodules never recurse.** A populated submodule's own config names drivers the superproject's listing never saw,
  and `-c` overrides do not name them. So every shipped read shape that can recurse (`status`, and relocate's
  worktree `diff`) carries `--ignore-submodules=all`; a shape with any other value is not in the exact list and
  refuses. A guard test pins that every `status`/`diff` shape in `WORKTREE_GIT_READS` and `MOVE_SOURCE_GIT_READS` carries
  it. The cost is that submodule state is not reported; the worktree gateway already refuses a populated gitlink, and
  relocate refuses any non-regular-file mode, so no shipped caller loses an answer it had.
- **Same view of config, by construction.** The listing runs with the exact global options, environment and cwd of the
  real call, so it sees the same system, global, repository, include, `config.worktree` and (for a linked checkout) common-dir
  config. `GIT_CONFIG_COUNT`/`GIT_CONFIG_PARAMETERS` and every other `GIT_*` name outside the exact allowlist are refused,
  so an environment cannot name a driver either. The `-c` list (`core.fsmonitor`, `core.hooksPath`, `diff.external`,
  `core.pager`, …) outranks every file, and `safe.bareRepository=explicit` keeps a bare-repository-shaped folder inside
  the pin from being discovered by search.
- **A long-lived `start` of Git on a read pin always refuses** (no shipped caller uses one).
- **`--git-dir` outside the pin** is admitted only as the exact `gitMetadata` pair of two live pins the SAME plugin holds:
  the git directory itself and the common directory its `commondir` names, each checked at admission by real path and
  device:inode. A linked checkout on a read-only imports root reads through that pair.

Not switched off, and said so: `diff.<name>.textconv` and `diff.<name>.command` (covered by the exact argv shapes,
`--no-textconv`/`--no-ext-diff`, not by this preflight); `pager.<command>` (a pager only starts when stdout is a
terminal, and the spawned child's stdout is always a pipe); repo-local `trace2.*` targets (Git reads those from system and
global config only). Declared GAPs: the listing-to-start window is not atomic against a concurrent writer of the same
folder, and `config --file` can read a file outside the pin (a read, never a write).

Person file-browser pins enforce the whole state-home fence on every open and probe, including declared and
departed private identities. A paired device can no longer read private state through a person pin, even after a
private session is moved into its work folder. The existing `fence: 'none'` spelling preserves only ordinary public
hardlinks; it does not disable this fence. Normal project files, diffs, workspaces and explicitly scoped session
media/attachments remain available through their declared roots. See [the precise openings and limits](design/kernel-fence.md).

**The fence fails closed where folder inode numbers are not persistent.** It pins a folder by device and inode. An
overlay filesystem whose layers are on different filesystems with `xino` off gives a folder the overlay's own device and
an inode number the kernel makes up, and gives the folder a new number when it drops and reloads it, so a pin can stop
naming the folder and a bind mount of it is served. At boot the daemon checks the folders it pins (the home, its `state`
and `config`, and every `-before-` folder): when one is on an overlay (`statfs`) and answers a different device from a
regular file inside it, or the check cannot prove otherwise, the fence refuses any walk through a folder of that
overlay. Every folder grant and file read **outside the home** that walks through a folder of that overlay (judged at every folder at or below the root's base) is refused as fenced; a workspace on another disk, including the disk under the overlay's upper layer, keeps working; the daemon's own
internal roots inside the home keep working; a disk with persistent inode numbers (`xino=on`, one filesystem, any other
filesystem) is never closed. The daemon starts, `fyd --check` prints a `fence` line starting with `!` and exits 1, and
Settings › doctor shows one `kernel` fail line. The fix is to mount the overlay with `xino=on` or to set `FY_HOME` to a
folder on another filesystem. The residuals are declared in [the kernel fence design](design/kernel-fence.md#folders-that-change-their-inode-number)
and listed in [known gaps](security/known-gaps.md).

Departed history has an integrity-checked checkpoint (`state/kernel/fence-departed.json`) and identity-bucket
shards (`state/kernel/fence-departed/<device>-<inode-divided-by-64>.json`). Each shard has a SHA-256 checksum over
its identities, relative paths and removal overrides. A malformed shard or checksum mismatch refuses
only the 64 identities it could contain, regardless of birth time; other buckets remain available. A directory
under refusal also keeps its descendants private. The damaged shard is preserved until repaired.
Unrelated filenames, noncanonical filenames and subdirectories are ignored. A directory occupying a canonical
shard filename refuses that bucket. Shard I/O errors (including descriptor exhaustion and access errors) fail the
current look closed and retry on the next look; they never become cached corruption. Private objects observed
during a failed look or in a corrupt bucket are preserved in checksummed `<device>-<bucket>.seen-<epoch>.json`
side shards and unioned on load. Each store epoch writes at most one side file per observed bucket, with at most
64 rows; repeated refusals with unchanged sightings add no files or writes. New sightings replace that file with
the conservative union, preserving unknown birth times on conflicts. A successful complete load folds each healthy
bucket's side files into its main shard, flushes the union, then deletes the folded sides. Corrupt buckets keep
their sides. Keep these side shards during repair: restoring an original shard must not discard later observations.
The checkpoint's SHA-256 checksum covers its identities, relative paths and legacy device refusals. A missing or
incorrect checksum (including an older unchecked checkpoint), unreadable checkpoint or shard I/O error
fails closed more widely: **all fenced file reads, including ordinary public work/project files and private
openings, are refused**. State-port reads that do not use the file fence remain available. The error names the
checkpoint, this consequence and the remedy, without echoing its contents.
For `EACCES`, first check ownership and permissions of `state/kernel` and its ledger files; a permissions error
alone does not prove corruption and is retried.

Immediately before saving new observations, the store writes and flushes `state/kernel/fence-departed.dirty`
(`0600` in the `0700` kernel folder): `{ unnamed, places, checksum }`, every entry the save must not lose,
written to a temp file, flushed and renamed. It removes and flushes that marker only after the entire pending union is
durable, including side additions when existing history could not be loaded. Successful ordinary looks and clean
restarts leave no marker. A failed write retains all pending observations and the loaded history in memory,
continues refusing fenced reads, and retries their union when storage recovers.
Removal proofs and path-only updates to an already held identity do not arm the marker. Normal daemon shutdown
waits for in-flight private looks and saves before releasing the home lock, also when it is asked for while the daemon is still starting; after that no save begins. A marker lookup error is treated as a
damaged marker until the next start: new sightings still go into bounded side files; exclusive marker creation never
replaces an existing marker, and successful side writes cannot clear the startup refusal. Before it keeps anything, that
start writes its limit to `state/kernel/fence-departed.limit.txt`, and a marker it creates says that entries may be missing.

**A marker present at startup is a save that a crash, a hard stop or a power loss cut off, and that start finishes it.**
The entries it names join what the first look finds; the marker goes only once all of them are durable, so a crash
during the recovery is recovered the same way. The log says so in one line. A recovered entry adds to the list; it never
replaces a stricter one. What each marker allows:

| Marker                                                              | At start                                                                                            |
| ------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Names its entries, checksum holds                                   | Its entries are saved again; none is lost                                                           |
| Names none (`{"format":1}`: an older build), or says one is missing | The list is rebuilt from the private files on disk; the log names the limit below                   |
| Damaged, empty, or cannot be read                                   | **All fenced file reads, including public work/project files and private openings, remain refused** |

The limit of a marker that names none: a private file first seen in that very save **and** moved out of its place
before the start is not known to be private. Delete such a file or move it back. The limit is also
written to `state/kernel/fence-departed.limit.txt` before the marker goes, for a person; nothing reads it. A crash before the marker itself is
renamed loses only what that look had seen, and no fenced read was answered from it.

For a damaged marker, restart once (a passing read error ends there). If the refusal stays, the error names the marker
and these steps:

1. Stop the daemon and preserve the ledger, shards, side files and dirty marker.
2. Quarantine **all** old served trees, including external work/project roots,
   and establish a clean state home; do not expose those trees again without recovering their private identities.
   This is the available recovery path: there is no tool to reconstruct every lost identity. A backup alone cannot
   recover sightings made after that backup, and a declaration scan cannot find moved files.
3. Only after completing that quarantine, remove `state/kernel/fence-departed.dirty`, then restart.

For damaged checkpoint/shard bytes (not an unfinished save), stop the daemon and restore the checkpoint
**and its shards together from a trusted backup**, preserving
`0600` files in `0700` directories, preserving any later `.seen-<id>.json` side shards, then restart.
Restore a damaged shard from that same consistent history, keeping those side shards. Do not
delete or replace history with an empty ledger to clear the error: moved private files may still be in public
folders. Without a trusted backup, keep those roots unavailable until the owner has recovered the history or
quarantined the old served trees and established a clean state home.

Known gaps: if a total write fault prevents even writing or flushing the dirty marker, the store reports that
unsaved sightings survive only in memory and refuses fenced reads. Restore storage before restarting so that
process can save its retained union. A restart after such a total write fault can lose unsaved sightings, like a
file moved before it was ever observed. Real retained identities and repeated distinct fault epochs can still grow
history; side files are bounded per bucket per epoch and compacted after a healthy complete load, not globally capped.

An otherwise read-only root needs two independent permissions for an explicit `pin({ write: true })`:
the plugin's `permissions.writePins` declaration must name the root and capability, and Gate's
`Admission.judgeRootWrite` must confirm the **current caller's** configure grant for that capability.
The declaration only permits asking; it never upgrades a use-only device. Projects' folder creation and clone
pins act under `filesystem.configure`; Relocate's target checkout pins act under `fleet.configure`.
The route still performs its usual confirmation; this extra check rechecks current grants and unlock without
spending a second confirmation. It is repeated when the write pin is used, so retaining an owner's pin cannot
lend that authority to a later read-only caller.

An authenticated ungoverned host caller with request governance is allowed. Even loopback is refused when its
standing has no governance. A use-only device, missing standing, an unbound or throwing
judge, or undetermined live grants is refused. A job has no request standing and cannot acquire an explicit write
pin. `HeldRoot.withWritePin` makes the same explicit request for a scoped token on the descriptor already held:
it verifies the original folder's identity, retains that descriptor through the operation, and revokes the token
when the operation ends. A changed folder or replacement link observed at the write-pin check is refused before
a write starts. The descriptor fixes identity; it cannot prevent a concurrent process moving that same folder later.

### A remote MCP connector acts through Gate

`kernel.delegate.call({ grant }, …)` stamps a `delegated` arrival for the connector principal. This arrival is
**REMOTE, never loopback**, even though dispatch happens inside the daemon process. No peer address, `Host`
header or URL check can make it local or privileged. It authenticates from the kernel's arrival, never from a
forwarded admin token, device credential or session header. Its actor is `connector:<grant>`; audit records say
`connector` with `detail.grant`, never “this computer”.

The grant id is **plugin-asserted attribution**: the kernel checks its shape, not its liveness. Before every
delegated call, the connector plugin must check that the connector is enabled and that its token and grant are
live, unrevoked and bound to the current issuer. Gate independently enforces the machine's grants.

The connector has no device, unlock or passkey proof. Gate reads the **daemon-wide grants only** on every call;
there is no device grant to intersect. It may reach `caller: 'person'` routes because the owner approved that
connector, but every explicit step-up act is refused (`403 grant_step_up_required`), and fresh or stored proof
claims always fail. Every delegated route requires `fleet.use`, including reads with no declared capability.
Only `POST /v1/restarts` and `POST /v1/ferrets` waive their ordinary device confirmation; both still require
`fleet.configure` and `fleet.use`. Every other fleet configure route and other capabilities' step-up demands
still refuse it. Undetermined grants refuse it too.

For as long as its grant lives, a connector can work with every phone locked and nobody home. Approval is the
point where the person is in the loop: it requires `pairing.configure` and a passkey proved fresh for
`approve-connector`. A `fleet:write` grant reaches start and send, whose ferrets run commands on the host as
the owner, so that approval is in effect code execution as the owner; use a read-only connection where possible.

This is a fixed, allow-listed kernel port, available only to plugin `connector` with `permissions.delegate`.
The delegate list is the fence: the kernel's twelve `DELEGATE_ROUTES` keys are the exact MCP parity surface,
including its approved person routes. A plugin may declare a subset, never any other route. Every declared key
must name an existing route at build and boot; dispatch enforces both lists against the matched route template.
Only `x-fy-request-id` crosses into the request. Handlers, Gate, audits and journals are the real route path;
the response passes its normal final check and the kernel asks Gate to mask the host admin and warden token
literals before returning text. The connector never receives those credentials.

### Turning the connector on or off

`PUT /v1/connector` is `pairing.configure`, a person's, and writes ONLY `enabled` in `config/connector.yaml`. Switching
the connector ON, naming a redirect URI that was not allowed before, or changing its published address each LOOSEN
who can reach this machine, so a file edit that does any of them (an agent's `fy config write`, a hand edit) is held
for the owner like every loosening ([config-files.md](config-files.md)); the tighter version stays in effect. The owner's
switch applies at once (the app's passkey, or the host's own admin token). Turning it ON reaches nothing by itself:
every sign-in still needs its own `approve-connector` passkey (above), and the connector holds no device, so it can
never switch itself on or off.

### A ferret session's own credential is not a device

A ferret pane's `FY_SESSION_TOKEN` (`Authorization: Bearer fys_…`) is a bearer class of its own, `session`
([agent-tools.md](agent-tools.md#the-ferret-session-credential)). It is not a grant holder: grants stay
about remote devices, and a session credential never goes through `decideCapability` — it is looked up only
for a request on this machine's privileged loopback carrier, so it is ungoverned like `fy` at the machine.
Its policy is the route's own `caller` declaration instead, a fixed table rather than an operator's answer:

- a `caller: 'person'` route — pairing, devices, passkeys, the step-up and unlock, grants, the security
  settings and the tunnel switch among them, and revoking a session's credential — refuses it with `403 owner_only` before the handler runs or
  the body is read, as it refuses the admin token naming a ferret's session and a warden;
- a `caller: 'any'` route serves it as its own session, never as the owner, and every session it starts is
  its own child (`parent_mismatch` for any other parent).

Neither half can widen anything: the `caller` rule is asked after authentication and only ever refuses, and
every grant question below still applies to every caller it applied to before.

## "Loopback" means how the request arrived

This is the single detail that decides whether the design is sound rather than a hole.

The relay **terminates on the host it serves**. A check that read a peer address, a `Host` header or
a URL containing `127.0.0.1` would see loopback for a phone on the other side of the world and hand
it the machine.

`ApiRequest.arrival` is therefore **kernel-stamped**:

- `local` comes only from the kernel's own local listener. Only this arrival carrying the admin credential
  satisfies `arrivedOnHost`.
- `carried` is a sealed session over direct, relay, tunnel or WebRTC. Every such arrival is remote, even when
  a tunnel's `cloudflared` reaches this host through a loopback peer. A device's authority is governed by the
  daemon-wide grants and its device grants; presenting an admin token off the host is governed too.
- `delegated` comes only from the connector's allow-listed kernel port. It is remote and unprivileged;
  the connector principal is governed by daemon-wide grants only, with no device or unlock, as above. It is
  looked up in the ordinary API route table ALONE (never a door's), and only for a template its plugin declared.
- `door` comes only from a public door: the connector's own `127.0.0.1` listener or a tunnel listener that
  serves doors. It is remote and unprivileged, and Gate parses no credential on it (see "Public connector
  arrivals" below). It reaches only door routes; it is never looked up in the API route table.

Nothing re-derives this from a peer address, a `Host` header or a URL, and no header can move it.
Gate's admission tests and the kernel's delegated-dispatch integration tests pin these rules.

**A loopback peer is not proof of the owner.** A remote caller forwarded through a locally bound proxy
(`tailscale serve`, `cloudflared`, `ssh -L`) arrives from a loopback peer too, so every owner rule — widening
(`hostLocal`), whether a caller is governed, and the owner's passkey recovery — reads `arrivedOnHost` in
`packages/core/kernel/contract/http.ts` instead of checking a peer address. It admits **only the host's admin
token through a `local` arrival**: reading that token already needs this machine's disk, so nobody can present it who did not
already have the machine.

The local arrival's `privileged` proof is about the **place**, never the owner: it admits only `privilegedOnly` routes
— a local terminal attach — through `arrivedPrivileged`, and grants nothing.

### Public connector arrivals

In 5.0 the kernel stamps `ApiRequest.arrival`. A public HTTP arrival is
`{ kind: 'door', door: 'own', plugin: 'connector' }` on the connector's own listener,
or `{ kind: 'door', door: 'tunnel' }` on a tunnel listener that explicitly serves public doors.
**Both are REMOTE, never loopback, and never privileged.** No peer address, `Host`, URL,
forwarded header or bearer changes that classification. The surface's `peer` supplies only
`clientAddress` for rate limiting; it supplies no authority.

Gate parses **no credential** on either door: an admin token, warden token, ferret bearer,
device credential or connector bearer in `Authorization` never establishes a Gate principal,
an owner exemption, a device unlock or a passkey proof. The public handler receives no Gate
standing. It may read its own protocol's bearer; that does not authenticate the arrival to Gate.

Only `connector` may declare `door: 'public'` routes, and those routes must ask for
`minimum: 'none'`, `caller: 'any'`, no capability, no grant consultation, no warden remedy
and no privileged arrival. Its own listener also requires `permissions.publicDoor: true`
and binds only `127.0.0.1`. It serves only that plugin's public routes; the opted-in tunnel
serves only allow-listed public routes. A door reaches no ordinary daemon route, including
`/v1/*`, `/healthz` and `/metrics`; unknown paths and wrong methods answer 404, never a 405
method map. On the API listener and in direct, relay, tunnel or WebRTC sessions, public
paths behave like ordinary unknown paths: admission runs first, then an admitted caller
receives 404. An unauthenticated caller cannot discover public path claims from a different refusal.
Availability is checked on every request; unavailable, stopped or unbuilt public routes answer 404.

Public descriptors must declare canonical literal paths: parameters, catch-alls, encoded
aliases, dot segments and trailing slashes are refused. Daemon API and liveness namespaces
(`v1`, `api`, `health`, `healthz`, `metrics`, `live`, `livez`, `ready`, `readyz`, `liveness`,
`readiness`) are reserved, including their descendants. Both listeners enforce exact methods
and literal paths before URL normalization. Public descriptors are excluded from the API
inventory and its bus projection; they give a device no additional discovery or event access.

Both public listeners cap request bodies at **1 MiB**, enough for MCP JSON and smaller OAuth
forms and registration bodies. A route may apply a tighter bound (registration uses 8 KiB).
Closing the own listener waits for shutdown before its port can be reopened. If binding the
own address fails, no public listener is opened there: the connector cannot serve that address
until the port is available and the listener opens successfully; it never falls back to the API listener.

The public arrival grants no fleet authority. A connector's later tool action needs a
separate governed admission through the daemon's route dispatcher; receiving an OAuth or
MCP request at a public door never grants access to `/v1/*`.

## Ten capabilities, two axes

| capability   | what it covers                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `fleet`      | the machine, its credentials, components, profiles and runtimes, and the proposals that change them; and every ferret write: **use** sends, stops, resumes, renames, signals and pins, **configure** starts, forks, moves, hands over, revokes and restarts ([the ferret writes](#the-ferret-writes-are-fleet-c58-sec3))                                                                                                                                                                                                                           |
| `terminal`   | opening, writing to and streaming session terminals, and typing into a session's own pane (Console)                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `browser`    | the human login window and per-session browser control                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `filesystem` | reading session working trees, registering projects, and the browser file tools (upload / download / pdf) on the host                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `warden`     | supervision status, sweeps and the warden configuration                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `pairing`    | pairing codes, the paired devices and their grants, and other devices' push enrolments                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `secrets`    | running a command with a stored secret in its environment, listing, setting and deleting secrets                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `sharing`    | making catalogs of skills and MCP setups, freezing items into them, listing one item in many catalogs, choosing the default catalog, one-tap Add into it and its Undo, seeing what changed between versions, publishing a new version of an item, making a kept version current and retiring one, and exporting a signed file ([registry.md](registry.md#the-publisher-side)); a ferret reads only the current version of an item, older versions and their changes are the owner's; no new passkey act                                            |
| `voice`      | the machine speech engine: reading what is installed (**use**), and installing or removing it, a download of about 700 MB onto this machine's disk (**configure**) — `GET`/`POST`/`DELETE /v1/voice/engine`, and the same three acts for the reply voice (Kokoro, about 164 MB) on `/v1/voice/reply-voice`; and streaming the microphone to it (**use**) — `GET /v1/voice/stream`, person-only like the rest (owner decision O3; [voice.md](voice.md))                                                                                             |
| `device`     | a worker's phone screens (a phone a worker machine offers, [design](https://ferretry-surfaces.pages.dev/devices/)): seeing a phone screen and driving it with touch and keys (**use**), and managing the phones a worker offers (**configure**). A phone holds whatever apps are signed in on it, so **use** asks the unlock like `terminal` and `browser`. **Off for a `fy pair --limited` device** (it keeps `fleet.use` only); on for a full device. The routes are `/v1/devices/*` ([remotes.md](remotes.md#phone-screens-the-devices-plugin)) |

**Leaving a ferret alone is `warden.configure`.** `POST /v1/warden/leave` keeps the Warden off one flagged
or cleared ferret for an hour, four, or until its status changes ([config-files.md](config-files.md#the-warden)).
It is not an investigation request (`warden.use`): it switches supervision of that ferret off for a while,
which is how the Warden behaves on this host — so a governed device steps up for it, and a remote warden,
which can never step up, can never quiet its own supervision or anyone else's.

**A ferret reads only its own lineage of the Warden, and never a Warden report.** The owner and an enrolled device read
the whole fleet. A ferret caller (itself and its helpers, Ferrets' `mayTouch`) reads, on `GET /v1/warden/status`,
`verdicts`, `agenda` and `POST /v1/warden/run`, its own lineage's rows and plain states, and nothing about another
lineage: no identity, no figure, no activity. One projection (`ferretWardenView`, `warden/daemon/lib/ferret-view.ts`)
builds that answer at the route spine from an allowlist, so a field added to the owner's view later is absent for a
ferret until it is listed. Lists are narrowed to the lineage **before** their newest-N cut, so another lineage's records
cannot evict the caller's own. The ferret's status carries no spend, savings, history, fingerprint, spawn time or
failover strikes; a Warden's id appears only while it investigates the caller's own, otherwise a plain `wardenRunning`
boolean. The owner's static settings (`GET /v1/warden/config`, the `config` block) are readable.
**A ferret's answers do not change because of another lineage's data** — a status code, a banner, a degraded state or a
timestamp included.

**No model-written word reaches a ferret.** A Warden report is an LLM's text, and proving whose subject each sentence of
it is about cannot be done reliably, so a ferret receives none of it in any form:

- `GET /v1/warden/report` is **404** for every ferret credential (fleet or assigned report, its own included, or one
  that does not exist), before any file is opened, with one plain sentence: the Warden's reports are for the owner and
  its own verdicts are at `GET /v1/warden/verdicts`. The status carries no `lastReport` head. **This narrows v4**, where
  `GET /v1/warden/report` was `caller: any` and served a ferret any report (4.291.9).
- A verdict row, a completed investigation's verdict, an action (nudge, stop, move, bless; held, done or failed) and an
  agenda escalation carry **only** the target id (in the caller's lineage), a validated classification (the anomaly kind,
  the verdict kind, the act and its outcome) and times. Every free-text field a model wrote — name, label, reason,
  recommendation and its reason, why, context, remedy, an action's detail — is dropped and replaced by the one fixed
  sentence for that classification (`warden/daemon/lib/ferret-sentences.ts`, a total table, so a new class without a
  sentence does not compile). A blessing carries its kinds, who gave it and when it ends, and nothing a model wrote.
- What the Warden **types into a ferret's own session** after an investigation's verdict (the nudge, the stop reason,
  the resume or restart turn) is that same fixed sentence, not the investigator's reason. The owner's actions list keeps
  the investigator's own words.
- **Jev's words, honestly.** What Jev types into a ferret (its nudge, the stop reason, the resume or restart turn) is
  **static text**, not model prose: a nudge is one of a fixed library (`NUDGE_MESSAGES`) Jev only chooses among, and the
  reason is a leaf sentence of the decision tree (`jev-tree.ts`); a check's `why` is an enum. A committed test
  (`warden/tests/unit/sweep-jev-ferret-text.test.ts`) feeds Jev a flag whose detail names a peer and the state it ended in
  and shows that neither the peer, the state nor any of the detector's words reach a ferret's view or any text typed into
  its session, for a nudge, a stop, a restart and a resume. What **does** enter Jev's _input_ is the detector's sentence
  (the flag's detail, which for `peer_wait_unanswerable` names another session); that is a declared fact about the
  daemon's own prompt, not a ferret-visible one. A **failover** types no text (it names a login), so it has no sentence to
  carry; it is not run by that test.
- **A flag's detail is the owner's.** The detector writes a flag's `detail` as a sentence about the flag and some name
  ANOTHER session (`peer_wait_unanswerable` the peer and its state; the stuck inbox and input kinds who sent; an orphaned
  task the task and its ferret). A ferret reads, in `status` and `run`, the one fixed sentence for the flag's kind
  instead. The owner and a device keep the detail.
- A report is read for a ferret only to find which of the caller's own ferrets a row is about: a fleet report contributes
  the rows whose target is in the lineage, a report whose file name puts it outside the lineage is not opened, and one
  that cannot be read and is not named for the lineage is simply not the ferret's. A **non-empty report named for the
  lineage that does not parse reads as an `unknown` row** for the lineage's ferret (the file name still says whose it is;
  nothing of its text is shown); an **empty or unreadable** one named for the lineage still fails `verdicts` and darkens
  the agenda, as it does for the owner. **A line that looks like a heading** (`###`, `#`, an indented one) **inside a
  fleet-report section the parser did not split on makes that section's row `unknown`** for a ferret, never a value taken
  from the text after the line, so a foreign section's words cannot relabel a ferret's own row. The owner's read keeps the
  parser's reading.
- **`lastSweepAt` is the lineage's.** Each sweep records the instant it scanned each ferret (`scanned`, `warden/daemon/lib/scanned.ts`);
  a ferret is shown the newest such instant among its own lineage, and none when no sweep ever scanned it. The agenda's
  `no-sweep`, `clean-sweep` and overdue states for a ferret are computed from that, so a sweep that scanned nobody of its
  own cannot change them. `nextSweepAt` is the fixed periodic schedule and is shown as is.
- The agenda's "could not be read" banner is computed from the ferret's own reports only, and its "all accounts
  exhausted" state carries no timestamp (that instant belongs to whichever lineage's investigation failed). On a ferret's
  view the strip reads "no flags for your work", not the owner's "no Warden flags".

The owner and a device keep today's semantics byte for byte, an unreadable report included.

**The Warden's notices on an Asks board are projected the same way for a ferret.** A Warden notice keeps the
investigator's reason, context and remedy on the board it was raised on, and the per-ferret board reads
(`GET /v1/ferrets/:ferretId/agenda`, `…/agenda/:id`, `…/versions`, `…/versions/:version`, `…/conversation`, and the board a
write answers with) are `caller: any`. **Who may read a board in general is unchanged** (v4 parity; that is Asks'
authorization, not this rule). For a FERRET caller only, every Warden ask is read through one projection
(`asks/daemon/lib/routes/visibility.ts`, used by every one of those routes), over the rows of `asks.sqlite`. An ask is on a
ferret's board when it was raised by that ferret or is `about` it; anything else is **not there** for a ferret caller. An ask
is the Warden's when its raiser is `warden` or it was raised by a ferret the Warden started. For a ferret in the target's
lineage (`reach.mayTouch`) such an ask reads as three fixed sentences (subject, why, how to resolve — `FERRET_NOTICE_SENTENCES`),
with its identity, kind and times, and **no** source reference, context, recommendation, note, answer or conversation; for every
other ferret the ask, its versions, one version and its conversation answer **exactly as an id that was never raised** does:
the same status, the same body (the id echoed back aside) and the same headers, so a ferret cannot tell an omitted Warden ask
from a number nobody used. An ask the Warden did not raise is unchanged for everyone, and the owner and a device read every ask
whole. A ferret's board `updatedAt` is the store's version of its board.
**Declared residual:** ids are machine-wide and sequential, so a ferret reading its board can see that an ask number is missing
(A1, A3) where another ferret's ask is not on it; it can never see that ask's source, target, words, cost or time.
Declared limit: the sentences are Asks' own copy of the Warden's no-class wording (a core package cannot import the plugin),
held equal to it by a committed test.

**Work search reads through the same projection.** `GET /v1/search` and the `search_work` tool pass the calling ferret to Asks' own
search ([work-search.md](work-search.md)), which applies the visibility and the projection BEFORE it matches, counts, ranks or quotes
a word: a ferret finds an ask only on a board it may read, reads a Warden notice it may know of as the three sentences (the
investigator's words find nothing), and for every other Warden ask the answer, its count and its continuation are those of a word
nobody wrote. The owner and a device read every ask whole. The related check offers a ferret only the asks it reads whole.

**Updating the daemon is `fleet`.** Reading `GET /v1/daemon/update` is `use`; starting an update and
changing automatic install are `configure`, and a governed device also gives a passkey step-up for that
act alone (turning automatic install off never needs one). See [updating.md](updating.md).

**A lead's table of its sub-ferrets is `fleet.use`.** `GET /v1/ferrets/:ferretId/subtree` (`fy status --subtree`,
[pack-mode.md](pack-mode.md#checking-on-your-sub-ferrets)) reads the sessions registry, the board's tasks and PR
cache and each descendant's outbox, so a remote caller whose `fleet.use` is narrowed is refused with
`grant_not_granted` before anything is read. It surfaces task notes, PR state and messages for a whole subtree in one
answer rather than one session's own record. Its excerpts pass the same fail-closed secret redactor as an operator transcript read (before the cut to one line; `[excerpt withheld]` if it cannot run), and its per-table outbox work is bounded ([pack-mode.md](pack-mode.md)).
It writes nothing and takes no lineage from the request: the descendants are the registry's `parent` links.
Updating an agent CLI is the same act and the same gate: `GET /v1/harnesses/update` is `use`, `POST
/v1/harnesses/update` is `configure` plus the step-up, and a ferret may never start one.

**Reading a ferret's record is `fleet.use`.** A ferret record is more than a name: it carries the folder it works in,
the login it runs on, where its transcript lives (with the daemon's attribution token) and the harness's own conversation
id. So `GET /v1/ferrets`, `GET /v1/ferrets/:ferretId`, `GET /v1/ferrets/by-request/:requestId`,
`GET /v1/archived-sessions`, `GET /v1/archived-ferrets`, `GET /v1/ferrets/:ferretId/pins`, `GET /v1/restarts`,
`GET /v1/ferrets/:ferretId/handover`, `GET /v1/ferrets/:ferretId/relaunch-settings` and the `GET /v1/events` journal
stream all ask `fleet.use`. So does what a ferret SAID, was SENT, ASKED or REPORTED: `GET /v1/ferrets/:ferretId/logs`,
`/log-page`, `/conversation-search`, `/messages` (its transcript), `/transcript-images/:handle`, `/question` (the pending
question), `/sends`, `/sends/:sendId`, `/queue`, `/handoffs/:name`, `/attachments/:attachmentId` and `/result` (what a
finished ferret reported), and `GET /v1/lessons/directory`, which names every ferret's id, name and folder. A remote caller whose `fleet.use` is narrowed is refused (a device: 403
`grant_device_not_granted`) before anything is read. (4.x left every one of them that it had ungoverned, and this page said so; a device the owner had
narrowed off fleet use still read the whole fleet.) The gate is the **device's** only: a ferret's own credential is never
grant-governed (`presentation.local`) and the host's admin token over loopback is ungoverned, so the owner's `fy` and
the app of a device holding `fleet.use` (every default device, and a `--limited` one) read exactly what they did.
**Changing a ferret's pin board is `fleet.use` too (c58-sec2).** `POST /v1/ferrets/:ferretId/pins` is the one route that
adds, edits and removes a note or message pin (the body's `action`; there is no PATCH or DELETE), so it asks the same
`fleet.use` as the read: a device narrowed off fleet use is refused (`403 grant_device_not_granted`) before the body is read
and could otherwise have rewritten notes it is not allowed to see. It is `use`, not `configure`: a note pin changes no host
behaviour, and `configure` would put the passkey step-up on the app's ordinary pin button. Admission is unchanged for a
ferret's own credential and for the owner over loopback. The owner's sidebar pin (`…/pin`, `…/unpin`, below) asks `fleet.use` too.
This list is what that change touched and no more: it says nothing about any other route that names a ferret (the
asks and agenda reads, `/v1/gc`, the skills inventory, `/v1/projects`, `/v1/renders`), which are
neither opened nor closed by it.
**Declared GAP — what an agent reads of ANOTHER ferret is 4.x's and is not fenced here.** A ferret calling these routes
gets the full record, archive, pin board, journal, transcript, question and result of an unrelated ferret, as 4.x gave it: `fy ps -a`, `fy status <id>`,
`fy wait <peer>` and `fy ask` rely on it to resolve and address peers and other projects' leads (`fy send` resolves a
callsign inside the daemon and does not call these routes). Only the move reads (`handover`, `relaunch-settings`),
the subtree and the live/transcript follow keep a ferret to itself and its helpers. Fencing the rest by lineage, or
projecting an unrelated ferret to its name and state, is an owner decision.

**Opening a link on this computer is local-only.** `POST /v1/system/open-url` hands one http(s) address to the
operating system's own opener (macOS `open`, `xdg-open`, the Windows URL handler), so a router such as Finicky
picks the browser. It is `privilegedOnly`, decided from the carrier like `/attach`: a relayed, tunnelled or
WebRTC caller gets `403` before the handler runs, whatever it holds. The address is one argv element, never a
shell string; credentials and every non-http(s) scheme are refused; ten openings per ten seconds. The security
log records `link.opened` with the host only, never the path or query.

**The Console is a terminal.** `POST /v1/ferrets/:ferretId/console/input` types into the agent's own
Claude / Codex pane and is declared `terminal` / `use` like every terminal route, so it is governed
identically: ungoverned from loopback; for a paired device, a browser across the network or a relayed session,
the `terminal` grant plus a current step-up, which the unlock holds by default; an undetermined grant
document refuses. It is not `/attach`: that route is `privilegedOnly` because it hands back a host tmux
address, while the Console's answer is a byte count. The pane it writes to is the one the attach proof
names — the session's single registration, matched on pane id, pid and process start — never a session
name. The security log records each write as `terminal.input` on the session (`detail.mode: 'console'`),
folded per window, and never what was typed.

**So is answering a permission prompt.** `POST /v1/ferrets/:ferretId/permission` answers the harness's
tool-permission prompt with one key into the same proved pane, so it is declared `terminal` / `use` and
governed exactly as the Console is — a relayed answer is a remote one. It is audited as `terminal.input`
with `detail.mode: 'permission'`, never with the choice. How the prompt is read and why the answer is a
single key is [docs/permission-prompts.md](permission-prompts.md).

**So is answering a harness dialog.** `POST /v1/ferrets/:ferretId/dialog` answers the harness's own
dialog — Codex's hook review, Claude's MCP-server approval — with arrows, then Enter or Esc, into the same
proved pane, so it is declared `terminal` / `use` and governed exactly as the Console is. It is audited as
`terminal.input` with `detail.mode: 'dialog'`, never with the choice. See
[docs/harness-dialogs.md](harness-dialogs.md).

**So is acting on the person's own draft.** `POST /v1/ferrets/:ferretId/composer` presses Enter on, or
erases, text a person left typed in the agent's composer — the "Send it" / "Clear it" a refused send
offers. It is not a send (no ledger row, and the text is not Ferretry's), so it is declared `terminal` /
`use` and governed exactly as the Console is, unlike the send-ledger routes, which ask `fleet.use` (the send path,
above). It acts only while the composer holds exactly the quoted draft, and is audited as
`terminal.input` with `detail.mode: 'composer'`, never with the text. See
[docs/message-delivery.md](message-delivery.md).

**So is a ferret's Processes tab.** `GET /v1/ferrets/:ferretId/processes`, a process's
`/output` and its `/stop` are all declared `terminal` / `use`. The list is every command line under that
ferret's pane — what `ps` shows somebody with a shell there — an output read is what those commands print,
exactly what a terminal shows, and Stop is SIGTERM to a command the agent started, which is less than typing
Ctrl-C into the Console. None of the three can do anything a session terminal cannot, so none needs more; and
a device trusted only to read the Chat should not read every command's output, so none needs less. Stop
re-proves the process belongs to that pane with the same start time before signalling, and is audited as
`terminal.input` with `detail.mode: 'process-stop'`. See [docs/processes.md](processes.md).

Each has two axes, and they are different questions:

- **use** — may the caller exercise the capability at all?
- **configure** — may the caller change how it behaves on this host?

The list is closed. What a ferret write does to the **fleet** is not absent from it: every ferret write asks `fleet`
([below](#the-ferret-writes-are-fleet-c58-sec3)), and a test over the shipped route table fails a ferret write that
declares nothing and is not on a commented list. What stays absent is what the daemon does _inside its own state
home_ that is not a ferret write — the agenda and the tasks, which are gated by **who acts** — because a grant list that
grew to cover every route would be a second copy of the route table, and a second copy is how the two stop agreeing.

<a id="the-ferret-writes-are-fleet-c58-sec3"></a>

**The ferret writes are `fleet` (c58-sec3; owner ruling on !A538, choice (a)).** Reading a ferret was `fleet.use`
(c58-sec1) and changing its pins was `fleet.use` (c58-sec2); until c58-sec3 every other write on a ferret asked
nothing, so a device the owner narrowed to `--limited` (fleet use only) could still start, fork, move, hand over and
restart ferrets, and a device narrowed off fleet use could still send to one. The limit is now real on every one:

| axis        | the writes                                                                                                                                                                                                                                                                                           |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `use`       | send, stop, resume, rename, signal, and pin (the pin board `POST …/pins`, the sidebar `…/pin` and `…/unpin`)                                                                                                                                                                                         |
| `configure` | fork, move (+ `…/move/ask-to-stop-jobs`), handover (+ `…/handover/cancel`), `…/conversion-preview`, `POST /v1/ferrets` (start), `…/revoke-credential`, `POST` and `DELETE /v1/restarts`, `POST /v1/ferrets/:id/runtime` (the model/effort switch), and every other door that starts a ferret (below) |

- **`use` is the everyday act, `configure` changes what the host runs.** Every default device holds both; a `--limited`
  device holds `use` only, so it still sends, stops, resumes, renames (its [tags](ferret-tags.md) included), signals and pins, and can no longer start, fork,
  move, hand over, revoke or restart a ferret. A governed caller needs the live step-up for every `configure` write, which
  an unlock holds (the ordinary rule); a `use` write needs nothing beyond the grant and the unlock.
- **One act, every path.** Where an act is reached by more than one route the same demand is on all of them: the send path
  is the send, an interrupt, a retry, an Enter and a cancel on the send ledger, and an edit or a cancel in the queue (its
  reads were `fleet.use` already); a move's preview and its ask-to-stop-jobs ask what the move asks. **Every route that
  STARTS a ferret asks what `POST /v1/ferrets` asks, wherever it lives:** a board task's Start
  (`POST /v1/board/tasks/:taskId/start`, which starts a ferret with the task text as its prompt), `POST /v1/lessons/run`
  (with `spawn`) and `POST /v1/lessons/scan` (a miner ferret per batch), `POST /v1/pack/routing/clean-up`, and the runtime
  switch `POST /v1/ferrets/:id/runtime` are all `fleet.configure`, so a `--limited` device is refused at each (before r1 the
  task Start asked only `fleet.use` and was a second door: `POST /v1/ferrets` answered 403 and the task Start admitted).
  The CLI verbs call these same routes, so there is no second door there either.
- **Who is not governed.** The host's admin token over loopback is ungoverned and is never refused; a ferret's own
  credential is never grant-governed, so an agent keeps what it had (a `caller: 'person'` route still refuses it). A
  relayed request is **remote** whatever address it appears to carry: the carrier decides, never the address.
- **What it does not change.** `POST /v1/ferrets` still asks `terminal.use` itself for a start with flags or outside every
  project (`consultsGrants`); the new `fleet.configure` is asked first, and both must hold.
- **A board read that writes, accepted.** `GET /v1/board/merge-gate?pr=` reconciles the stacked tasks' `stack-after` rows of the PR's merge
  unit before it answers (docs/board.md, stacked work): the same idempotent writes the sweep makes within a minute, made by the daemon for the
  caller. A device that may read the board can therefore cause them; it can write nothing else and no row the sweep would not write.
- **Two known consequences, accepted.** (1) **An agenda answer puts words into a ferret by who acts, not by capability.**
  The agenda writes are gated by the human-or-ferret rule (a person's answer is delivered to the ferret as an owner
  message), so a device holding no `fleet.use` at all that the agenda lets answer can still cause a message to reach a
  ferret; it is the same act as a send and is listed with the agenda allowlist below, not hidden. (2) **`terminal.use` can
  still type into the pane.** A device that holds `terminal.use` may type into a ferret's terminal pane whatever it holds
  on `fleet`; `terminal.use` is its own, stronger demand (arbitrary code on the host, step-up) and is not narrowed by the
  fleet axis.
- **Pinned by tests, from the shipped manifests.** `packages/core/ferrets/tests/unit/fleet-write-capability.test.ts` holds
  the route table: every non-GET under `/v1/ferrets`, `/v1/restarts` and `/v1/worktrees`, and every write the Ferrets
  manifest owns, declares a capability or is on a commented allowlist with a reason; adding a write without either fails it,
  and so does removing one declaration the ruling names. The same file holds the explicit list of **ferret writes outside
  `/v1/ferrets`** (every route whose handler reaches `ferrets.start`, `fork`, `move`, `handover`, `send` or `stop`: board
  task start, task act and skip, lessons run and scan, pack clean-up, the runtime switch, the Warden's run and investigate,
  each with the capability it declares) and a source scan that fails any plugin daemon file calling
  `ferrets.start|fork|move|handover` that the list does not name, so a new alias of a start fails RED until it is decided. `packages/core/gate/tests/unit/daemon/ferret-writes-fleet-limit.test.ts`
  asks the real admission of each route: an axis-off device is refused (`grant_device_not_granted`) before the body is read,
  the default and a `--limited` device still do every `use` write, loopback is never refused, and a relayed admin token is remote:
  served on a `use` write, and answered exactly `403 grant_step_up_required` on a `configure` one.
- **Declared GAP — ferret writes the ruling does not name.** These stay ungoverned and are on the allowlist, each with the
  capability proposed for it: `PATCH …/compact-at`, `PATCH …/hypermedia`, `POST …/attachments` and `…/attachments/:id/unlock`
  (POST and DELETE), `PATCH …/lessons` and `PATCH …/pack` (proposed `fleet.use`). The agenda writes (`agenda`,
  `agenda-mode`, `agenda/replies`, `agenda/:id/seen`) are gated by who acts and stay that way on purpose.

**Shared drafts follow sends, and sends are `fleet.use`.** `GET`/`POST /v1/ferrets/:ferretId/shared-draft` and its live
`…/shared-draft/stream` ask `fleet.use`, like the send path they feed: a draft is the owner's own unsent message,
strictly less than a send, and a device that may send a message may draft one — and a device narrowed off fleet use may
do neither (c58-sec3; before it the draft routes were ungoverned on the reasoning that a draft is less than a send, which
left a device that could not send able to read and write what its owner was about to). The rule only narrows: every
default device and every `--limited` one holds `fleet.use`. Who acts still guards them as well — `caller: 'person'`
refuses every ferret, and the route admits only the owner's shell and paired devices. An Inbox item's own draft rides the same
routes with `?item=A5` (a malformed id is 422, an unknown or closed item 404) and the same gates. The conversation
plugin's own tests pin the person-only half; `ferret-writes-fleet-limit.test.ts` pins the capability.

**Pinned agents are the owner's preference, and a pin is a read of the ferret (c58-sec2).** `POST
/v1/ferrets/:ferretId/pin` and `…/unpin` are `operator` and `caller: 'person'` (every ferret is refused at the
boundary) and ask `fleet.use`. The list is kept per machine in `state/agent-pins.json` (session ids and instants only),
and rides `GET /v1/ferrets` as `pinnedAt` on the view. It was ungoverned in the first 5.0 drafts on the reasoning that a
pin only decides where a ferret is listed; that missed the answer: a pin names a ferret by id, callsign or name and
returns its whole identity record (folder, login, transcript location, attribution token), and pinning also brings an
archived ferret back. So a device narrowed off fleet use could read through it what every ferret read refuses. Both routes
now ask the same `fleet.use` as those reads, and a test pins it
(`packages/core/gate/tests/unit/daemon/ferret-pin-writes-fleet-use.test.ts`).

<a id="saved-pictures"></a>

**Saved pictures are content a ferret put into a conversation.** `GET /v1/renders/:id` and
`GET /v1/renders/:id/meta` ([renders.md](renders.md)) are `operator` with **no capability**, like the
transcript image route: a picture is shown in a conversation, a task or an agenda, all of which a device that may
read them already reads, so a second gate would be a second copy of the first. `POST /v1/renders` is also
`operator` with no capability, and is narrower than its credential: the handler admits only a ferret's own session
credential or the host's admin token **over a loopback carrier** (`arrivedOnHost`) and refuses everyone else —
a paired device, a browser on the host, a relayed session (never loopback, whatever address it appears to carry)
and the warden — with `403 render_save_host_only` before the body is read. Nothing in the app saves a picture, so
there is no remote write to govern. Tests pin this choice (`tests/unit/runtime/mounts/renders.test.ts`), so making
renders governed is a reviewed decision.

**A known widening, stated rather than hidden:** today an `image` block's `src: media:<file>` is read under
`filesystem` _use_. A saved picture is read at `operator`. A device whose `filesystem` use is denied will therefore
see saved `svg` and `html` pictures it could not see as `media:` files. That is the exposure an inline `svg` or
`html` fence in the transcript already has: the ferret chose to publish it into the conversation. The store holds
only these two text kinds; a future store of media would need this decision made again.

<a id="media-bytes"></a>

**The media byte route is `filesystem` _use_, and no new capability.** `GET /v1/ferrets/:ferretId/fs/media?name=<file>`
serves one file of a ferret's MEDIA folder (`media:<file>` in a picture or a part) as raw bytes, in ranges, so a clip or
a song over the JSON read's mebibyte can be played ([hypermedia.md](hypermedia.md#a-file-of-a-ferrets-own)). It is the same read as
`fs/file?scope=media` with a larger cap and a different body, so it asks the same question of the same grant:
`operator`, `caller: 'any'`, `filesystem` _use_, `noStore`, audit skipped (a read records nothing, as the file read does
not), `guard: 'secrets'`. A device whose `filesystem` use is denied is refused with the same `403` before any byte is
read; there is nothing in this route a `fleet` or `terminal` grant could stand in for, and a new capability would only
make one fact two switches. The review, one row per risk:

| Risk                                            | What stops it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A device reads media of a ferret it may not see | The route resolves the ferret by the same `reach` the file browser uses: an agent credential reads its own ferret's folder and its helpers' (`agentMayReach`, `403 not_own_ferret` otherwise) and never inside the state home; a person (a paired device, the owner) reads the media of any ferret the daemon holds, exactly as it already reads that ferret's files. Per-ferret visibility is not a device grant here or anywhere else; the route claims nothing beyond the file browser's. |
| A name that escapes the folder                  | The request names `name`, one bare file, never a path: a `/`, a `\`, a NUL, `.`, `..`, an empty or over-255-character name is `400 invalid_path` before any walk. The folder is chosen by the route from the ferret id (`mediaRoot`), never by the caller. Then the same pinned, no-follow descriptor walk as every file read: a link leaving the folder is `403 escapes_root`; an agent is refused a hard-linked file.                                                                      |
| A file that is not media is served as a page    | The `Content-Type` is read from the extension out of a fixed table (`MEDIA_TYPES` in `core/ferrets/contract/media-bytes.ts`: the image, video, audio and pdf extensions) and nowhere else; any other extension, SVG and HTML included, is `415 unsupported_type` before a walk. Every answer carries `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; sandbox` and `Cross-Origin-Resource-Policy: same-origin`.                                              |
| A secret inside a media file                    | The file is scanned as the JSON read scans it (the vault's read scope, text and bytes alike). It is refused whole to everyone — `403 holds_secret` — because a masked copy of binary bytes is not the file and would be shown as it; the JSON read masks for a person and refuses an agent. The vault opens after every gate, so a refused name never opens it, and one that cannot open serves nothing.                                                                                     |
| A hidden or ignored file                        | The ignore gate, the protected-secrets denylist and the hard-link fence are the file read's, unchanged: `403 denied` or `403 ignored`, with the `rule` that refused it.                                                                                                                                                                                                                                                                                                                      |
| A body no session can carry                     | A file over `MAX_MEDIA_BYTES` (32 MiB) is `413 too_large`; an answer is at most `MEDIA_CHUNK_BYTES` (4 MiB, an open or oversized range is clamped to it) and a larger file asked for with no `Range` is `413 range_required`. The session wire's own 32 MiB bound on a body (§14) is never reached.                                                                                                                                                                                          |
| Bad `Range`                                     | RFC 9110 for one range: `206` with `Content-Range`; `416` with `Content-Range: bytes */<size>` for a start at or past the end, a zero suffix or any range of an empty file; a header it does not understand (another unit, several ranges, `last < first`) is ignored, as the RFC allows, and answered as no range.                                                                                                                                                                          |

What it does NOT do, stated: it is not an HTTP URL a `<video>` can point at — a device has no bearer value to put in one
(zero-trust) — so the app reads the pieces over its sealed session and plays a `blob:`; a file is loaded whole before it
plays (a 32 MiB file is eight requests), and the first request scans the whole file once for vault values while the
others read only their range ([a file is scanned once](#media-scan-once)). `GET` only; `HEAD` is not routed. The working tree keeps its mebibyte: only the
media folder has this route.

<a id="ignored-markdown"></a>

**A Markdown file Git ignores may be read, by a person who asks, and only read** (owner ask 2026-12-22: "can you allow rendering markdown and
durian markdown for private files too?"; decided by lizzette: a gitignored MARKDOWN file may be shown with the note "Ignored by git"; `.env`,
key files and the denylist stay closed; a file inside an ignored folder stays closed). It is a narrowing of ONE question of the gitignore
gate on ONE route, and no new capability, route or grant. `GET /v1/ferrets/:ferretId/fs/file?path=&ignored=markdown` is today's read
(`operator`, `caller: 'any'`, `filesystem` _use_) and asks the same grant; the word says "this reader can show such a file". A daemon that does not
know the word ignores it and refuses as before; a daemon never shows an ignored file to a reader that did not say it. What a viewer could see:

|                                                                                                                                                   | Before                                                 | After                                                                                                       |
| ------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------- |
| An ignored `.md`, `.mdx` or `.markdown` file whose own name Git ignores, with no ignored folder above it and not everything in its folder ignored | its name, size and the refusal `ignored` with the rule | its text (masked as every read is), `ignored: true`, `readOnly: 'ignored'`, a version to follow a change by |
| The same file asked WITHOUT the word, or by an agent                                                                                              | refused `ignored`                                      | refused `ignored`, unchanged                                                                                |
| A file inside an ignored folder (`build/NOTES.md`), or in a folder whose contents are all ignored (`/secret/*`)                                   | refused                                                | refused (a listing of an ignored folder is refused too)                                                     |
| An ignored file of any other kind (`.txt`, `.json`, a log)                                                                                        | refused                                                | refused                                                                                                     |
| `.env`, key files, `.git`, `node_modules`, anything on the denylist                                                                               | `403 denied`                                           | `403 denied`, whatever the name ends in                                                                     |
| The file at `HEAD` (`rev=head`), as base64 (`format`), the media folder, a diff, a save                                                           | refused                                                | refused (`ignored=markdown` with `rev`, `format` or `scope` is `400 invalid_ignored`)                       |

Who: every device that may read files today (`filesystem` use, behind the machine's unlock) and no one else; **an agent never gains it** —
its credential keeps the refusal, because the opening is for a person's reading, and an agent reads its own files with its own tools. What
the rule is, in order:

1. **Only by the file's own real name**: the last segment ends in `.md`, `.mdx` or `.markdown` (a name that is only an extension is not one),
   the name has no second spelling (a link on the way, a name the walk resolves elsewhere, is closed), and the file is regular, within the
   mebibyte, text. **A key file in Markdown's coat stays closed**: the denylist is asked, with its own function and no list of ours, about the name WITHOUT its
   Markdown ending, so an ignored `server.key.md`, `id_ed25519.markdown` or `credentials.md` (`credentials` is a denied name) is refused as `ignored`; `secrets.md` is not
   a denied name and is shown, masked, as a Markdown file Git does not ignore is.
2. **"Its own name is ignored" and "a folder above it is ignored, or everything in it is" are told apart by Git's own answer**, never by reading
   rules ourselves: one `git check-ignore` about the file; the session folder itself (`.`) and every folder above the file (`a`, `a/b` for `a/b/c.md`);
   and two made-up names (`fy-ignore-probe`, `fy-ignore-probe.fyprobe`) in the session folder and in each of those folders. The file opens only
   when Git says the file is ignored, says no folder is, and says neither made-up name is ignored anywhere on the way. The made-up names are what catch
   the idioms that hide a folder while Git says the folder is not ignored (`/secret/*`, `/secret/**`, `/secret/*.*`, a `*` line or an allow-list
   such as `*`, `!*/`, `!*.ts`, a nested `.gitignore` holding `*`, `.git/info/exclude`): "a file inside an ignored folder stays closed" holds for
   all of them. Every question about a folder or a made-up name is asked **as if nothing were tracked** (`--no-index`): one tracked file under an
   ignored folder (the `.gitkeep` habit) makes the plain answer for the folder "not ignored", and must not open the rest of it. The **session
   folder** counts as a folder above the file, so a session started inside `private/` (or in `secret/`) opens nothing. A rule that ignores only
   Markdown or one pattern of names (`*.md`, `*.local.md`, `d/*.md`), and a `!keep` line that un-ignores one name (that file is then an ordinary
   one), do not reach the made-up names, so such a file is shown. A Git failure (a timeout, a lock, a corrupt index), or any doubt, is closed as it is today.
3. **Both sides of the check, and a last look.** The verdict is asked before the walk and after it, as for every read, and once more with the
   bytes in hand. If `.gitignore` changes during the read and the answers differ, the read is refused (`ignored`, "Git changed its mind about this
   file while it was being read"); the next read gives the settled answer. A file Git does not ignore is an ordinary one and is served as such.
4. **Nothing else is widened**: the denylist and the state-home fence, containment (the pinned no-follow walk), the size limit, the masking of private values
   (a masked file is shown masked, still with the note, and has no version), the hard-link and agent fences stay as they were. The answer is **read only**: no
   edit offer, and a save, a diff and a raw or preview read of it are refused as before. Following a ferret's change works: the version is the hash of the
   bytes the person was shown, and `known=` answers `{ unchanged }` or the text.
5. **Listings and search gain nothing**: a listing still marks the row `ignored`; the Files list opens such a Markdown file's row; an ignored folder's names are
   never listed or searched.

Declared, not hidden: the file's existence, size and ignored mark were already said by the listing and by the refusal; what is new is its TEXT, to a
person who holds `filesystem` use and asked for it. A machine whose owner keeps notes in ignored Markdown files that a paired device should not read
should not give that device `filesystem` use (it is the same grant that reads the rest of the tree). Not measured: Safari and a real phone.

<a id="save-file"></a>

**Saving a file is `filesystem` _configure_, a person's act, and no new capability.** `PUT /v1/ferrets/:ferretId/fs/file?path=`
with `{ content, version }` replaces the text of ONE existing file of a ferret's folder
(`core/ferrets/contract/file-save.ts`; the daemon half is `lib/session/filesystem/service.ts` `saveFile`). It is
`operator`, `caller: 'person'` (an agent is refused at admission, and again in the handler: it has its own tools),
`filesystem` _configure_ (the axis the worktree writes use, so a governed device needs the passkey unlock and its step-up),
`noStore`, `guard: 'secrets'`, and audited as `file.saved` ([audit.md](audit.md#file-saved)). A `--limited` device or one with
`filesystem` configure off is refused with the same `403` before anything is read.

**What `filesystem` configure now also allows: a device holding it can change a file that later RUNS.** The route writes any
text file of a ferret's folder that a read could serve, and a ferret's folder holds scripts, `package.json`, hooks and CI
files. A device that can save can therefore change code the ferret, a build or the person runs next. That is the same reach
`POST /v1/worktrees` and `.mcp.json` writes already gave this grant; it is declared here so nobody grants it believing it
is a viewer's.

| Risk                                               | What stops it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A save silently overwrites what a ferret wrote     | The read answers `version`, the SHA-256 of the exact bytes on disk; a save sends it back and is refused `409 changed`, with the text and version now there, when the file no longer has it. The version, never a clock.                                                                                                                                                                                                                                                                                                                 |
| A save writes masks over a secret                  | A file that holds a vault value is read-only (`readOnly: masked`, no `version`) and a save of it is `403 holds_secret`. No hash of such a file is ever answered: a hash can confirm a guess.                                                                                                                                                                                                                                                                                                                                            |
| A save reaches the daemon's config, keys or grants | The pin is the agent's fence for a person too: the state home (by name and by identity) and a file with more than one name are refused (`403 denied`), and nothing inside any `.git` is saved.                                                                                                                                                                                                                                                                                                                                          |
| A link makes the write land somewhere else         | The walk allows no link anywhere on the way; the write is the kernel's `replaceExisting`, which replaces a regular file only, never through a link, keeps its mode and puts the new file in with one rename. A name or a folder that is still swapped for a link at the last look (inside the kernel's write, right before the rename) is `changed` and nothing is written. One swapped there and back again within the write is not seen, and could land in a `.git`; only something that can already write `.git` itself can do that. |
| A save creates, renames or deletes                 | It cannot: a name with nothing at it is `404 not_found` and is never recreated (a name a ferret only rewrote, in place or by a rename over it, is `409 changed`, never "not found": the page reads not found as a deletion); there is no create, rename, delete or folder route.                                                                                                                                                                                                                                                        |
| A body no file could be                            | The text is at most the read's 1 MiB (`413 too_large`), well-formed UTF-8 with no NUL (`400 invalid_content`); the body is read to a bound of six times that plus an envelope (JSON can spell one byte as six) and refused before any disk work.                                                                                                                                                                                                                                                                                        |
| Two saves at once                                  | One at a time per real file, keyed on the file's joined real path (a ferret whose folder is inside another's takes the same lock): look, compare, write. The second finds the first's text and is `409 changed`.                                                                                                                                                                                                                                                                                                                        |

**The gap that cannot be closed, said plainly.** A ferret writes through its own tools and holds no lock this daemon can ask
it to obey. The save looks at the file again as late as it can, from the same descriptor, and proves the name still
reaches it, twice: once early, and once more inside the kernel's write (`RootWriteOptions.beforeReplace`) after the new file is
written and synced, right before the rename. A write that lands after that last look and before the rename returns is
replaced by the save. **Measured** (60 saves each, one real disk, this machine at load 38, the last look to the rename's
return): 1 KB median 0.15 ms, max 1.2 ms; 1 MiB median 0.27 ms, max 2.0 ms. About a millisecond, never zero, and nothing in
this route can make it zero. (The first version looked before the kernel wrote and synced the new file, and lost a write
made 1 ms after that look in 60 of 60 tries.)

**In plain words: a ferret's write at the very same instant as a person's Save can be lost.** The person's text lands and the ferret's
line is gone, with no refusal and no notice. It was seen once in 180 real-browser tries aimed at exactly that instant (a Save and a
ferret's `sed -i` within about 100 ms of each other), and not in the rest; it is the gap above, which is left open until after 5.0. It can also go the other way: a ferret's tool that read the file before the Save and writes it back after it puts its old copy over the saved text, and the daemon cannot see that (seen once in 320 tries). When the daemon does see the ferret's write, the Save is `409 changed` and nothing is overwritten.

**A save can switch off the gitignore gate.** `.gitignore` is an ordinary file here: a device with `filesystem` configure can
save it without a line, then read the file that line was hiding. There is no override for the gate on a read; this is a way
round it for a configure holder. Names on the fixed deny list (`.env`, keys) stay refused, and the masking of private values
still applies. Refusing `.gitignore` would be stricter; it is left editable because the owner may want to edit it.

<a id="media-scan-once"></a>

**A media file is scanned for vault values once, not once per piece.** The scan reads every byte, so doing it for each
4 MiB range of a 32 MiB clip held the daemon's event loop for about 0.35 s and took about 280 MiB more memory,
eight times over, and parallel requests multiplied the memory. The verdict (holds a value, or does not) is now kept in
memory (`core/ferrets/daemon/lib/runtime/mounts/media-scan-cache.ts`, at most 64 files, least recently used out) under
**both** halves of what it is a fact about:

- **The file**: device, inode, size, mtime and ctime of the open descriptor the bytes come from. A rewrite in place, a
  replacement or a longer file is a different key and is scanned again.
- **The vault**: a keyed digest of every value the read would mask (`RedactionScope.fingerprint`: the stored secrets, the
  contributed ones and the typed ones still held), made fresh for every daemon process and never leaving it. A value
  stored, rotated, removed, typed or expired changes it, so every verdict made under the old set stops matching at once. A
  redactor that cannot give one keeps nothing and scans every request, as before.

A request that finds a verdict reads **only its range** (`PinnedTarget.read(maxBytes, window)` on the descriptor it just
gated); one for a file nobody has judged reads and scans all of it, and requests that arrive meanwhile wait for that scan
rather than reading the file beside it. **A range is never served from a file whose scan is unfinished, failed or
refused**: a refused file is refused again for every range without being read, and a failed scan is retried by the next
request, never assumed clean. The gates (ignore, denylist, fence, hard links, descriptor walk) still run on every request.

**The key is checked again after the read.** The verdict's key is the descriptor's stat at open, but the range is read later
(the vault opens in between, and a waiter sits through another request's whole scan), so a same-size write in that gap
would otherwise be served from the old clean verdict. After the windowed read the route stats the **same descriptor**
again (`PinnedTarget.restat`) and serves the bytes only if device, inode, size, mtime and ctime still equal the key; if
not, the verdict is dropped, nothing is served (`409 changed`) and the next request scans the file as it is. ctime is set
by the kernel and a write moves it, so this closes the gap down to one clock tick (the declared residue below).

One consequence: agenda actions are gated by **who acts** (the human or a ferret), never by a capability.
`POST /v1/agenda/clear-agents` is owner-only on that axis — an agent credential gets 403 — and has no grant.
`GET /v1/agenda/open` (every conversation's open and parked items, [agenda.md](agenda.md#the-roll-up-every-conversation-and-a-count-that-is-the-list)) is the same: `operator`, `caller: 'person'`, no capability.
The machine agenda's routes (`GET` and `POST /v1/machine/agenda`, [agenda.md](agenda.md#the-machine-agenda)) sit on
the same axis: owner-only, `caller: 'person'`, no grant, and a non-human actor is refused with 403.
The full conversation read (`GET /v1/ferrets/:ferretId/agenda/:id/conversation`) requires `operator`,
`caller: 'any'`, no capability; its session authorization is the item's. Responses are bounded fragments, and
relayed loopback callers remain remote.

The item's versions follow the same axis ([agenda.md](agenda.md#versions)): `GET /v1/ferrets/:ferretId/agenda/:id/versions`
and `GET …/versions/:version` are `operator`, `caller: 'any'`, no capability; `PUT …/seen` (a device marks the version it
opened) is `operator`, `caller: 'person'`, no capability, and keys the mark by the credential's device (`host` for the
local one). `log`, `merge` and `split` are actions of the existing agenda `POST`, gated by who acts: a ferret may touch
only its own items (and a lead its sub-ferrets'), the owner any.
In 4.x an agenda answer could **confirm a held configuration change**; in 5.0 none does: the owner confirms one only
through `POST /v1/config/confirm` (Settings › Files or `fy config confirm`), which asks that file's grant itself
([agenda.md](agenda.md#confirming-a-configuration-change)).
`POST /v1/config/discard` drops a held edit and is judged like `confirm` (the file's `configure`, the fleet's `use`, never an
agent), but asks no passkey of its own: it only tightens, so the unlock is all it needs.

## Permissive by default; LOCALITY is the layer

Both axes default to **enabled** for every capability. The dangerous act is structurally
unavailable to a remote caller, so starting open costs much less than it would otherwise, and starting
closed would make a fresh remote session useless until somebody walked to the machine.

**A page opening is not an act.** When the owner has turned `unlockOnOpen` off and `stepUpOnActions` on, every governed act asks its own
step-up — but the Terminals and Browser panels read the machine on their own when a ferret page opens (the terminal
list, the pane, the processes, the browser status), and a prompt for that would greet the person on every load. Those
reads are sent **quiet** (`PluginClient.call`'s `quiet`, `GET`/`HEAD` only): a daemon that wants a step-up for one
answers as it always did — nothing is read or done without it — and the app simply does not raise the prompt for it.
The prompt comes when the person presses something (a press is never quiet), and the next poll then reads. An
**unlock** still asks on opening, because that is the owner's own switch. Nothing the daemon gates is loosened.

**The primary security layer is locality.** A remote caller can never turn a capability on. The passkey
**unlock** is the **second layer**: a governed caller does nothing until its device unlocks the machine,
and the unlock then stands in for the step-up over every `configure` and the `use` of `terminal`,
`browser`, `pairing`, `secrets`, `sharing` and `device` — except minting a code, widening a device, sealing secrets for
another machine — its secrets and, since W4-4b, its accounts too ([secrets.md](secrets.md#copying-secrets-to-another-machine)), or turning "what agents
may control" back ON (terminals/browsers/files) from a remote device, which always want a passkey for
that act ([design/zero-trust.md](design/zero-trust.md) B1). Turning one of those three OFF never asks
for more than the ordinary `fleet.configure` step-up — only the ON half of a write does, so a single
save that turns some off and others on asks once, for the ON half. It needs no setup beyond pairing,
because the passkey is the one the person already holds.

**What this does not reduce, stated rather than discovered:** locality bounds what a remote caller may
_grant_, and says nothing about what an already-granted capability may _do_. `terminal.use` is
arbitrary code on the host; `fleet.use` composes changes that write executables. A paired device is
trusted with those by default — so **pairing**, not this layer, is where that decision is actually
made.

### `pairing` is the one that produces credentials

Exercising every other capability does something _with_ this machine. Exercising `pairing` hands
**another device** access to it, and a minted device credential outlives the decision that allowed it —
so it is worth saying out loud why it needs no exception to the permissive default:

- **A browser is always a paired device.** That is the whole reason this capability exists. `POST
/v1/pair/code` used to be `host`-scoped, and `host` is refused unless the caller authenticated with
  the admin token — a file on the machine. So the UI could not add a second device even while running
  _on_ the machine, and "add a device" had no home outside a terminal. The routes now sit at `admin`
  scope with a `pairing` demand, which is the layer that can say "loopback yes, remote by decision".
- **The scope move does not widen the layer beneath this one.** A paired device minting a code is governed
  wherever it runs, a browser on the host included: it needs `pairing.use` and a step-up. Only `fy pair`
  with the host's admin token mints without either; see [pairing](pairing.md).
- **Its safety is the one-way gate, not its default.** A caller who is not on the host may switch
  `pairing` **off** and can never switch it back **on**. An operator who decides that only the machine
  itself hands out credentials therefore makes a decision that sticks: a stolen phone cannot restore an
  access its owner revoked, and it cannot re-grant itself the ability to mint more.
- **`pairing` governs MINTING, never redemption — on every carrier.** Redemption's credential is the
  code itself: redemption is a sealed record on a pre-auth session (`relay-protocol.md` §14), on the
  direct carrier and over a relay alike, because the redeeming device has no other credential yet —
  there is no redemption route at all. So an operator who switches `pairing` off has not switched off a redemption path —
  they have stopped new codes from existing, and with nothing minted there is nothing to redeem,
  directly or through a rendezvous. The exposure of the gap is bounded by the live code's two minutes,
  and it is stated here rather than discovered during an incident.
- **Revoking is on the `use` axis, deliberately.** Ending a code and ending a device's access are both
  _exercising_ pairing rather than changing how the host behaves. Putting either behind `configure`
  would add a gate between a person and a stolen phone at the one moment it matters.
- **Revoke the stolen device FIRST, then switch `pairing` off.** The two acts carry the same demand, so
  turning the capability off away from the machine also refuses `DELETE /v1/pair/devices/:deviceId` — and
  turning it back on is a local act. Reaching for the coarse switch first therefore locks you out of the
  remedy until you are at the machine. Nothing is unsafe when that happens (the thief cannot mint either,
  and everything is recoverable on the host), but the order matters and is stated here rather than
  discovered. Splitting revoke onto its own axis would fix the sequence by making revoking harder than
  granting, which is the trade this whole section refuses.

## Adding a capability

A capability is a name in `CAPABILITY_NAMES` (`packages/core/gate/contract/policy.ts`). Adding one is not finished until:

1. **Stored records still read.** Any stored document that embeds a grant set reads it through `StoredCapabilityGrantsSchema`, never the closed `CapabilityGrantsSchema` directly, so the new name reads OFF for records written without it. No version check and no special case for the new name.
2. **The snapshot grows.** Append the new full capability set to `RELEASED_CAPABILITY_SETS` in `packages/plugins/access/tests/unit/contract/stored-device-grants.test.ts`. Never edit an earlier entry: each is a file already on somebody's machine. That test parses a device record written with every earlier set.
3. The rest of this document's list: the table of capabilities, the noun a refusal uses, the app mirror, and the order of questions below.

## Before you add capability seven: the coarse switch usually disables the remedy

> **Any control that can lock somebody out has to carry the way back at the point of decision, not in a
> doc.** A document is read afterwards; the lockout happens at the click.

This has now turned up three times, in two subsystems that share no code — which is what makes it
doctrine rather than a quirk of this feature:

1. **`fleet`, `terminal`, `browser`, `filesystem`, `warden`** — switching one off from a paired device is
   the change that device can never undo, because turning anything back on is a local act. So the widen
   refusal **names the host command**, and turning a capability off from a remote browser **warns before
   rather than after**.
2. **`pairing`** — switching it off in response to a stolen phone also refuses
   `DELETE /v1/pair/devices/:deviceId`, so the coarse switch disables the revoke that was the actual
   remedy. Hence the ordering in the section above **and on the control itself**: the remote turn-off
   warning for `pairing` carries "revoke that device FIRST", from
   `COARSE_SWITCH_ALSO_STOPS` in `packages/pwa/src/lib/grants.ts`. The doc records the reasoning; the
   switch carries the order, because that is where somebody is standing.
3. **The state-home refusal** — outside grants entirely, with no capability involved: a daemon that
   cannot claim its state home **names `fy daemon adopt`** rather than reporting that it failed.

Every one is safe and every one is recoverable at the machine. None was fixed by changing a permission,
and that is the part worth carrying forward. Splitting a remedy onto its own axis to fix a sequence would
make revoking harder than granting, which inverts the asymmetry the whole design rests on.

So when a seventh capability is added, ask in this order:

1. What does somebody reach for this switch to STOP?
2. Does switching it off also stop the thing that undoes it?
3. If so, put the way back **on the control** — the command to run, or the ordering to follow — because
   whoever needs it is looking at the switch, not at this file.

A capability whose coarse switch disables its own remedy is not a flaw to be gated away. It is a one-way
door, and a one-way door has to be **labelled on the side somebody approaches it from.**

### Capability seven was added: `secrets`

The questions above, answered for it ([design/zero-trust.md](design/zero-trust.md) B5):

1. **What does somebody reach for this switch to STOP?** A paired device running commands with the
   machine's stored secrets in their environment (`POST /v1/secrets/use` is code execution on the host),
   or rewriting and deleting those secrets. Before `secrets` existed these routes named no demand, so any
   paired device could do both; that is closed, and `secrets.use` also needs a step-up from a governed caller.
2. **Does switching it off also stop the thing that undoes it?** No. Turning `secrets` off for remote
   callers stops nothing a remedy needs: the secrets are untouched, a leaked device is revoked through
   `pairing`, and the host's own `fy secret` commands are ungoverned. Turning it back on is a host act,
   like every other capability.
3. **So the way back on the control** is the same sentence every capability's remote turn-off already
   carries: the host command `fy daemon config set secrets --use`. There is no ordering to follow, so
   nothing like `pairing`'s "revoke FIRST" note is needed.

### Capability eight was added: `sharing`

The questions above, answered for it ([design/catalogs.md](design/catalogs.md) §3.6):

1. **What does somebody reach for this switch to STOP?** A paired device making a catalog, freezing
   skills and MCP setups into it, and exporting a file this machine has signed. The export is the
   daemon identity vouching for what is in it, and it is handed to people outside the device list, so
   it is the one act here that cannot be recalled. `sharing.use` therefore needs a step-up from a
   governed caller. A ferret that holds the admin token is refused every write regardless of the grant
   (it may list); that is not a grant, it is the route.
2. **Does switching it off also stop the thing that undoes it?** Not yet. With catalogs as files there is
   nothing a remote device has to undo: what was exported stays exported, a leaked device is revoked
   through `pairing`, and the host's own `fy registry` commands are ungoverned. Members (phase 2b-1) are
   `sharing.use` too. Making a registry public (and turning it off) is `sharing.configure`: `PUT /v1/registries/:id/visibility` refuses a device that holds only `sharing.use`, and making it public ALWAYS needs a fresh `publish-registry` passkey, claimed once, whoever arrives: the host's admin token (which holds no device) and a ferret's credential are refused, and only a governed device that just proved it can publish (the proof buys one publication). Turning it off narrows access and asks for no new passkey, from the host or a device, though Gate's ordinary unlock and `sharing.configure` checks still apply before the handler runs. Copying the public link stays `sharing.use`. A guest reads one public registry and receives no device grants. Minting a share needs a fresh `share-registry` passkey from a governed caller, and a
   ferret may list shares and members but never mint, end or revoke. The same holds for the owner's mark
   "They need a new passkey" on an invite ([registry.md](registry.md#lost-devices-they-need-a-new-passkey)):
   `PUT /v1/registry-shares/:shareId/new-passkey` is `sharing.use` for a person caller only (a ferret is refused) and,
   because it widens who a code can add, takes a fresh `share-registry` passkey from a governed caller, claimed like
   a mint's. `DELETE` on the same path only narrows, so it takes no step-up. The mint accepts an optional
   `newPasskey` under the same step-up it already needs, and its answer carries an optional `noPasskeyLeft` that
   only pre-ticks the app's box; no route sets the mark by itself. A later join of an existing person proves one of
   their passkeys over the sealed `join-options`/`join` records, which are no route and carry no grant
   ([relay-protocol.md](relay-protocol.md) §14). The remote turn-off warning will need
   the "revoke FIRST" ordering [design/catalogs.md](design/catalogs.md) §3.6 describes now that members
   can hold live sessions (built in 2b-2; revoking a member closes them). A share link a relay carries
   changes none of this: it is minted under the same `sharing.use` and step-up, and the relay adds a
   carrier for the sealed `join` and `member` records, never a route or a grant
   ([registry.md](registry.md) "A link works on the carriers pairing uses").
   Public-registry guests hold no machine capability or unlock. They use only guest routes for the one
   registry admitted by their sealed `guest` record; members and guests cannot use each other's routes.
   Every request checks the registry's current standing, and switching public off closes live guest sessions.
   Download links ([registry.md](registry.md#the-daemon-3f-4)) are `sharing.use` as well: making one, moving one to
   another version, and widening one (a later end, a higher or no cap) want a fresh `share-link` passkey from a
   governed caller (the act `share-registry` does not buy, and the reverse), Copy and a narrowing change need
   only the unlock, and turning one off asks for nothing. A ferret may list and read links but never preview, make,
   copy, move, change or turn one off (403 `forbidden`). A link's URL and key leave the machine in the make and Copy answers only.
3. **So the way back on the control** is the same sentence every capability's remote turn-off carries:
   the host command `fy daemon config set sharing --use`. `sharing` has no "it also stops" note in the
   switch: in phase 1 turning it off stops nothing beyond the catalog routes.
4. **`terminal` is a superset of `sharing`.** A device that holds `terminal` can run `fy registry export`
   at the host, which is ungoverned, so switching `sharing` off does not keep catalogs from a device that
   still holds `terminal`. The switch governs the daemon's own catalog routes, not what a shell can do.

`sharing.configure` governs only whether a remote caller may re-grant `sharing`. Both axes are on by
default; the operator password is the opt-in layer. That is the daemon-wide document and a device paired
from this release on. A device paired **before** Sharing existed reads it as off (the narrowing rule below), and a
device can only widen what it holds, so only the machine could turn Sharing on. **One widening is made on purpose,
once, at boot** (owner decision 2026-10-31: sharing must start without a command at the machine;
`sharing-follows-pairing.ts`). A device gets Sharing on both axes only when ALL of these hold:

- its stored record has **every other capability fully on** and Sharing fully off — a device that held everything
  before Sharing existed, what it would hold if it were paired today (the owner's phone);
- the daemon-wide document is readable and has **Pairing fully on** (the operator's gate on handing out access);
- **no grant-journal record ever names its Sharing** — a Sharing set by hand is never undone;
- **no grant-journal record names the device at all since Sharing shipped** (v4.177.0): whoever changed it since
  saw Sharing and decided.

Each repair is recorded in the grant journal as `daemon:sharing-follows-pairing`, after its write, so it happens
once and `fy daemon config history` says why; a write whose record failed is said at boot. The whole journal is
read; a journal over 8 MiB, or a line or a file that will not read, repairs nothing and says so. A device that
held less than everything is never widened by this. It can be turned on in the app (Settings › Devices) by a
device that has Sharing and may manage devices, or at the machine with `fy device grant <device> sharing --use`.

### Capability nine was added: `voice`

`voice` is narrowable on its own and is on by default on both axes, like every other capability, so adding it loosens
nothing. The engine's routes used to ride on `fleet`; they no longer do, so narrowing `fleet` does not stop a
device installing the speech files, and narrowing `voice` does not give a device the fleet. `voice.configure` (Install,
Remove) is a step-up act like every `configure`; `voice.use` (the read) is not. It is not a superset of anything: the
engine decodes audio a caller hands the daemon's own code and reaches no files, secrets or terminals. The stream's one write is a
message to a ferret, sent as the person's own through the ordinary send path, so **voice chat needs BOTH `voice.use` and
`fleet.use`** (Talk to test needs `voice.use` alone). A phone's own voice mode asks the machine to tell the ferret it entered (`POST /v1/voice/entry`, a person's route) and is held to the same two: the route is gated on `voice.use` and the handler refuses without `fleet.use` (`403 fleet_not_granted`), so a device narrowed on either cannot trigger the owner-voiced message. It reads a body of at most 1 KiB (a larger one is a `413`), and a refused send is not retried for 10 s. The stream asks for `fleet.use` when a chat starts (refused with a
sentence and a `4403` close otherwise) and again before every message, and writes the same `agent.prompted` audit record a typed
send writes (the ferret as subject, never the words). Narrowing `voice` closes an open stream at once; narrowing the machine-wide
`fleet` or one device's own `fleet` closes an active chat within that grant generation, releases its ferret claim, and sends `fleet_not_granted` with a `4403` close. Talk to test stays open with `voice.use` alone. The caller's governance re-reads the cached device standing before each decision and intersects it with the admission snapshot: it can only narrow. An unavailable or failed standing read closes the chat as well.

Each instance above cites a command. **Verify a cited command exists before adding one**, and verify it a
second way: `rg -n --fixed-strings "fy daemon adopt"`. Not `rg -r` — that is `--replace`, so
`rg -rn "adopt" src` prints every hit with `adopt` rewritten to `n`, which reads as "the command is not
there". That mistake was made while writing this section, and it would have cited a non-existent command as
evidence for a rule. A doc arguing from a command nobody can run is worse than no doc.

That is one of three tools this feature caught giving a confident wrong answer, and the shape is worth
carrying: **a tool answering is not a tool agreeing.**

| tool                       | the question you asked    | the question it answered                            |
| -------------------------- | ------------------------- | --------------------------------------------------- |
| `rg -r`                    | does this string appear?  | here is every hit, rewritten (`--replace`)          |
| `git branch -r --contains` | did this content ship?    | is this SHA an ancestor? (never, after a squash)    |
| `treefmt`                  | is this file well formed? | it is now — a conflict marker became valid Markdown |

The third is the one that needed a gate rather than a note, because nothing was mis-read: every check was
right about the artefact it was handed, and the formatter had changed the artefact. See
`scripts/validate/conflict-markers.sh`, which knows the laundered shape as well as the raw one.

## The unlock, and the passkey step-up inside it

**The unlock comes first** (owner decision 2026-10-14, [design/zero-trust.md](design/zero-trust.md) B1): a
governed device is answered `401 unlock_required` on everything but the routes it needs to get in, until it
unlocks this machine with a passkey; one unlock lasts `unlockValidityHours` (8 by default, 1 hour to 7 days)
for that device — **across a daemon restart too** (owner decision 2026-10-21: "we don't need to authenticate
every time the daemon updates"). `state/unlocks.json` keeps each device's id and the instant it unlocked —
no key, token or signature, owner-only, bound to the daemon identity that wrote it — and is read back at boot
for devices that are still paired. Whether that instant is still inside the period is asked of the settings
in force, so a shorter period set meanwhile applies at once; revoking a device removes its line; a damaged
file asks every device again, with one boot notice. A per-act step-up and a fresh "for this act" proof stay
in memory and end with the process: they are minutes long, and an update is the moment to ask again for one.
Writing that file needs this machine's disk, which already holds the admin token — it widens nothing.
A call claims only a fresh passkey proof that already existed when it was admitted, and claims it once: a proof made
after the admission is not taken by that call or by work it spawns (a config write that runs after the request
returned is then held), even after a lock and an unlock. The admission instant and the proof's are wall-clock
milliseconds, so a proof made in the very same millisecond as the admission, or after the system clock stepped back,
is not told apart from an earlier one.

### The unlock is per device

**Owner ruling 2026-12-17** ("the 2-minute screen lock that blocks everything … it goes"): the machine unlock is a
**setting on each paired device**, not a machine-wide wall. The device record carries `unlock` (does the machine ask this
device to unlock?) and `form` (`phone` or `laptop`, what the minter said it is).

- **The minter chooses the form, at mint** (`POST /v1/pair/code` takes `form`; none said is `laptop`). The machine
  cannot tell a phone from a laptop, and what a redeeming device says about itself is untrusted, so the device's own
  word is never read. A `phone` starts with `unlock: false`, a `laptop` with `unlock: true`.
- **A record with no `unlock` reads as ON** (the safe reading of every record written before this), and no `form` reads
  `laptop`.
- **Gate asks per device.** Admission no longer reads `security.unlockOnOpen`: it asks the `step-up:device` witness
  `unlockRequired(device)`, and Access answers from that device's own setting. **The machine-wide `unlockOnOpen` stays,
  as the master switch above it** — the smaller honest change: off means nobody is asked (as before), on means each
  device is asked unless its own setting is off. The one thing Gate keeps is the stricter reading of an **undetermined
  policy**: with no `gate.yaml` in effect a device that has not unlocked is not served, whatever its own setting says.
- **A device with its unlock off holds the step-up the unlock stood in for** (the ordinary acts are served), exactly as on
  a machine with the unlock off (G79). Its **lasting acts and the acts that add access still ask a fresh passkey**: the
  unlock being off never makes one of them easier.
- **Turning a device's unlock OFF is a loosening** — `PATCH /v1/pair/devices/:deviceId/unlock` (`pairing.use`, a
  narrowing at the boundary) with `{ unlock?, form? }`. Naming a `form` alone takes that form's starting unlock, so
  laptop → phone is the same loosening. **The owner at the machine may do it for any device. A governed device may
  loosen only ITSELF, and only with a passkey proved for `widen-device`** (claimed once, right before the write);
  another device's unlock is refused (`403 grant_forbidden`) even with a fresh passkey. A lost phone is revoked, from
  another device. **Turning it ON is free** for any governed caller, as every narrowing is. Audited as `grants.changed`
  (scope `device-unlock`).
- **The screens and the flag.** Add a device asks **"Phone or laptop?"** before it mints (prefilled from the minting
  browser's own kind, only a prefill: the answer sent is the person's) with one sentence for each; `fy pair --phone|--laptop`
  says it at a terminal (default `--laptop`). Each **paired-device row** in Settings › Devices carries that device's unlock
  switch, and turning it off asks for the passkey (the carrier raises it on `widen-step-up-required` and sends the change
  again). A row the caller could not loosen (another device, seen remotely) is dead and says it is done at the machine or on
  that device — nothing is drawn that would only fail on press. **The machine-wide `unlockOnOpen` switch is no longer drawn** in
  Settings › Security (it stays as the master in `gate.yaml` and `fy`, above); the app's **unlock banner** is the machine
  locking THIS device, so it appears only where the unlock is on — a part of a page that wants one confirmation takes the
  separate `confirm` place in the banner queue instead. A device's own passkey still has to exist before it can loosen itself.

**While a device is unlocked, its step-up is held** for every act below — the unlock IS the step-up — unless
the owner turned on `stepUpOnActions`, which asks for a passkey again per act inside an unlock. **Turning the unlock
off is not "a passkey on every act"** (owner ruling 2026-12-17: the blanket machine unlock is going to phones, and a
laptop that opts out must not start asking for everything): `asksStepUpPerAction` is `stepUpOnActions` and nothing
else, so with the unlock off and `stepUpOnActions` off the step-up is held for the ordinary acts, a `configure`
included, and a plain `use` asks a passkey only when `stepUpOnActions` is on. The **lasting acts** below ask
a passkey whatever either switch says, so what the unlock no longer guards is still guarded.
**The trade-off, stated plainly:** with `unlockOnOpen` AND `stepUpOnActions` both off, a paired remote device uses
terminals, the browser, pairing reads, secrets and sharing with its device key alone — no passkey, ever, for a `use`.
It is the owner's explicit opt-out of both prompts, so it is not a default (both stay as they were: unlock on, per-act
off). The acts that add access (minting a code, widening a device, agent control) and the lasting acts still ask.
**What "ask again for each act" does not reach yet:** an answer or approval on the agenda (a spec, a plan, a watch, a loop, an input) is gated by who acts and never by a capability, so it asks for no passkey again, whatever `stepUpOnActions` says; a sign-in approval does ask, because it is an act of the `secrets` permission (a grant approval always, a recipe or rule approval whenever the switch is on). The Security row says so in one line.

**A device that only reads and chats (`fy pair --limited`) answers nothing on the agenda** (owner, 2026-12-24, on the agenda: "just read and chat"). The doors that answer, decide or write on it — `POST /v1/agendas/:id/answer`, `POST /v1/ferrets/:ferretId/agenda` (an answer, Later, dismiss, a new item), `POST /v1/machine/agenda`, `POST /v1/topics`, `PUT /v1/topics/:id`, closing, opening, deleting and joining a topic, and taking a join back (`POST /v1/topics/:id/close`, `POST /v1/topics/:id/open`, `POST /v1/topics/:id/delete`, `POST /v1/topics/:id/merge`, `POST /v1/topics/:id/unmerge`), a new item or a rewrite of one (`POST /v1/agendas`, `PUT /v1/agendas/:id`, `PUT /v1/ferrets/:ferretId/agenda/:id`), a tick (`PUT /v1/agendas/:id/ticks`), joining agenda items into one and taking it back (`POST /v1/agendas/:id/merge`, `POST /v1/agendas/:id/unmerge`), the end of a request (`POST /v1/requests/:id/end`), the Requests page's Later and Put away (`POST /v1/requests/:id/later`, `POST /v1/requests/:id/put-away`), clearing the agents' items (`POST /v1/agenda/clear-agents`), a ferret's rules (`POST /v1/ferrets/:ferretId/agenda-rules`) a lesson's accept, reject or edit (`POST /v1/lessons/proposals/:id`) and a ferret's agenda mode (`PATCH /v1/ferrets/:ferretId/agenda-mode`) — demand `fleet.configure` with `grantOnly: true`: **the grant must be held, daemon-wide and on the device, and nothing else is asked**. No passkey, whatever `stepUpOnActions` says (so the owner's full device feels nothing, the outbox's queued answers are not stopped by a prompt, and a voice or MCP server that answers through these routes keeps doing so); and the handler is handed no grants, so the call looks to it exactly as before — an approved tool update still waits for the host's Approve or a full device with a fresh passkey. A `--limited` device is refused `403 grant_device_not_granted` with "This device can read and chat. Answer on another one, or at the computer."; if the owner turned `fleet.configure` off for the whole machine, nobody is let in by a device and the refusal says the operator did it. Not refused: ferrets and leads (never governed), the host's key and `fy` on the computer, a connector, the admin token from outside. One test lists every route that says `grantOnly`; `scripts/validate/route-security.ts` treats adding it to a route that already had a demand as a loosening that needs the owner's accepted line.
On the Board, `spec/approve` and `hold` ("more rounds") ask the same right in the handler, with the same words. A move of a task into work is as it was: it is recorded from any device, and starts a ferret by itself only when that device holds `fleet.configure` with a fresh passkey. **Not yet:** Stop, Resume and `POST /v1/watches/:task/stop` still admit a limited device (the program does not refuse them yet, and the app's buttons for them are not changed by this piece), and so do the Board's other moves and `POST /v1/tidy/close`. **The app does not change in this piece:** a limited device still draws its answer buttons and shows the refusal's words when one is pressed.
The doors that START a ferret (`POST /v1/ferrets`, a board task's Start, `lessons/run` and `lessons/scan`, pack
clean-up) ask the `fleet.configure` grant but a passkey only as a `use` would (`promptsAsUse` on the demand), so a
`--limited` device is still refused there and a fully granted one starts a ferret with no prompt when both switches are off. **Narrowing never asks again** (below). **Adding access always asks:** minting a pairing code,
widening another device, and turning "what agents may control" (terminals/browsers/files, T) back ON
want a passkey proved for that one act, from any device, unlocked or not
([design/zero-trust.md](design/zero-trust.md) B6) — turning one of those three OFF never does. So does
**installing from a catalog** (act `registry-install`, [registry.md](registry.md)). **An unlock is never a
fresh proof for any act**: it opens the machine and holds the step-up for ordinary acts, but minting a
pairing code, widening a device, agent control, a daemon update and an install each ask for a passkey even
right after an unlock. **A fresh proof is stamped with the act it was proved for** (the app names the act when
it asks for the passkey), and a claim for one act takes only a proof stamped for that act, so a leftover proof
for another act (loosening a configuration file, say) never buys an install. **The same holds the other way: a claim that names no act takes only a proof stamped for none**, so a proof stamped for `register-worker` (or any named act) never confirms an act that asks for "a passkey" without naming one; every route that demands an act claims it by name. The proof is claimed atomically
at admission, so one passkey buys one install. At the machine, nothing is asked — **except saving a 2FA seed**
(act `add-2fa-key`), **approving a standing sign-in rule** (act `approve-sign-in-rule`), **making or widening a paste
rule** (act `approve-paste-rule`, owner decision !A244) **and letting paste rules use programs in your own profile**
(act `allow-profile-targets`, secrev-1334 M2) **and approving a plugin** (act `approve-plugin`, owner ruling
2026-12-17, [code-plugins.md](code-plugins.md#approval)) **and choosing "Use automatically" for an account** (act
`approve-account-default`, owner ruling 2026-12-17) **and importing logins from another password manager's export** (act
`import-accounts`, W4-2): those seven are asked of EVERY caller, the admin token on loopback
included, and each proof is bound to the one thing it commits (`subject`: the staged save `st_…`, the staged
the staged rule `srs_…`, the staged paste change `prs_…`, which only the device it is bound to
gets a challenge for; never another's, or a plugin's `<id>@<hash of the folder the owner read>`, or an account
default's `ad_<the whole SHA-256, 64 hex, of that one line>`, or an import's `imp_<the whole SHA-256, 64 hex, of the staged import's id and the exact selection, seeds included>`, nothing being staged with Access for those three), opens no step-up window, and is never the fresh proof another act takes; a
held window is never enough ([secrets.md](secrets.md#2fa-keys),
[secure-copy.md](secure-copy.md#approving-in-advance)). Only an ADDED or CHANGED default is that act: removing a line, or a rename, merge or delete moving it to follow an account, asks nothing and is never held. The bound `ad_…` proof is the route's (`PUT /v1/accounts/defaults`); a paired device that writes the same line through the generic `PUT /v1/config/file` gives its ordinary fresh `loosen-config` passkey instead, and the machine's admin token is held there. A standing rule's
proof is also a **stored proof** (`STEP_UP_ACTS_STORED_PROOF`): its challenge is derived from the rule's signed bytes
and the daemon keeps the assertion, claimed only through `ClaimStoredProof`, never as a fresh proof. Its options
answer only the paired device the stage waits on; any other caller, or a stage that is not waiting, gets
`404 stage_not_found` and no challenge ([secrets.md](secrets.md#standing-sign-in-rules)).

**The lasting acts always ask a passkey** (owner ruling 2026-12-17, "Always a passkey",
[ferretry-secrets.pages.dev/grant](https://ferretry-secrets.pages.dev/grant/)): the unlock and the strength setting
never stand in for it, because each one outlives the moment it is done in. They are: **choosing "Use automatically"
for an account** (`approve-account-default`, bound to that one line; **the account switch's Use automatically is no such write since W1-12**:
it is the account's rule and its ONE `approve-sign-in-rule` passkey bound to the staged bytes, `PUT /v1/accounts/:id/switch` to `auto` is
refused, and turning an account down asks nothing; see
[input-requests.md](input-requests.md#the-account-switch); `PUT /v1/accounts/defaults` claims it before it
writes, so an ADDED or CHANGED default asks a fresh passkey of EVERY caller, the admin token at the machine included —
which holds none, so `fy` is refused in words that say to do it from the app. `PUT /v1/config/file` writes a bare
`accounts.yaml` line HELD from the host, and `confirm` of it is refused from the host and asks a fresh `loosen-config`
passkey from a device; removing a line never asks), **saving a code seed** (`add-2fa-key`), **installing or updating
from a catalog** (`registry-install`), **approving a plugin** (`approve-plugin`, the plugin-host's approve route), **moving a ferret to
another machine** (`relocate-ferret`, lead ruling 2026-12-18 on #3667: a cross-machine act whose own contract wants a
passkey on each machine; Relocate's target `POST /v1/relocate/offers` and source `POST /v1/relocate/:ferretId/preflight`
claim it before the move opens on that machine, so a governed device proves it once per machine, whatever the unlock and
strength settings say; the source's `POST /v1/relocate/:ferretId/export` spends a one-use authorization its own preview minted
(bound to that device, ferret and the target's signed offer, which the preview verifies) or proves a fresh proof, so it cannot skip the passkey; all three name the act in
their capability demand, so the first challenge asks it; the machine's own owner is asked nothing, as for a catalog install), and
the two not built yet — marking a secret **In every terminal** and **revealing or exporting** a secret — which join this
list when they land. All five are claimed at the route, never read off the unlock, so none of them follows
`asksStepUpPerAction`. **Two caveats on "every caller":** the rule for EVERY caller (admin token included) is
`approve-plugin`, `approve-account-default` and `import-accounts`, besides the older `add-2fa-key`. **A catalog install and a ferret move still exempt the
local caller**: the `registry-install` and `relocate-ferret` proofs are asked of a governed device only, and the admin token at
the machine installs from a file, or moves a ferret, without one.

**`copy-accounts`: copying accounts to another machine** (W4-4b, review of #4121) is asked of EVERY caller and is one of the acts that
return a value, so **no build skips it** (`STEP_UP_ACTS_RETURN_VALUE`, beside reveal and export). The offer's "target" is whoever signed
it and anyone can mint one, so a copy of accounts is, in effect, a reveal of those accounts to that target: the proof is bound to
`cpa_<the whole SHA-256, 64 hex, of the import id, the target's daemon id, the offer's public key, the secret names, the account handles and the
seeds flag>`, derived from the one verified offer and the exact request, and the 403's summary shows the target's whole daemon id, the
number of accounts and secrets, and "with" or "without 2FA codes". The caller must be a governed paired device holding **both**
`secrets.configure` and `fleet.configure` (the same check as reveal and export); the admin token and every ferret are refused. The target
claims `import-accounts` for the same copy before the import is spent, so there are two passkeys, one per machine. **Declared gap:
this machine cannot know which machines you paired** — the source holds no record of the other machine's identity, so it cannot refuse an
offer from an identity somebody made up; your passkey approval of the fingerprint shown is the proof, and the app must offer only machines
this device has pinned, with their name beside the fingerprint (the Copy to another machine panel lists only the machines this device has paired and keeps the id each prompt shows in the details of its own press, [secrets.md](secrets.md#the-copy-panel)). A copy of secrets alone stays `clone-secrets`.

**Input requests** (`/v1/input-requests`, [input-requests.md](input-requests.md#saved-logins)) are `terminal.use`
routes, but an input's `saved` names accounts and people (offers, the account Update would write, the new account's
name, who the page is signing in). A caller without `secrets.use` gets every input **without `saved`**; it still answers
by typing. On the deliver route, typing a saved account (`entry`) also needs `secrets.use`, and keeping a typed value
("Save to Accounts", `save`) needs `secrets.configure` (and spends the step-up), as every other account write does.
The **phone-approval** routes (`/v1/phone-approvals`, `terminal.use`) answer a caller without `secrets.use` each
approval without its `account`, `username` and `via`.

**Standing sign-in rules** (`/v1/sign-in-rules`, [secrets.md](secrets.md#standing-sign-in-rules)) are `caller:
'person'` on every route, so a ferret's credential is refused `owner_only` before a body is read. Reading the list,
the eligibility and a staged rule, dropping a stage, narrowing and revoking (one rule, or
`POST /v1/accounts/:id/sign-in-rules/revoke` for an account's) demand `secrets.use` — a rule names the owner's
accounts and says whether their own taps qualify a sign-in — and never ask for a passkey. Staging, confirming a
machine stage in the app, a device taking one (`…/bind`) and committing loosen what any ferret may have filled unasked, so they demand
`secrets.configure` and `browser.use` too, decided before the commit claims its proof, so a refusal never spends
it. The commit takes only the kept `approve-sign-in-rule` assertion over that stage's bytes, from a paired device:
the admin token on loopback is answered the step-up demand, like every other caller without one.

**A read never opens the passkey prompt by itself; a press does.** With several machines paired, every page reads all
of them, and a page opening, a poll or a re-render used to raise the unlock (or a step-up) over whatever was on
screen, again and again. A write, or a read a person is **pressing** for — sent with `quiet: false`, or while the
browser's transient user activation holds (a few seconds after a click or a key) and the page did not just change (a
Retry, the machine they chose) — asks at once and clears the machine's "a cancel stays cancelled". **Every other
read is one nobody caused** — a reload, a deep link, a navigation (the click that opened the page is not a press on
its reads: "Not now", then Home), a poll, an effect a re-render re-ran, a background view's: it never opens the
prompt. Its step-up refusal is its answer and its unlock waits silently; the same read is answered from that refusal
for a wait that doubles from 2 s to a minute instead of being sent again (one page polled a refused read ~140 times a
minute), and the shell draws one line with one button ("Confirm it's you", or "Unlock") in the status strip of the
page whose route names that machine. Pressing it opens the one prompt as the person's own — with "Add a passkey" in
it for a device that holds none — and once confirmed the machine's views are built again so they read again. A
locked machine is reachable, never "Offline": it refuses its live feed (`GET /v1/bus` is not unlock-exempt) until the
unlock, after which the app opens the feed again. A grants re-read that answers the same is not a change, so a refusal never re-renders the app. Two machines that answer to the same name are told apart by address in the prompt and the list; a loopback address is never printed (it means "this computer" to whoever reads it), so two daemons on one host read "name (paired 3 Nov)" or "name (2)" instead.

There is no operator password. The passkey step-up replaced it for every purpose it had — the local
browser's unlock, the remote `configure` lock and the per-change confirmation — and **nothing is kept for
compatibility**. [design/zero-trust.md](design/zero-trust.md) B owns the ceremony (who verifies it, the
step-up window, which origin a passkey belongs to); this section owns what the grant layer does with it.
When a per-act step-up is asked for, its window is the `stepUpWindowMinutes` security setting (0–60, default
1; one passkey covers the next minute of every act that does not always ask: [design/zero-trust.md](design/zero-trust.md), "One passkey covers the next minute"); at `0` a step-up admits exactly one act and the boundary spends it. An unlock is never spent.

**A spent step-up still confirms the act it admitted.** The spend ends the WINDOW (the next call needs another step-up);
it does not take the passkey proof away from the call it was spent on. A call admitted on a step-up the machine then
spent (`stepUpOnActions` with a window of `0`) still claims, once, the fresh proof that already existed when it was
admitted (`claimFreshStepUp`, told by Gate that its own admission spent the step-up) — never one proved after the
admission, one for another act, or one on a copy of the app with no live session. Without that, a `0`-minute machine
could never complete an act that claims its own proof. A route that names the passkey's act (`CapabilityDemand.act`, the
first refusal's `demand.act`: an import's `loosen-config`) gets the proof stamped for that act on the FIRST ask, and
claims exactly that proof; a passkey proved for any other act, or for none, never confirms it.

Staged login adds and environment edits that carry a secret reference also bind `loosen-config` to their immutable
staged id (`demand.subject`, carried into the passkey options and challenge). Runtimes credential changes through
the Logins port bind their own staged proposal id. A matching act without that subject, or with another subject,
cannot apply them. Import and clone confirmations remain unbound. If admission first asks for the act before the
handler can resolve its staged subject, the app permits one further confirmation for that newly named subject of
the same act; repeated refusals and changes to the act stop the retry.

**What needs one** — which an unlock satisfies by default. A **governed** caller needs a current step-up for:

- **every `configure` demand**, on every capability; and
- **`use` of `terminal`, `browser`, `pairing`, `secrets` and `sharing`** — session terminals are arbitrary code on the
  host, the browser capability drives a browser the operator is signed into, pairing hands out credentials,
  using a secret runs a command with it in that command's environment, and an export makes this machine
  sign material for people who are not its devices.

Every other `use` — reading the fleet, the filesystem view, supervision status — is ordinary operation and
needs nothing beyond the grant. The rule is one predicate, `demandNeedsStepUp`, read by the same place that
reads the grant, so the two cannot drift.

- **A step-up is a fact about a device and an app session, held in the daemon's memory.** The browser never
  holds a value it could replay, so there is no token to steal, no header and no lifetime to configure here.
  `GrantsView.steppedUp` reports it, always `false` for a caller with no proven device.
- **The refusal is `step-up-required`**, wire code `grant_step_up_required` (`STEP_UP_REQUIRED_CODE`). The
  axis is granted and nothing is broken; the next step is a passkey confirmation on the same device and
  then the one retry. The grants route answers with the same code as the authorization boundary, so the
  browser's single retry-after-confirmation path covers both.
- **There is nothing on the machine to guess or forget.** There is no secret to be rate limited, rotated,
  forgotten or recovered. A device with no passkey registers one within its pairing window; losing every
  passkey is repaired at the machine, which is where recovery already lived.
- **A remote warden is governed and can never step up.** Its credential is not a paired device, so it has
  no passkey to present: `warden.configure` is therefore unreachable to it, while `warden.use` — which needs
  no step-up — is unchanged.
- **A stale `state/operator-password.json` is deleted at boot**, with one notice line. Nothing reads it any
  more; leaving it would be a verifier on disk guarding nothing.

### Where the browser asks for it

**One prompt, raised at the moment a refusal says a step-up is needed.** The browser answers
`grant_step_up_required` by running the passkey ceremony through the app's single step-up requirement and
retrying the request once. There is deliberately no second implementation: two prompts worded differently
is how one capability once came to describe its own authority in terms no other used.

- **The prompt is the operating system's**, not a field the page draws, and it asks a person who already
  holds the device. Nothing typed into the page can be captured by the page.
- **A surface that has just stepped up re-reads its own permissions**, so what it renders is what the daemon
  would now answer — otherwise it goes on claiming a confirmation is owed while the action beside it needs
  none.
- **The prompt appears only where a step-up would help.** A refusal a step-up cannot fix (`not-granted`,
  `undetermined`) gets its sentence and no prompt, and a caller on the host is never asked.

### The per-change confirmation is gone, and what that costs

Applying a fleet proposal (`POST /v1/fleet/proposals/:proposalId/apply`) and starting a harness sign-in
(`POST /v1/fleet/login`) used to ask a governed caller for the password again, bound to that one act. They
now sit under the ordinary `fleet.configure` step-up and **ask for nothing in the request body**; the
request schemas are empty objects. That is a real weakening and it is stated rather than discovered:

- The old property was "bound to one diff". The new one is "bound to a biometric check on this device within
  the window". It is weaker against a request an attacker could replay, which a sealed session no longer
  allows, and stronger against a password somebody watched being typed or reused elsewhere.
- Within the window, a step-up covers any number of `configure` acts — and by default the window is the whole
  unlock. The opt-in per-act confirmation (`stepUpOnActions`) is a window, not a confirmation bound to one
  diff; none bound to one diff is planned: the artifact worth binding to (a staged diff, one sign-in identity)
  exists only for the fleet, and a prompt on every act of a capability without one trains people to click
  through.
- The remote risk in a sign-in is still **account substitution**, not disclosure: a caller who can start one
  and forward its code can bind this fleet to a provider account THEY control. That is a change to how the
  host behaves, so it sits on `fleet.configure` and the step-up is what stands in front of it.

## A just-in-time grant is not a device grant

A ferret's **just-in-time grant** ([input-requests.md](input-requests.md#the-just-in-time-grant)) is a different thing from every grant
above. It does not widen what a caller may do on Gate's capabilities; it is the owner's yes that **one ferret may sign in through one
chain in one browser profile**, for at most 8 hours or until the ferret stops. Three rules meet here:

- **No passkey by default.** A governed device's unlock is the step-up, and where the unlock is on, the yes sits inside it. The yes
  itself asks only that the phone is unlocked, unless the owner set `signInApproval: passkey` in `accounts.yaml`.
- **The passkey, at that strength, is its own act: `approve-sign-in-grant`.** The yes route (`POST /v1/sign-in-grants/:ask/answer`, `secrets.use`)
  claims one fresh proof for exactly that act from a governed caller, and only after the request is known to be the one the owner saw, so a stale
  yes spends nothing. A proof for another act never buys it, and this one buys no other act. The host's admin token over loopback is
  ungoverned and is the check itself, as for `approve-connector`.
- **Turning it down is a loosening.** Lowering that setting (towards `off`) takes a passkey like any loosening; raising it is free.
- **The acts that outlast one login always take a passkey** (`stepUpOnActions` and the five lasting acts, W0-9), whatever the grant says.

The grant gates the whole profile: the ferret can use every site signed in there. That is accepted, not prevented.

## Test builds ask no passkey

A **test build** is one of exactly two things: a **try instance** (`scripts/local/try/`, one per pull request) or the
owner's **5.0 preview** (`https://ferretry-v5.pages.dev`, the `fy5` test install on port 7457; owner order 2026-12-11, because
the passkey was blocking testing). Both are compiled with a build-time fact,
`TRY_INSTANCE` (`packages/core/kernel/contract/try-instance.ts`), and nothing else can turn it on: no file,
variable or route. The preview is told apart from a try instance by its origin (one check, `testInstanceKind`), and from a real build of the same address by the switch alone; it also
needs `FY_PREVIEW_INSTANCE=1` in its unit and exactly port 7457 to boot, and an app connected to it shows "TEST INSTANCE · PREVIEW · no passkey".
A **release build can never carry it**: `scripts/validate/try-instance.sh` fails when any release, nix-release, Homebrew,
deb/rpm or goreleaser route could set it, and the build script refuses it on any origin but the two test ones. In such a build a paired device counts as **unlocked and stepped up for every use and configure
act**, so no passkey ceremony is ever asked (the test machine has none to give). Gate's step-up witness
(`FailClosedStepUps.skipsPasskey`) is the one place it lives.

**The app learns it PER MACHINE, from the daemon, never from its own build** (owner decision, 2026-12-12). The hosted apps (`ferretry-v5.pages.dev`,
the try apps) are one bundle for every machine, and a real 5.0 release candidate pairs to the same app as the owner's try-build preview, so no app
build sets the switch (`scripts/validate/try-instance.sh` fails if one does). A test daemon says `testInstance: "try" | "preview"` on
`GET /v1/health` (`HealthSchema`, with `tryInstance` for the pull request); the shell reads it per daemon (`ShellRuntime.testInstanceOf`) and hands it
to Access as `skipsPasskey(daemon)`. The app's passkey prompt, its "Add a passkey / Not now" screen after pairing, the onboarding Passkey step, the
"no passkey yet" line and the red banner are all quiet or drawn for THAT machine alone, so a real daemon beside a test one in the same app still
gets its unlock prompt on `401 unlock_required`, its step-up prompt and its passkey enrolment. Until a machine's health is read it counts as
**not** a test instance, so an unread machine asks as a real one does.
**A challenge the daemon actually sends always raises the prompt** (`401 unlock_required`, `403 step_up_required`), whatever the app has kept
about the machine: the test reading only hides what the app OFFERS on its own (the onboarding step, the nudge, the pair offer) and shows the
banner. The kept reading is also scoped to the identity (the pinned fingerprint) it was learned for, so a different daemon never inherits it,
and a failed health read keeps it only until a valid answer replaces it. **This waives nothing**: a daemon that claims to be a test instance can only
stop THIS app from asking ITS OWN passkey, and the daemon alone enforces its own gate, so a lying daemon already controlled what it
waived.

What does **not** change: grants still narrow exactly as before (a `--limited` device stays limited, a daemon-wide grant that is off
still refuses), and revoked devices and `arrivedOnHost` are unchanged. **Fresh proofs are skipped too** (owner decision, 2026-12-11): the same one witness
predicate satisfies every fresh claim, every stored-proof claim and its verification, so add-login, runtime import and clone, adding or widening
a device, loosening config or security, cloning secrets, catalog install, connector approval and resume cut-off all succeed with no
ceremony; the app starts none. **The acts that return a plaintext value are the exception** (`reveal-value` and `export-accounts`,
[Owner reveal and export](#owner-reveal-and-export), and `copy-accounts`, which seals accounts for a machine the caller names): no build skips them, and a claim is checked for its act and its staged subject before any bypass can
accept it. Every act that would have asked a passkey and was admitted without one leaves a
`step-up.skipped` record in the audit log ("passkey skipped: test build"), naming the device, the demand and the route. In every other
build the fact is `false`, the branches it guards are dead code, and a configure act still asks its step-up.

## Who may change the security settings

The per-machine security settings ([design/zero-trust.md](design/zero-trust.md) B6 — the unlock and its period,
the per-act step-up and its window, key rotation, idle expiry) follow the same asymmetry as the grants. Changing one is a
`configure` act on `pairing`: `PATCH /v1/security` demands `pairing.configure`, so a remote caller needs
that grant **and** a current step-up, and may only **narrow**. Widening any field is host-only
(`arrivedOnHost`): a remote widen is `403 security_widen_at_machine`, whose sentence names
`fy daemon security set <setting> <value>`. A request that changes several fields is judged field by field
and refused whole if any one widens remotely. Reading them (`GET /v1/security`) needs no capability.

**One exception: raising how long an unlock lasts** (owner decision 2026-10-21). A paired device may raise
`unlockValidityHours` — up to its 7-day bound — with a passkey proved **for that change**
(`STEP_UP_ACTS.loosenSecurity`, act `loosen-security`). The unlock it already holds is not enough: without a
fresh proof the answer is `403 grant_step_up_required` naming that act, the app raises its one prompt, and
the retry is applied **at once** — no hold, because the person proving presence is the owner's consent — and
spends the proof. The journal line carries `security.loosened-with=passkey` beside the old and new value.
The list of fields this applies to is `SECURITY_PASSKEY_WIDEN_FIELDS` in
`packages/protocol/src/lib/security.ts`, and it is only this one: raising it asks the person less often, and
every unlock it stretches was itself a passkey. Turning the unlock or the per-act confirmation off, a longer
key period or a longer idle period stay at the machine. A request that raises the unlock **and** loosens
anything else is refused whole as before, without asking for a passkey first. At the machine nothing changes:
`fy` with the admin token raises it with no prompt.

The cost, stated: a thief holding an unlocked phone **and** its passkey (the person's biometric) could
stretch that phone's unlock to a week. They could already do everything else that passkey buys; the week is
bounded, journaled and undone at the machine or by revoking the device.

## Turning the tunnel on or off

Turning the tunnel on or off is `pairing.configure`. `PUT /v1/tunnel` ([relay-protocol.md](relay-protocol.md)
§15) changes how OTHER devices reach this host — a public hostname on Cloudflare's edge in front of it —
and how this host may be reached is the subject `pairing` already governs, beside `PATCH /v1/security`.
So a governed caller (relay, tunnel, WebRTC, or a device on a loopback peer) needs that grant and a
current step-up, the rule for every `configure` demand; the host's own `fy tunnel on|off`, with
the admin token over loopback, is ungoverned. It is not a host-only widen like the security settings:
a tunnel reaches nobody who was not already paired — every session through it is the §6 handshake
against the pinned identity, and pairing itself is refused on the tunnel listener — which is why the
owner may switch it from the app. Reading it (`GET /v1/tunnel`) needs no capability, like
`GET /v1/carriers`. A change is journaled as `security.changed` with the subject `tunnel`.

## Widening is a local act. There is no remote path to it.

This section is about the DAEMON-WIDE document. One device's own grants have one more path: a remote
device that holds `pairing.configure` and an axis itself may give that axis to another device, with a
step-up — never more than the daemon-wide document allows, so it is a copy, not a widening of the machine
(see [Per-device grants](#per-device-grants)).

"Local" below means **the owner at the machine** — `fy` with the admin token. Every other caller, a browser
on the host included, is governed, and **no step-up buys it a widening**.

| act                                | on the host (ungoverned) | remote (governed)                          |
| ---------------------------------- | ------------------------ | ------------------------------------------ |
| turn **on** (off→on)               | allowed                  | **never — a step-up does not change this** |
| turn **off** (on→off)              | allowed                  | allowed, **with a step-up**                |
| configure a capability that is on  | allowed                  | allowed, **with a step-up**                |
| configure a capability that is off | allowed                  | refused — it is off (`not-granted`)        |

Widening follows **`hostLocal`**, which is now exactly `!governed`; both stay on the wire because they
answer different questions ("do the limits apply to me" and "did this request arrive at the machine") and a
screen should read the one it means rather than a rule it would have to restate.

A patch that widens one capability and narrows another is refused **entirely**. A half-applied widen
leaves the operator with a machine in a state they did not ask for and were not told about, and the
refusal they saw is indistinguishable from a total one.

**This is a one-way door, and that is the trade.** An operator who switches something off from a phone
cannot switch it back on from that phone. It is what makes the rule safe, and it is also a way to lock
yourself out of your own machine — so the refusal names the remedy exactly, and `mayGrant` on every
capability view lets a UI say so _before_ somebody walks through, rather than after.

Revoking must never be harder than granting. A governed PURE narrowing of the grants costs one touch on the device
already in hand — no per-act step-up — and never a trip to the host, which is the property that matters in an
incident ([Narrowing never asks again](#narrowing-never-asks-again)). It still needs a proven device: a governed
caller with none (the admin token off loopback, a remote warden) is refused. The cost is stated: an unlocked phone
holding `pairing.use` can narrow or revoke the owner's other devices without a passkey, and the remedy for that is
the host. Anything that is not a pure narrowing asks the live step-up, and a widen a passkey proved for it, taken in
one step as it is written, so one confirmation buys one widen.

### Narrowing never asks again

A route that only **takes away** declares it (`narrowing: true` on its capability demand, `api/capability.ts`):
the boundary still asks its grant and a proven device, and an unlock still stands in front of it, but it never asks a
per-act passkey
— whatever "ask again for each act" (`stepUpOnActions`) says, and on a machine with the unlock off too. Those
routes are: narrowing or revoking a standing sign-in
rule, one or an account's; removing a paste rule (`DELETE /v1/copy-rules/:ruleId`) and dropping a staged one
(`DELETE /v1/copy-rules/stages/:stage`); choosing a default account (`PUT /v1/accounts/defaults`), where only
removing a line (`account: null`) skips the passkey (owner decision !A243) and setting or changing one is judged
inside and still asks `loosen-config`; revoking a device (`DELETE /v1/pair/devices/:deviceId`) and changing a
device's grants (`PATCH /v1/pair/devices/:deviceId/grants`), where a widen in the same patch is judged inside and
still wants a passkey proved for it. These must be instant in an emergency. **Not** on the list, deliberately: **deleting stored
data** (a 2FA key, a sign-in or an account: `DELETE /v1/accounts/:id/factors/:factor`,
`DELETE /v1/accounts/sign-ins/:signIn`, `DELETE /v1/accounts/:id` and its older `/v1/secrets/logins/:id`), which
cannot be undone, so "ask again for each act" still asks for it. Removing a default through the configuration
file itself (`PUT /v1/config/file`, the owner's own door) follows the same decision: the daemon compares the version in effect
with the new text, and a write that only removes lines needs no `loosen-config` approval, while one that adds a line or
changes one's account (even beside a removal) is a loosening and still asks. A ferret's `config.write` of the file is
always held, and so is an edit on the disk or a deletion of the file, because Ferretry can't tell who made it ([config-files.md](config-files.md#default-accounts)).

## A grant only ever narrows

The grant layer is consulted **after** authentication and after the route's credential minimum and
`privilegedOnly` checks. Every branch either keeps the answer those produced or removes it. There is no input that
turns a refused route into a served one — a paired device's session cannot reach an `admin-token`
route because a grant says `use: true`, and no document an operator writes can make it.

## Per-device grants

The document above answers **what any remote caller may ever do on this machine**. Each paired device
also carries its **own** grants, in its record in `<FY_HOME>/state/devices.json`, and a governed caller
gets both at once ([design/zero-trust.md](design/zero-trust.md) B5):

```
effective(device, capability, axis) = daemonWide[capability][axis] ∧ device.grants[capability][axis]
```

**Two versions of the app and the daemon agree on the capability list by narrowing.** A client (the app, `fy`)
reading `devices[].grants` or `mayWiden` from a daemon on another version reads a capability the answer omits
(an older daemon) as **off**, and drops a key it has never heard of (a newer daemon, with a later capability),
through one shared parse, `ReadCapabilityGrantsSchema`. The device screen therefore keeps working in both
directions, and never shows access that was not granted. The daemon itself stays closed on what it enforces
from. This is the version-skew rule in `packages/protocol/src/lib/version-skew.ts`.

**A stored grant set missing a capability reads it as OFF** (`StoredCapabilityGrantsSchema`, see [Per-device grants](#per-device-grants)), so a new capability never makes an older record unreadable.

- **A newly paired device holds every capability** (`FULL_DEVICE_GRANTS`, owner decision 2026-10-14), behind
  the unlock where its own setting asks for one (a laptop; a phone's is off, [per device](#the-unlock-is-per-device)):
  it can do nothing until it unlocks, and then anything the daemon-wide document allows.
- **A `fy pair --limited` code** gives the device that redeems it `fleet.use` only (`LIMITED_DEVICE_GRANTS`):
  it can read the fleet and chat with sessions (send, stop, resume, rename, signal, pin; the answer doors of the agenda refuse it, see below), and every other axis starts off until somebody widens it — so it cannot start, fork, move, hand over, revoke or restart a ferret (`fleet.configure`, [above](#the-ferret-writes-are-fleet-c58-sec3)).
  A full code minted from another device is refused unless that device holds every capability itself, so no
  device can pass on more than it holds; at the machine anything goes. The code carries the choice inside
  the daemon, never in the QR or the link.
- **The host is ungoverned** (B4): `fy`, and anything else that arrived on the host, is narrowed by
  neither document.
- **A refusal says which half refused.** The daemon-wide half answers `not-granted` (remedy:
  `fy daemon config set …`); the device half answers `device-not-granted`, wire code
  `grant_device_not_granted` (remedy: `fy device grant <device> <capability> --use|--configure`). The
  daemon-wide answer is asked first, so its remedy — a change for everyone — is named before the per-device one.
- **A device the session proved but whose record is gone** is refused as `undetermined`, never served
  unnarrowed. A governed caller that is not a device (a remote warden) has no device record, so only the
  daemon-wide half and the step-up apply to it.
- **`devices.json` stays at `schemaVersion: 2`.** A record written before per-device grants has no `grants`
  field and reads as the default — `fleet.use` only — which is a narrowing and therefore safe. Every write
  carries the field. A record whose `grants` is malformed fails the document closed, as every other
  malformed field does.
- **A record written before a capability existed reads that capability as OFF.**
  Adding a capability makes every stored `grants` one key short of the closed set, and refusing the document
  would stop a daemon with a paired device from starting at all (it did, when `voice` was added: Access refused
  to start and the browser was told the machine no longer accepted it). So the stored record's `grants` is read
  through `StoredCapabilityGrantsSchema` (`packages/core/gate/contract/grants.ts`), which fills each capability the
  file lacks with `{ use: false, configure: false }` — a narrowing, never a widening, whichever capability it is.
  A key the build does not know (a `__proto__` own key from `JSON.parse` included, which zod alone would silently strip), or a malformed grant, is still refused (the file fails closed). The file is not
  rewritten at boot; the next ordinary write carries the full set. The `stored-device-grants` unit test parses a
  record written with every earlier capability set (`RELEASED_CAPABILITY_SETS`), and a real-daemon test boots on one,
  so a capability added without thought for old records fails there.
  **Devices paired before `sharing` existed therefore start with Sharing OFF**, and likewise `voice`. Turn one on in
  the app by a device that has it and may manage devices, or at the machine with
  `fy device grant <device> sharing --use`.

### Capability ten was added: `device`

`device` is the phone-screen capability for workers' phones: **use** views and drives a phone screen, **configure** manages the
phones a worker offers. It is narrowable on its own, on by default daemon-wide like every other capability (so adding it
loosens nothing), on for a full device and **off for a `fy pair --limited` device** (`LIMITED_DEVICE_GRANTS` keeps
`fleet.use` only). `device.use` is in `STEP_UP_USE_CAPABILITIES`: it is behind the passkey unlock like `terminal` and
`browser`, because a phone holds signed-in apps.

Across versions it fails closed both ways:

- **An older daemon, a newer file or client.** A stored device record with a `device` key that the older build does not
  know is **refused** (the document fails closed; the daemon keeps the last good file) and `gate.yaml` with a
  `device` key is refused as a misspelling. A newer client reading an older daemon's wire answer reads `device` as OFF.
- **A newer daemon, an older file or client.** A stored record or wire answer with no `device` key reads `device` as OFF
  (a narrowing). An older client reading a newer answer drops the key it does not know.

The phone-screen routes that use it are the Devices plugin's ([remotes.md](remotes.md#phone-screens-the-devices-plugin)); every one is person-only, so a ferret's ungoverned credential never reaches a phone.

**A device paired before `device` existed reads `device` OFF, so it cannot mint a FULL pairing code until the owner grants
it `device`.** A device only passes on what it holds (the same happened when `voice` arrived). The owner turns it on in
the app (Settings › Devices) or at the machine with `fy device grant <device> device --use --configure`.

### Changing a device's grants

`PATCH /v1/pair/devices/:deviceId/grants` with a partial `DeviceGrantsPatch`, answering the whole device
list. At the machine — `fy` with the admin token, the only ungoverned caller (B4):
`fy device grant <device> <capability> --use|--no-use|--configure|--no-configure`. In the app, Settings →
The Devices tab shows each device's capabilities as toggles; a browser is a governed device wherever it runs, so
its toggles follow the remote column below — a toggle it may not turn on says so, with the `fy` command.

| change                        | the owner (`fy`) | any device (a browser on the host too)                                                 |
| ----------------------------- | ---------------- | -------------------------------------------------------------------------------------- |
| turn an axis **on** (widen)   | allowed          | only an axis it holds itself, effective, **and** it holds `pairing.configure`; step-up |
| turn an axis **off** (narrow) | allowed          | allowed, with no per-act step-up — any device, its own included                        |

- **No device can grant what it does not hold**, so nothing escalates: the most a device can give another
  is a copy of what it has. A widen of anything else by a device is `403 grant_forbidden`, naming the host command.
- **Narrowing is never harder than widening.** The route demands `pairing.use` as a narrowing, so any device
  holding that can narrow, with no per-act step-up ([Narrowing never asks again](#narrowing-never-asks-again)). A default `full` pairing holds
  `pairing.use`; a device narrowed without it cannot reach the route at all;
  its own grants are narrowed at the machine or by a device that may manage devices.
- **`configure` implies `use` on the result**: turning `configure` on turns `use` on with it, turning `use`
  off turns `configure` off, and a field naming both reads as the narrowing.
- **Judged field by field, refused whole.** One illegal widen refuses the whole patch before anything is
  written, and before any step-up is asked — a widen no step-up could buy must not ask for a passkey first.
- **It reaches open streams.** After a change the connection registry re-asks every open stream
  (`recheckAll`, then `ApiSocketDispatcher.reauthorize`), so a narrowed terminal closes rather than running on.
- **It is audited** through the same journal as the daemon-wide grants (`state/grant-audit.jsonl`,
  `fy daemon config history`), one change per axis as `<deviceId>/capability.axis=on|off`, attributed to
  the actor.
- `PairedDevicesView.mayWiden` tells a screen which axes **this** caller may turn on, so a toggle that
  would be refused says so before it is pressed. `CapabilityGrantView.deviceGranted` tells a governed
  device what its own record says, so a panel can say which half withheld an axis.

## Unknown is not permitted

Permissive **defaults** settle what an operator's _silence_ meant. They say nothing about damage.

- A document with no `grants` key is a **complete** answer: every axis takes the product default.
- A `security` block of `gate.yaml` follows the same rule: a field it leaves out takes the product value in the
  table above (`DEFAULT_SECURITY_SETTINGS`), and a missing block is the six product values. A field that is there but
  wrong is damage, as below.
- A document whose `grants` key is **wrong** — an unknown capability, a string where a boolean
  belongs — fails to parse, and the boot refuses rather than falling back to anything.
- A grant document that becomes unreadable at runtime sets the enforced answer to `undetermined`, and
  every governed capability is refused until a human repairs it.

## Where it lives

| thing                      | path                                                                       |
| -------------------------- | -------------------------------------------------------------------------- |
| the wire contract          | `packages/protocol/src/lib/grants.ts`                                      |
| the decision               | `packages/daemon/src/lib/grants/`                                          |
| the authorization boundary | `packages/daemon/src/lib/api/capability.ts`, `dispatcher.ts`               |
| the routes                 | `packages/daemon/src/lib/runtime/mounts/grants.ts`                         |
| the grants themselves      | `<FY_HOME>/config/daemon.json`, under `grants`                             |
| one device's own grants    | `<FY_HOME>/state/devices.json`, each record's `grants`; `fy device`        |
| the change record          | `<FY_HOME>/state/grant-audit.jsonl`, read by `fy daemon config history`    |
| the step-up                | `packages/protocol/src/lib/step-up.ts`, `packages/daemon/src/lib/step-up/` |
| the command line           | `fy daemon config`                                                         |
| all of it, removed         | `fy daemon reset` on the host — both roots                                 |

`fyd --print-config` reports every capability with its **origin** — `default` or `config file` — the
same provenance treatment every other value gets, because a person reading a permission report is
usually asking which of these they chose and which something chose for them.

Verification refusals are also recorded in the grant journal as `passkey.verification-refused=not-verified`, attributed to the proved device. A browser ceremony that ends before submission reports only a fixed ceremony and failure classification through `POST /v1/passkeys/failure`; the journal labels it `passkey.browser-failed`. The report confers no proof or unlock, and carries no exception text, credential id, challenge or signed bytes.

## Finding out without reading this document

Every refusal names a command that fixes it. That is the point of the layer, not a nicety — a person
meeting a denial should not have to know this file exists:

| refusal              | what the sentence says to do                                               |
| -------------------- | -------------------------------------------------------------------------- |
| `granted`            | nothing — the caller was served                                            |
| `not-granted`        | `fy daemon config set <capability> --use` / `--configure`, on the host     |
| `device-not-granted` | `fy device grant <device> <capability> --use` / `--configure`, on the host |
| `step-up-required`   | confirm with the passkey on this device; the app does it and retries once  |
| `undetermined`       | `fy daemon config` on the host, to see and repair the document             |

`step-up-required` is the one worth explaining. The axis is granted and nothing is broken, so it is the only
refusal the **caller** can clear without the operator: the person holding the device confirms and carries on.
A caller that cannot step up at all — a remote warden, which has no device — meets it as a final answer, and
the remedy is the host.

`fyd --check` states the posture in one line, and states it **after** answering whether anything off
the host can reach this daemon at all:

```
grants       nothing off this host can reach this daemon (host 127.0.0.1, no relay), so no grant governs another machine today
```

```
grants       reachable off this host (the relay at wss://…) — a remote caller may use everything, and change settings for everything
```

There is no "set a password" advice beside it, because there is nothing to set: the gate in front of those
changes is the passkey step-up, which a paired device already has the means to satisfy.

Reachability counts the **relay**, not just the bind address. The daemon dials _out_ to a rendezvous,
so a loopback bind is reachable from anywhere the moment a relay is enabled — a check that read `host`
alone would tell somebody running the hosted relay that nothing could reach them. And on a daemon
nothing can reach, the capabilities are not recited at all: that would be noise implying a boundary
which is not doing anything.

## Changes take effect immediately

`fy daemon config set …` writes the document and moves the daemon's in-memory answer in the same
call, so the next request is decided by the new one. **No restart.**

The case that _does_ need a restart is a document edited by hand behind the daemon's back, and the
command says so at the moment somebody might be tempted to do that instead.

## Declared GAPs

- **The first request for a media file still scans all of it in one block.** The scan is synchronous, so a 32 MiB clip
  holds the daemon's event loop for about 0.35 s once, and about 280 MiB more memory while it does, then never again until
  the file or the vault changes ([a file is scanned once](#media-scan-once)). It is not yet cut into pieces that yield the
  loop between them. A verdict is keyed on the file's device, inode, size, mtime and ctime, so a rewrite inside one clock
  tick of the open `fstat` (or of the re-check after the read) that keeps the size and mtime is not seen; a file that changes between two pieces is
  read as it is each time, and the app checks the pieces add up to the size the JSON read named.
- **A file plays only once it has all arrived.** The app joins the pieces into one `blob:`; there is no
  progressive play, and a 32 MiB file over a slow relay is a wait with a quiet placeholder.
- **An SSH tunnel to the daemon port is a governed caller**, like any browser: it is a loopback peer, and a
  loopback peer proves nothing about the owner. Only the admin token does.
- **The host's command line is ungoverned, so an unattended, unlocked host is unprotected.** Anybody at that
  keyboard can open a terminal, read the admin token and change everything; the step-up does not defend it.
  That is the same door the recovery path depends on — a lost phone, a lost passkey (`fy passkey window
<device>` re-opens a device's passkey window for ten minutes) or a device narrowed to nothing is repaired
  at the machine — and there is no version of this that is both unbypassable and recoverable. Recoverable
  is the one that was chosen. A browser tab left open on the host is no longer the exception: it is governed.
  What that keyboard can change includes the **`instructions` and `hooks` components** a runtime carries: an
  instruction is text every ferret on that runtime reads and follows, and a hook is a command its harness runs on this
  host as the owner. Writing either from the command line asks no capability and no step-up, as every other host act
  does not; the same writes from a governed device are `fleet` acts, and the grant is what bounds them.
- **A step-up is per device and per app session, and bounds nothing about what the confirmed act does.**
  Within its window a step-up covers any number of `configure` acts and any number of `terminal.use`
  streams. It says "the person holding this device agreed recently", not "this particular diff was read".
  The per-change confirmation that bound an act to one staged change is gone, and the fleet's apply and
  sign-in now rest on the window alone.
- **A remote warden can never step up.** A step-up is a passkey held by a paired device, and a warden has
  no device, so `warden.configure` and every other step-up demand is unreachable to it from off the host.
  It is named here so nobody reads the refusal as a fault.
- **`configure` has no route of its own for `terminal` or `browser`, and one READ for `pairing`.**
  Those subsystems have no host settings the API can change today, so their configure axis governs
  whether a remote caller may re-grant that capability — and, for `pairing`, whether it may read the
  security log (`GET /v1/audit`, see [audit.md](audit.md)). It is not decoration — it is the
  coarse switch's own lock. `filesystem.configure` also gates `POST /v1/projects`, because registering
  a project may create a directory, initialise Git or clone a repository at an arbitrary absolute host
  path. Like the real host-changing routes governed by `fleet.configure` and `warden.configure`, this
  remains permissive by default and does not govern the host's own command line.
- **Project folders can be anywhere on the disk, and a place outside the owner's home is `filesystem.configure`.**
  The home fence is gone (owner decision, &F6061): a project, the folder picker and the repository scan are judged by a
  skip list on the REAL path instead (other users' homes, `/proc` `/sys` `/dev` `/run`, the nix store, private folders,
  another disk), not by "is it under the home". Reading below the home stays `filesystem.use`. Reading ANY place
  outside it — `GET /v1/projects/folders?path=/…`, `GET /v1/projects/:id/repos` and the three file-index routes
  below, when the project folder (as registered, or where a link makes it really resolve) is outside the home — also
  asks `filesystem.configure`, so a use-only or `--limited` device cannot map the disk, and a remote device needs
  the passkey step-up that registering a project already needs. The decision is made once per request, and admission
  comes before any listing, scan or file-index cache access (for a spelling inside the home the canonical path is
  resolved first, to ask where the folder really is; that reads nothing of it). What a refused caller gets differs by
  route: the folder picker and the three file-index routes answer the gate's `403`; the repository scan answers `200`
  with the project's **saved** repositories and `truncated: true` and scans nothing (only the gate's own `403` becomes
  that answer). The owner's `fy` with the admin token over loopback is ungoverned, as everywhere; a call the daemon
  cannot decide is refused (`503 folder_gate_unavailable`), never read on a guess.
- **The project file index (`GET /v1/projects/:id/files`, `…/files/status`, `POST …/files/rescan`) is
  `filesystem.use`**, at the `operator` minimum, `caller: person`, `noStore`, audit skipped (a read of file NAMES;
  the rescan rebuilds an in-memory list and writes nothing on the host). It returns names, never content, and drops
  secret-looking names. What it means, what it caps and what it cannot promise is [project-index.md](project-index.md).
  Declared here: **a use-only device reads file NAMES across a project registered at or below the home**, so registering
  the home folder itself widens what every such device sees; the app warns before it is registered, and
  `filesystem.configure` (which registering already needs) is the only gate on that choice. Registering `/` or `/home`
  does **not** widen it: those are outside the home, so the three file routes refuse a use-only device with the
  outside-home gate's `403` (the file routes never answer a partial index for a refused caller).
- **The repository worktree list (`GET /v1/worktrees/repo`) declares `filesystem.use`**, at the `operator` minimum,
  `caller: any`, `noStore`, audit skipped. Only a proved paired device gets the passkey-free projection: reachable
  checkouts inside registered project roots that are themselves inside the owner's home, by real path as well as name.
  The project folder and common directory must also lie inside those roots. Registering `/` or `/home` does not authorize
  use-level disk mapping. An unavailable path or registry proves nothing; an unresolved registered root excludes only
  that root, leaving healthy projects readable. All three selectors (`?project=<id>`,
  `?moveProject=<id>&commonDir=`, `?commonDir=`) obey the same scope; the project forms resolve the registry before reaching
  the disk. Unknown projects are `422`; missing or conflicting selectors are `400`.
  Outside or unreachable rows are omitted BEFORE inspection, occupancy and counts, including their branch/head facts;
  `total` and `truncated` describe only authorized rows. The projection supplies no move offers (those probe and expose
  destination paths), never reconciles an interrupted move and never writes the registry or repairs Git metadata.
  Tracked, non-main scoped checkouts retain the app's Move control. Pressing it explicitly requests this repository's
  `full=1` view through the existing passkey flow before showing the daemon's reviewed destination; applying the move
  remains a separate configure POST. A refusal leaves the scoped rows visible.
  **A full listing (`full=1`), a repository outside this scope, or any credential other than a paired device requires
  `filesystem.configure`**. A governed caller must atomically claim a live step-up before any external read; two admitted
  requests cannot reuse a single zero-window proof. Remote admin credentials have no device proof and remain refused.
  An ordinary paired-device read of a project INSIDE that scope stays on the safe projection without being prompted and
  never spends a held proof, even when the device holds configure and a live step-up; requesting the full view requires
  explicit `full=1`. A plain read of a project registered OUTSIDE the scope (its folder or recorded common directory is
  not under a registered root within the owner's home, or does not resolve) is an external read: it asks
  `filesystem.configure` and, when a live step-up is held, claims that proof, exactly as it did before and as `full=1` does.
  A full project GET **can write**: it reconciles durable move intents, updates the registry and may run `git worktree repair`,
  then supplies move offers. Full output can retain unreachable rows with Git's facts and `live.undetermined`.
  Refusal wording describes the full/external read and recovery; missing governance is `503 repo_list_gate_unavailable`.
  All existing pinned-directory, repository-membership, symlink and redirected-`commondir` defenses still apply. Git proves
  the common directory before listing; each included checkout proves membership before inspection. The request scope
  is checked before opening each checkout's `.git` or pointed-to metadata directory, before Git starts, and again on
  reinspection; the host's broader filesystem roots do not substitute for that check. At most 500 rows.
  The owner's `fy` with its admin token over loopback is ungoverned and retains the full list and recovery. Every worktree
  WRITE (`POST /v1/worktrees`, `…/adopt`, `…/move`, `…/remove`) stays `filesystem.configure`.
- **Tidy worktree verdicts (`GET /v1/tidy/worktrees/:project`) also ask `filesystem.configure`** because they expose
  the repository worktree list above, including paths outside the project folder. The read changes no registry or
  checkout and fetches no Git refs. `POST …/remove` and `POST …/clean-merged` are `filesystem.configure`, operator,
  any caller, no-store, audited as `worktree.removed`. Both take `worktrees: [{ path, identity }]`, re-read each branch's PR
  through Pulls and repeat the local safety check. Only positive merged evidence with an exact local/merged head
  match can authorize the existing managed/adopted removal service; no discard or unpushed override is passed.
  The reviewed registry row, full branch ref, checkout device/inode and head must still match inside the lifecycle.
  Only Tidy receives the narrow removal port; it requires head and identity and accepts no loss controls. The final
  pinned check also requires the attached branch and no ignored/untracked files. Branch deletion compares the proved
  head atomically, retaining a ref that advanced. None, unknown and failed reads keep the worktree. Main, detached
  and unadopted checkouts are always kept. K1's final pathname-swap race remains deferred; this adds no kernel operation.
- ~~The audit journal has no read surface.~~ **Closed.** `GET /v1/grants/audit` and
  `fy daemon config history` (alias `log`) read the tail of `state/grant-audit.jsonl`. The read is
  `admin` scope rather than the grant read’s `warden`, because it names DEVICES; it is bounded to a
  64 KiB window of the file and the newest 50 records; and a line it cannot parse is **counted and
  reported**, never dropped — a truncated or tampered journal must not read as a clean history.
- **The daemon's fleet event stream (`GET /v1/events`) asks `fleet.use`** (c58-sec1; it was ungoverned, on the
  reasoning that the UI depends on it). Its journal frames carry free text — a ferret's question to the owner, a stop
  reason, the harness conversation id — and the session list it feeds is itself `fleet.use` now, so a device with
  fleet use narrowed away has no session list for the stream to break. A ferret's own credential is unaffected.
  Its `live` frames (`?live=1`, a working turn's verb, clock start and token counts) are read off
  the same pane and transcript `GET /v1/ferrets/:ferretId/snapshot` and `/logs` already return at the same
  `operator` minimum, so they widen nothing.
- **The transcript image route (`GET /v1/ferrets/:ferretId/transcript-images/:handle`) reads the same
  transcript as `/logs`, at the same `operator` minimum, and widens nothing.** It carries no
  capability of its own and is not `noStore`, exactly like `/logs` — an image is bytes of that
  transcript the log already summarises as a marker, so whoever may read the log may fetch the image.
  A handle only names a record the daemon re-parses with the session's own harness parser; it can
  never address arbitrary bytes of the file, and a handle outside that transcript is a 4xx with a
  code. The image is served as `private, max-age=31536000, immutable` with a strong etag, so a
  browser keeps it per device.
- **The log page route (`GET /v1/ferrets/:ferretId/log-page`) reads the same transcript as `/logs`, at the
  same `operator` minimum, and widens nothing.** It is the chat's tail and every page of history older
  than it, rendered and scrubbed exactly as `/logs` is, so whoever may read the tail may scroll back
  through the rest. Its `start` is a byte offset into the transcript and its `file` an opaque digest of
  the file's path and identity — positions, never content, and never the path itself.
- **The chat search route (`GET /v1/ferrets/:ferretId/conversation-search`) reads the Tail's log, at `fleet.use`, and widens
  nothing.** It searches the same rows scrolling back shows, newest first. The daemon masks each candidate row with the secrets
  known now and only then decides a match, and the snippet is cut from the masked text, so the search cannot be used to ask
  whether a secret value appears in the conversation, and no snippet carries one.
- ~~Web Push enrolment is governed by `pairing`.~~ **Closed by B5.** A device enrolling **itself** — reading
  the key, enrolling, listing and un-enrolling its own enrolments — needs no capability and no step-up,
  because it grants nothing: it lets this daemon reach the device that asked, and only it. A default
  device (`fleet.use` only) therefore still gets alerts. Seeing every device's enrolments, or revoking one
  another device filed, is device management and is decided by `pairing.use`, asked of the same grant
  layer every governed route is decided by. A caller on the host sees all of them.

  **Saying an agenda item was opened is `fleet.use`** (`POST /v1/push/seen`, [notifications.md](notifications.md#when-an-alert-is-cleared)).
  It takes that item's alerts down on the owner's other devices and answers only the tags it named, never an
  endpoint or an item's words. It reveals nothing, but it changes what the owner's other phones show, so it is
  governed rather than open; every default device holds `fleet.use`. The device it skips is the caller's own, read
  from the credential.

  **The honest cost, stated rather than discovered:** switching `pairing` off for remote callers no longer
  stops a paired device enrolling itself for notifications. That is the intended shape — notifications are
  not a credential — and revoking the device still takes its enrolments with it. Enrolling still needs a
  passkey step-up from a governed device, and the endpoint must be a browser push service: the host sends
  requests to it ([design/zero-trust.md](design/zero-trust.md) B5).

- **The secret routes needed no capability before B5**, so a device paired before it could run a command
  with a stored secret without the operator ever being asked. They now demand `secrets` (see the capability
  seven section); a device paired before B5 reads as the default, `fleet.use` only, so it lost that access
  on upgrade and must be widened deliberately.

- **An MCP App's tool call needs `fleet.use`, and then asks the ferret's own permission layer; the consent sheet is not a grant.**
  The Ferretry harness's `POST /v1/ferrets/:ferretId/apps/:sha256/call` ([ferretry-harness.md](ferretry-harness.md#mcp-apps)) is
  `fleet.use`, a person's call, and needs an unlock from a governed device. The "Allow this tool" sheet is drawn by the page and
  is only a convenience. **Closed:** the agent now turns every app `tools/call` into its own `session/request_permission`,
  on the ferret that showed the app, so a device posting the route directly (**including one paired with `fy pair --limited`**)
  no longer goes around the ferret's permission mode, and the ask is recorded like any other tool's ask (under `ask` a person sees it, and so does the Warden's view of a held ferret; under `allow-once` it is only the automatic "chose" line in the transcript). **What is left, exactly:**
  the answer is the ferret's own mode's. A ferret on `ask` shows its person the ask and nothing runs without their allow; a
  ferret on `allow-once` (the default of both Ferretry modes) allows it at once, as it allows its own tools, so on such a ferret **`fleet.use`
  on a device still means it can run every app-visible tool of the MCP servers that ferret has connected**, with the person's
  attention only where the ferret's mode puts it. **An ask ends with its request:** the daemon waits 120 s for the whole call, and the
  agent ends its ask 35 s early (the 30 s call's own time and a 5 s margin kept back), so a question left unanswered is refused,
  never allowed late, and a tool the app was told had failed never runs. **One app ask is held at a time:** while one is held, a
  second concurrent app call is refused, the same way the runner refuses a second held question of any kind. The call is bound to the server that served the app, and it is recorded
  (`ferretry-harness.app-called`, the ferret and the tool name). The tool's `app` visibility is checked only by the agent: the daemon
  has no tool list.

## Installing from a catalog file

Catalog installs use the same split as the session MCP add below: `filesystem` governs a write into a
project folder and `fleet` governs a runtime write, each with a preview (`use`) and an apply
(`configure`). The nine routes are listed in [registry.md](registry.md#installing-from-a-file). An
apply from a governed caller demands a fresh step-up proved for the act `registry-install`
(`STEP_UP_ACTS.registryInstall`), claimed at admission and not given back, for every install and every update,
**Replace** (overwriting your own edits) included: a preview with `replaceEdited` is a read and needs none, its apply
needs the passkey. Removing needs only the capability. Stay / Skip (`PATCH /v1/registry-installs/project/:installId`
under `filesystem.use`, `…/runtime/:installId` under `fleet.use`) records a choice about future versions and touches no
file, so it needs the capability only, no passkey. A ferret may preview and list but is refused an install or a remove, whatever its
grants say.

## Adding an MCP server for one ferret

Actions › Add MCP server… writes in one of two places, and each is governed by the capability that
already owns that place. A route declares exactly one capability, so each scope has its own route
(`packages/daemon/src/lib/runtime/mounts/session-mcp.ts`):

| Route                                                    | Capability             | What it does                                                                                                                                                                                                                                         |
| -------------------------------------------------------- | ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /v1/ferrets/:ferretId/mcp`                          | `filesystem.use`       | lists the project `.mcp.json`'s servers, or why there is none                                                                                                                                                                                        |
| `POST /v1/ferrets/:ferretId/mcp/project/preview`         | `filesystem.use`       | the diff a project add would make, and the file's etag; writes nothing                                                                                                                                                                               |
| `POST /v1/ferrets/:ferretId/mcp/project`                 | `filesystem.configure` | writes the previewed change into the repository's `.mcp.json`                                                                                                                                                                                        |
| `POST /v1/ferrets/:ferretId/mcp/servers/approve/preview` | `filesystem.use`       | the exact command or address a project `.mcp.json` server would run, its `headersHelper` command and the VALUES of loader variables (variable names only otherwise), with a digest of the whole entry; an ambiguous entry is refused; writes nothing |
| `POST /v1/ferrets/:ferretId/mcp/servers/approve`         | `filesystem.configure` | approves that ONE server: its name into `enabledMcpjsonServers` of the project's `.claude/settings.local.json`; a person's act, refused when `.mcp.json` no longer matches the preview's digest                                                      |
| `POST /v1/ferrets/:ferretId/mcp/login/preview`           | `fleet.use`            | the runtime, profile and ferret count a login add would reach                                                                                                                                                                                        |
| `POST /v1/ferrets/:ferretId/mcp/login`                   | `fleet.configure`      | adds an MCP component and appends it to the runtime's profile                                                                                                                                                                                        |

- **`filesystem.configure` now also gates a project `.mcp.json` write.** It is a write into the
  person's repository, so it lands only at the root of a folder the daemon already knows — a
  registered project or a managed worktree, the longest one holding the ferret's folder. A ferret
  anywhere else has no project scope. The write is a compare-and-swap against the etag the preview
  showed, never follows a symbolic link, and keeps the file's mode. A governed caller confirms it with
  the same passkey step-up every `configure` act needs.
- **`fleet.configure` gates the login add**, which is two reviewed changes (`component.put`, then
  `profile.put`) applied through the same catalogue service and governance as Settings › Machines, so
  it is not a second way to change the fleet.
- Both adds are recorded in the security log as `fleet.configured` (`action: mcp-add`, with `scope`),
  naming the session and the server, never its command, address or environment. The previews are not.
- No secret value crosses either route: a project file may reference `${NAME}`, a login may reference
  `${secret:NAME}`, and a value that looks like a raw key is refused by both ends.

## Owner device time-zone report

`POST /v1/usage/time-zone` is a person-only `fleet.use` route. The normal device grant and machine unlock apply;
there is no configure gate or extra passkey act. The handler also requires the kernel-stamped `device` principal,
so a member, connector, ferret or host/admin API call cannot claim an owner device’s location. Its strictly parsed
body contains only an IANA `timeZone`, kept in Usage's own runtime state (`state/usage/reminder-zone.json`): the route
holds no config writer, so it never writes `usage.yaml` and can never be a background path to removing a budget key
through Gate's loosening hold. The app reports only on foreground use (page visible and focused, or an input), never on a
reconnect, from its background client, so a locked machine never prompts merely to save a reminder fact and an idle
device does not move the prompt. A limited (`fleet.use`-only) device may report: only the prompt time moves. No
budget reads this fact; the budget's separate `timeZone` keeps its loosening hold for every set, change or removal.

## Owner reveal and export

The every-caller acts `reveal-value` and `export-accounts` each require a fresh, single-use passkey
for exactly one staged subject, even on an unlocked device, with `stepUpOnActions` off and **in a test build**.
Their routes carry `boundProof` on the capability demand: admission still asks the grants, the device and the unlock but asks and spends
no generic step-up, so the browser is asked exactly one passkey, the one bound to the staged reveal (with the per-act confirmation on or
off, a step-up current or absent, and a window of zero minutes).
Only governed paired devices holding `fleet.configure` (Accounts) or `secrets.configure` (Vault)
qualify; host admin tokens and ferret credentials are refused before a body read. See
[the exception's six rules](secrets.md#the-owners-reveal-and-export).

`export-accounts` stages the sorted account ids and the seed/recovery inclusion flags. Its `ax_…`
subject contains their SHA-256 digest and a random single-use nonce. The digest is metadata only;
it never enters audit or notifications. An export proof cannot reveal a field or export another
selection, and revocation ends both outstanding reveal and export stages.
