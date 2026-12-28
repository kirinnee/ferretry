# Process bus

**The one wire between the daemon and every process it hosts.**
A Tail host, a Work host and a code plugin all speak it.
Later, background jobs and terminals will too.

- **Fixed now (CORE-30a):** the frames, ids, versions, limits, grants and error sentences.
  They are types in `packages/core/kernel/contract/bus/`, imported as `@ferretry/kernel/contract/bus`.
- **Built (FT-2):** the engine and the byte transports (`MessagePort`, stdio pipes, a socket), in `packages/core/kernel/bus/` (imported as `@ferretry/kernel/bus`): [what the engine does](#what-the-engine-does), [what the transports do](#what-the-transports-do).
- **Built (FT-3):** launch in a slice, hello checks, grants from the manifest and the crash supervisor, in `packages/core/kernel/host/hosted/`: [what hosting does](#what-hosting-does).
- **Built (FT-4, `host/link/lib/forward.ts`, [§18](relay-protocol.md#request-ids-across-the-link)):** the host link, the process bus over a sealed session to a process the daemon did not launch: [relay-protocol §18](relay-protocol.md#18-host-link).
- **Not built yet:** the reconnecting link (FT-4), and anything that starts the supervisor at boot (the Tail host's own PR).
- **Build on it now:** CP-3 (`@ferretry/plugin-sdk`) can write against these types today.

## The rules

1. **One version.** Protocol `1` and the program's build hash. Any mismatch is refused, with a sentence.
   No negotiation and no older reader. Changing a frame bumps the number.
2. **Exactly once.** The caller picks the request id and keeps it.
   Sending the same id again gets the first answer back. Ids are per caller.
3. **Never blocks.** Every cap answers at once (`busy`, `too-large`). Nothing queues without a bound.
4. **Nothing ambient.** A process gets only what the host granted in `welcome`.
5. **Errors are values.** Each is a fixed code and a fixed sentence.
   An error never throws across the wire and never carries a lower layer's text.
6. **The transport is a port.** It can be a `MessagePort`, stdio pipes or a socket. The engine never knows which.
7. **No names in core.** A process kind is an open string the host registers.
   The kernel names no plugin, no runner and no tmux.
8. **No secrets on the wire.** No frame carries a secret value, a device key or a pairing code.
   The type refuses any API that could (see [No secrets](#no-secrets)). One declared exception: the MCP sign-in token the daemon
   hands its wrapper in this machine's own Tail host.
9. **Acts are fenced.** Input, control, stop and kill name the launch they are meant for.

## Who a process is

| Field      | Meaning                                                                           |
| ---------- | --------------------------------------------------------------------------------- |
| `kind`     | What it is (`tails`, `work`, `plugin-host`, …): registered, open                  |
| `owner`    | The plugin it works for. Its grants come from that manifest                       |
| `instance` | Which one of that kind and owner (`main`, one per plugin, …)                      |
| `epoch`    | This start. Grows within a supervisor; [restart caveat below](#what-hosting-does) |

The build hash is this `fyd`'s for a kernel process.
For a code plugin, it is the hash of the approved bundle.
So an approval covers exactly one hash.

## Frames

| `t`             | Direction         | Carries                                                                                  |
| --------------- | ----------------- | ---------------------------------------------------------------------------------------- |
| `hello`         | process → host    | protocol, build hash, identity (a linked host's instance must be the id its key proved)  |
| `welcome`       | host → process    | grants, host methods it may call, limits (beat per kind), crash budget                   |
| `refused`       | host → process    | code + sentence, then close                                                              |
| `req`           | both              | **id + caller (required)**, method, body, deadline, `fence` on a fenced method           |
| `req` (host)    | host → process    | the same, plus the host-stamped `principal`; a process's `req` has none                  |
| `res`           | both              | **id + caller**, result or error, `replayed`; a process echoes the request's `principal` |
| `cancel`        | both              | **id + caller**; the host adds the request's `principal`                                 |
| `evt`           | both              | topic, body. No id and no answer                                                         |
| `stream-open`   | follower → server | stream id, caller, topic, `from`, credit window                                          |
| `stream-item`   | server → follower | version, body                                                                            |
| `stream-reset`  | server → follower | version, one bounded page, `more`                                                        |
| `stream-credit` | follower → server | `n` more items                                                                           |
| `stream-end`    | server → follower | done, or an error                                                                        |
| `stream-close`  | follower → server | stop                                                                                     |
| `beat`          | process → host    | a rising number, every second                                                            |
| `unwell`        | process → host    | "restart me" (counts as a crash)                                                         |
| `drain`         | host → process    | finish in-flight work, take nothing new                                                  |
| `drained`       | process → host    | done, exiting                                                                            |

Nothing else may cross before `welcome`.
A frame that does not parse closes the bus (`malformed`).

## Exactly once

Each method declares its effect. There are only two kinds:

- **`none`**: it changes nothing. A repeat within the answer memory (1,024 answers or 60 s) gets the first answer.
  After that, it simply runs again.
- **`ledgered`**: it changes state. The handler writes the request id **in the same transaction** as the change.
  This is the CORE-6d model: the id goes into the worker-db `requests` row.
  A repeat after a crash, reconnect or restart finds that row and returns the first result.

A ledgered handler cannot answer without the store's `LedgerReceipt`.
So the type itself refuses a write that skips its ledger.
There is no "memory only" effect: that would not be exactly once.

If the other side dies before answering, the call answers `closed`.
Send the **same id** again. A ledgered method never runs twice.

The same id with a different body answers `conflict`. The first request stands.

## Callers

Every request names its **caller**: the plugin the host asks for, or the process's own owner.

- The host stamps the caller. A plugin cannot speak for another.
  A process may only name its own owner.
- Ids, the answer memory and the caps are kept **per caller**. Two plugins never collide.
- One caller may hold at most 16 requests and 128 streams.
  Past that, only **that** caller gets `busy`. Everyone else still gets through.
- Each call has its own deadline. Each stream has its own credit.

## Fences

An act that changes a running thing (input, control, stop, kill) is a **fenced** method.

- The call must name a `fence`: the target and the generation the caller last saw.
  For a ferret, that is Ferrets' launch generation. It goes up on every launch and move.
- The type refuses a fenced call without one.
- The host compares it with the current generation **before** the request crosses.
  A stale one is refused with `stale-fence`. A relaunched or moved ferret never gets keys meant for the old one.
- The host reads the current number through a `BusFenceReader` port, which the target's owner provides.
- A fence is not a stream epoch and not a process epoch. It fences the target, whatever process serves it.

## No secrets

**No frame carries a secret value, a device private key, a pairing code or a session key.**

- A type that holds one is branded `Unsendable`.
  An API that could carry one anywhere (request, answer, event, stream item, at any depth) does not type.
  `BusPeer`, `BusHandlers` and `BusEmitter` all refuse it.
  This is **compile-time only**: a brand cannot be seen at run time, so the engine has no runtime guard.
- Masks are a port: the process gets Vault's keyed matcher, never a value.
- A secret is used only by the host, through Vault's `use`. A process gets what a secret does, not what it is.
- `welcome` has no field for a secret.

**The one exception, declared.** `mcp.wrapper.send` carries a `token` command from the daemon to the Tail host the daemon itself launched
(same user, same machine), to reach a wrapper's stdin. It is local-only (a host linked from another machine is refused on both sides), it
answers `null` or a fixed sentence, and the engine and transport buffers that hold the frame release it at the answer or the close. The
exception is described in [secrets.md](secrets.md#the-third-exception-a-different-shape-the-daemon-hands-a-servers-token-to-its-wrapper-in-this-machines-tail-host);
the peer the MCP plugin sends it through is the **joined port** below.

**GAP:** the check is as good as the brand. Vault and Gate mark their value types `Unsendable` in their own PRs.
Until then, a plain `string` holding a secret is not caught by the type. Review is the check.

## Streams

- Every item has a version `(epoch, seq)`. It is the same shape as a Device Sync version.
- The epoch belongs to the **data**, not the process.
  It changes when a Tail log is rebuilt (CORE-31), not on a restart.
- A follower resumes from the last version it holds. It drops any item at or before that version.
- **Too old, or from another epoch** → one `stream-reset`: the state at a version, in one page of at most 256 KiB.
  `more` says older state exists. That is read by a request, never pushed. There is never a silent gap.
- **Credit:** the server sends only as many items as the follower granted.
  A slow follower slows its server, never the daemon.

## Limits

All numbers are guesses (G) until CORE-30 measures them. The host sends them in `welcome`.

| Limit              | Default              | Over it                                     |
| ------------------ | -------------------- | ------------------------------------------- |
| frame size         | 1 MiB                | bus closed `too-large`                      |
| requests in flight | 64 (16 per caller)   | `busy` at once, for that caller only        |
| deadline           | 2 s                  | `timeout` (a caller may ask up to 30 s)     |
| stream window      | 256                  | the server waits for credit                 |
| open streams       | 512 (128 per caller) | `stream-end` with `busy`                    |
| reset page         | 256 KiB              | the page is cut, `more: true`               |
| heartbeat          | 1 s (per kind)       | 5 missed → the host ends it, counts a crash |
| drain              | 5 s                  | the host ends it (not counted)              |
| hello              | 5 s                  | the host ends it                            |

`send` on a transport never waits.
`full` means hold the frame and send it again on `onDrain`.

## Grants

`welcome` hands over four things. A process gets nothing else:

- **hostMethods**: the names of the host methods it may call, see [Code plugins](#2-host-methods-named-and-checked).
- **roots**: read only, paths the host resolved inside the owner's declared roots.
- **masks**: Vault's keyed matcher (digests under a per-boot key, never a value), refreshed on change.
- **state**: the owner's own declared state files.

There is no network grant in protocol 1.

**GAP:** a grant says what the host hands over, not what the process can reach.
Keeping it in is the jail's job (CP-S1, CP-5) and the slice's (CORE-30).
A process run without a jail is not sandboxed by these types.

## Crashes

- A crash is an exit the host did not ask for, missed beats, or `unwell`.
- **3 crashes in 10 minutes** → the host **parks** the process.
  It rests 5 minutes and is then tried again with a clean slate, for as long as it takes (an owner start tries at once).
  While it is parked every request to it answers `parked`, the daemon log says so once per park, and `fy doctor` shows it as failing.
- A drain, idle stop or owner stop never counts.
- `ProcessStatus` gives the state, the budget and the last exit (a host sentence, never the process's output).

## Code plugins: what fills each gap

The code-plugin lane (CP-3 SDK, CP-5 jailed host) read this contract and found five gaps. Each is filled here.

### 1. Ledgered writes from a process

A process holds no receipt minting of its own: only the owner's store makes a `LedgerReceipt`.
So a process writes through ONE host method: `state.mutate`.

- `peer.call(requestId, 'state.mutate', { ops })`. The call's own request id is the ledger key. There is no second id.
- It runs in the owner's worker-db (the CORE-6d store): the ops and the `requests` row go in **one transaction**.
- The host's handler returns the `LedgerReceipt`. The process gets only the result (`{ applied }`), never a receipt.
- A repeat after a crash or a reconnect answers the first result. Nothing runs twice.
- Typed in `host-methods.ts`: `HostApi`, `StateOp`, `StateMutateResult`.

### 2. Host methods, named and checked

The host API a process may call is a fixed list of **host methods** (`HOST_METHODS`):
`fetch`, `spawn`, `secret.use`, `config.read`, `events.emit`, `events.subscribe`, `jobs.schedule`, `jobs.cancel`,
`state.read`, `state.mutate` and `redaction.mask`.

- `welcome` lists the ones **this** process may call (`hostMethods`), from its owner's manifest. There is no default of "all".
- Each call is checked against the manifest: `fetch` only to declared hosts, `spawn` only declared programs,
  `secret.use` only declared secret names.
- A call outside the list, or outside the declaration, answers `not-granted` **as a value** at call time. It never throws.
- `secret.use` takes a secret **by name**. The value goes into the child's environment and never crosses the bus.
  Its answer type has no field that could hold one, and `Unsendable` still guards the whole API.
- Every method that changes something outside the process is `ledgered`: `fetch`, `spawn`, `secret.use`,
  `events.emit`, `jobs.*` and `state.mutate`. `config.read`, `events.subscribe` and `state.read` are `none`.
  CORE-30 may narrow which ones it ledgers. The contract starts strict.
- `redaction.mask` (`none`) is how a process that must never hold a secret in the clear (the Tail host, before it writes the
  tail log) gets text masked: `{ ferret, texts }` (at most 256 texts and 512 KiB, `REDACTION_MASK_LIMITS`) answers `{ masked, partial }`, the
  texts with every known secret replaced, and the same texts with the last characters that could still begin a longer secret
  held back. The daemon keeps no copy of the texts. It masks with the daemon's whole redaction set, not the named ferret's own
  (**declared GAP**: the vault scope seam, #3793, is not on this base, so the ferret is carried and checked but does not
  narrow; a wider set masks more, never less). Any refusal or failure is an answer that says no, never a reply with an unmasked
  text, and the caller then logs nothing (the Tail host's masks-unavailable state).

### 3. Principal

Every host → process request carries a host-stamped `principal`:
`{ kind: 'owner' | 'device' | 'agent'; deviceId?; ferretId? }`.

- Ids only. No key, no token, no secret, so it is safe on the wire.
- The process cannot set it. Its own requests have none (`principal?: never`), and the types refuse a forged one.
- It is part of the id space: ids, answers and cancels are matched by **caller, principal and id**. A process echoes the
  principal on the `res` it sends, and the host adds it to a `cancel`, so two principals of one plugin may both send `"1"`
  (an MCP client's ids) and each gets its own answer: no replay across them and no `conflict`. The caps stay per caller.
- A handler reads it from its request context (`BusRequestContext.principal`).
- Typed as `HostPrincipal` and `HostRequestFrame`.

### 4. Blue/green

Two live processes of one kind and owner may run **different build hashes** at once, by taking two `instance` names
(say `blue` and `green`).

- Each instance has its own epoch counter, its own launched build hash and its own caps.
- A ledgered request replayed after the switch answers from the **shared** `requests` row (CORE-6d).
  That row is keyed by caller and request id, not by process. So it never runs twice, whichever instance serves it.
- A `none` method's answer memory is per process. After the switch it may restart, and the call simply runs again.

### 5. Heartbeat per kind

The beat is per **kind**, not one number for every process.

- The host's kind registry provides `BusKindHeartbeat.heartbeatFor(kind)`.
  The host copies the answer into `heartbeatMs` and `missedBeats` of that process's `welcome` limits.
- A plugin host may get a looser beat. It stays inside `BUS_HEARTBEAT_RANGE` (250 ms to 10 s, 2 to 10 misses).
- A kind changes nothing else in the limits.

## What the engine does

The engine is library code. Nothing boots it yet. It implements the frames above as written: **no new frame**.

- **Answers.** The memory is per caller: 1,024 answers or 60 s, at most 64 KiB per answer and 1 MiB per caller.
  A bigger answer is not kept, so a repeat of it runs again (allowed for `none`; a ledgered method's store row answers).
  A `timeout`, `busy` or `closed` is never kept: the same id may be sent again and must run.
  A repeat of a request that is still running adds nothing; its one answer is on its way.
  A repeat is looked up **before** the fence is checked, so it gets the first answer even if the target has moved since.
- **Caps.** 16 in flight and 128 streams per caller, 64 and 512 in all. The key is the caller and the id together,
  and the host refuses a process that names another owner, so no caller can fill another caller's slots. That holds
  for a `stream-open` too: one that names another caller than the process's owner is answered `stream-end` `not-granted`
  and no source is asked, so a host source can trust the `caller` it is handed.
- **Caps count answers, not work.** On a `timeout` the slot and lane are freed at once. A handler that ignores its
  `signal` keeps running, and a repeat of the id runs again. **Handlers MUST honour `context.signal`**; otherwise hung
  handlers can exceed 16 per caller.
- **Lanes.** A method may name a `lane` (`send`, `stop`, …) in the engine's method table. Each lane has its own cap.
  A full `send` lane answers `busy` and never delays `stop`. The 16 per caller is shared across lanes, so **the wiring
  (FT-3) must size `send` below `maxInFlightPerCaller`**; otherwise 16 hung sends make the caller's own `stop` answer `busy`.
  A `stop` still queues in order behind frames already held for the one transport.
- **Credit.** A stream holds no buffer. The source is read by version, and an item the transport could not take is read again.
  A follower that grants no credit stalls its own stream only.
- **Beats and crashes.** The host counts a beat only when its number rises, and any other frame of the process as a sign of
  life too: beats are never held, so a process with much to send drops them for seconds while its other frames arrive.
  `missedBeats` looks in a row without either closes the bus `missed-beats`. `CrashBudget` is the 3-in-10-minutes rule; `parkedPeer` answers `parked`.
- **Nothing blocks.** A transport that is `full` gets an outbox of 256 frames **or 8 MiB** (eight maximum frames),
  whichever comes first, then the bus is closed with the `overflow` code. That is a local close, not the other side
  ending it. **The host's supervisor counts it as a crash anyway** (FT-3, decided on purpose): on the host's side it means the
  process stopped reading, so a restart meets the same wall, and an uncounted `overflow` would restart for ever without reaching the park. Events, beats and stream items are never held.
- **Ids are matched by caller, principal and id.** The host link forwarder stamps every outward request, reply and stream id with its trusted crossing name and routes inward exchanges only to that name (relay protocol §18). The parser keeps the full raw request-id budget (128 characters) and stream-id budget (64), with one bounded 64-character namespace in addition. The engine reads an id as opaque text.

## What the transports do

A transport carries length-prefixed frames as bytes and nothing else; it holds no policy.

- **MessagePort.** A worker's port never waits on a write. **It never reports a close**: a dead worker is noticed only by
  its missed beats (about 5 s at the default beat), not at once. A port peer is a worker the host launched itself.
- **Stdio and socket.** The adapters open **no listener** and no TCP. The socket's path, its `0600` file and `0700`
  directory permissions and any check of who connected are **not here**: the code that creates the socket (FT-3, and
  FT-4 for a remote host) owns them. The adapter cannot enforce them.
- **Stdio failures.** Read, write and flush failures close a link once. Both pipe directions keep their stream-error
  handlers through teardown, including a late `EPIPE`. The spawn adapter ignores the child's stderr (never piped, so never read) and attaches its process `error` listener before it touches any pipe, so a start that runs out of descriptors rejects instead of killing the daemon.

## What hosting does

`fyd tails` and `fyd work` are the daemon's own program run as a hosted process. A hosted process says hello, beats, drains when
asked, and runs the **program** its word names: a package that owns a word writes `<package>/tail/hosted.ts` (a
`HostedProgramFactory`), the generator lists it in `kernel/src/generated/hosted.ts` and the kernel names no package. The
program gets `HostedProgramContext` (the clock, `host` to call the daemon, `announce` to emit an event, every plugin's tail
half and the environment the daemon wrote for it) and supplies the bus engine's methods, handlers, streams and lanes. The code is
`host/hosted/`. At boot the kernel starts the one `tails` program a manifest owns (`tail.hosts`; two owners start nothing) and hands
that plugin alone the read-only `kernel.hosted` port (`peer(kind)`, `onState(kind, listener)`); `FYD_HOSTED_STATE` names its
state folder (`0700`).

**The joined port.** A plugin that does not own the word may _join_ it: its manifest says `tail: { joins: '<word>' }` (a typo, or a word
it owns itself, fails at generation). `portFor(plugin, joins)` then answers a peer confined to that plugin's own prefix (`<plugin>.`):
a call, an event or a stream outside it is `not-granted` and never heard, only the built-in plugins can join, and a host linked from
another machine (`tails@<id>`) is never reachable through a join, only this machine's own `tails`. The MCP plugin joins `tails` to run
its wrappers there.

- **Launch.** On Linux the process starts as `systemd-run --user --scope` in `<product>_<kind>.slice` with `MemoryHigh`, `MemoryMax`,
  `TasksMax` and `CPUWeight`. The exact scope is run around `true` first; if the user's manager refuses it, the process runs
  **unconfined and the plan says why** (`limits not enforced: …`), never a start that fails with no process. **macOS is a stub**: no launchd path is
  built, so it runs unconfined with a sentence that says so.
- **Identity.** The process learns who it is from one environment variable (`FYD_HOSTED`: kind, owner, instance, epoch, build). It
  repeats that in its hello. An epoch is at least the clock's millisecond count and always above this supervisor's last one.
  No persisted counter guarantees uniqueness across daemon restarts; wall-clock rollback can reuse an earlier epoch.
  Admission compares the hello to the identity of the child launched on its private pipe.
- **Executable build.** Before spawning, the supervisor independently checks the SHA-256 of the exact hosted executable
  in the plan (inside any scope wrapper) against the running daemon's executable hash, cached once at startup. Linux reads
  `/proc/self/exe`, so replacing the installed pathname does not change the running daemon's reference; other platforms
  use `process.execPath`. A mismatch refuses the launch with `fyd tails is a different build than this daemon; reinstall`
  (or `fyd work`). An unreadable hash refuses too. `status().buildCheck` carries `verified`, `refused` or the source-run gap.
  The hash is of the file at that pathname, taken just before the exec, so a window remains between hashing and exec; only
  someone with write access to the hosted binary can use it. The daemon fingerprints itself on the first spawn built, not at import.
- **Hello.** Checked in this order: parked, protocol, identity (kind, owner, instance), epoch (older → `stale-epoch`, newer → `unknown-process`),
  build, retained as a second check. A well-formed numeric protocol mismatch reaches admission and receives its specific
  refusal. The welcome carries the kind's beat pair, the grants and the host methods.
- **Grants.** A process gets only the host methods its owner's manifest `tail` half names, and `fetch`, `spawn` and `secret.use` also need the
  owner's `network`, `spawn` or `secrets` permission. No default of "all".
  The host holds the engine to that list: a host method that is not granted answers `not-granted` and its handler never runs, and a
  name that is not a host method answers `unknown-method`. Inside a granted method each handler narrows its own arguments (declared hosts,
  programs, secret names); the grant list does not.
- **Stop while starting.** An owner stop that arrives during the probe or the start waits for it, ends the new child if there is one, and
  settles as a stop: never counted, never restarted. Before hello it ends the live child immediately; during crash teardown it joins
  the child's exit and cancels the pending restart. An owner start during teardown joins that exit before replacing the child.
  Concurrent stops join one drain and its exit, without another drain deadline.
- **Confinement.** The latest plan's confinement is on the supervisor's status, so the sentence of an unconfined start (`limits not enforced: …`)
  is there for the doctor to show.
- **Crashes.** Every end the host did not ask for counts: an exit, missed beats (the hello timeout too), `unwell`, `overflow`, a refused
  hello and a broken wire. A stop on request never counts. A restart waits 1 s, doubling to 30 s, and **waits for the old process to exit first**
  (a new Tail host started while the old one was being torn down died on a locked database). The third crash in ten minutes parks it;
  it is tried again every 5 minutes.
  A pipe close gets a 1 s grace for the real exit code; a child still alive after that is ended and reaped as a counted `pipe-closed` crash.
- **Numbers (S4).** The Tail host's slice: `MemoryHigh` 1.5 GiB and `MemoryMax` 2 GiB (G: one worst-case probe-load peak was 1.31 GB, never run
  in a slice), the default beat (the longest loop stall seen was ~110 ms, M). Lanes `translate 5, send 5, approval 2, mcp 3, stop 4` (G): the lanes
  other than `stop` add up to less than the 16 per caller, so a caller's own `stop` always has a slot. The Work host's are below.

## What the Work host does

`fyd work` takes long work out of the daemon. Today that is one thing: a project's **file list and its search** (Projects owns the
word; the program is `packages/plugins/projects/tail/hosted.ts`). A list of 100,000 files read inside the daemon made it answer nobody for a third of a second.

- **It runs only while it is used.** The daemon's boot starts nothing. The first question starts it (a call waits at most 5 s for that), ten
  minutes without a question end it, uncounted, and the next question starts it again. There is one, never one per project. It ends
  with the daemon, also with one that is killed: its bus is its stdin.
- **Limits.** `MemoryHigh` 768 MiB and `MemoryMax` 1 GiB in its own slice, inside the 4 GiB the daemon keeps from the ferrets ([limits](ferret-limits.md)).
  It holds at most 400,000 names over all projects; the oldest list goes first. On macOS there is no slice, so only the number of names bounds it.
- **It judges folders by the daemon's own code.** The daemon names the places (its home, the owner's home, the worktrees folder, every plugin's
  private places) in `FYD_HOSTED_READING`, never on the command line, and only when the owner's manifest allows the owner the same reads.
  `context.reading` is then the `imports` root with the same fence, held folders that are read-only, and Git with exactly the questions of a file
  list (`TREE_GIT_READS`) in a held folder. No write, no other program, no other root.
- **The daemon believes none of it.** An answer has a fixed shape and a bounded length; a path that is not plainly below the project throws the
  whole answer away. Then the daemon looks at every name itself, on the disk as it is now and through a folder it holds: files, the largest
  folders and the nested worktrees alike. One it refuses is left out and not mentioned. Of a search only what passed is counted
  ("the first 50"), because the program's own count would tell somebody who types a private name that it exists.
- **Who may ask is decided in the daemon first**, at every request: the grant, the project, and that its folder is still the registered one.
- **When it does not answer** the daemon lists the project itself with small limits (20,000 files, 15 seconds). If that is not everything,
  the page says that the part that lists large projects is not running. A crash reaches nothing else: no chat, no terminal.

**GAP (source runs):** a development launch through Bun and a TypeScript entry has no compiled daemon executable to
compare. `status().buildCheck` explicitly declares that gap; hashing the Bun interpreter would not prove the script's build.
The hello build field still has to match `FYD_HOSTED`. A compiled daemon never takes this development exception for a
candidate interpreter/script launch: it refuses it.

## What the Tail host does (FT-7b)

The Tail host is the process `fyd tails` runs. Every ferret's tail lives in it: its translator, its runtime (FT-7a), a tap that reads its
transcript file, and its log (FT-6). The code is `packages/core/ferrets/tail/`; the daemon is the bus's host end and the Tail host the process end.

| Method (daemon asks) | Does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tails.attach`       | Tail this ferret's transcript file. Repeating it is harmless; another file is followed from its first byte.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `tails.detach`       | Stop; save what waits. Names the file's proved `source` (16 hex, as its rows carry it) only after a complete read to its end.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `tails.fence`        | Read the transcript to its current end and answer the log head (rows at or below it were written before, rows after it after), the proved `source` of the file it read, the `attachment` it was taken on (every attach starts another) and the `generation` of that source (it moves on every change of the followed file the tap observes: a switch A → B → A at one path and a file written over in place included; a saved offset is trusted only while the last line before it, re-read with the data, matches the digest saved IN THE SAME RECORD as the offset, so it holds across a switch to another file and across a host restart; a changed line, or an offset saved with no digest, is not trusted: the file is read again from 0 with a gap, and that drain certifies nothing). A span is valid only between fences with the same attachment, source and generation. Refused unless the read was complete. Every read past a saved offset re-verifies the lead-in in that same read, and a reader that answers with only the lead-in twice in a row ends the pass uncertified. Declared gap: only the last 4 KiB of the latest committed line before the offset is checked, because a harness transcript is append-only and written by the harness itself; Ferretry detects rotation, replacement (inode and birth), truncation and a changed checked window, while ANY in-place rewrite of already-read bytes outside that window (earlier rows, or the head of a long last line) needs a malicious or broken writer and is not detected. |
| `tails.resume`       | Say what the host holds: its boot, and per ferret the newest **committed** version and its registers.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `tails.read`         | One page (up to 50 rows, fewer when the answer would be too big) of a ferret's committed log after a version.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |

ONE stream, `tails.live`, carries every ferret's newly committed rows (a caller may hold 128 streams; one host serves 300 tails). Its version is the
host's own running count, so it is a doorbell with the record in it, not the log: a follower that misses items (a drop, a restart, falling behind
the host's small ring) is told `lost` or `reset` and reads the log by version. Event `tails.registers` says a ferret's registers changed. All bodies are parsed with
zod where the host receives them; an unreadable one is refused as a value.

- **Resume by version.** When a link comes up again the daemon's mirror opens `tails.live`, asks `tails.resume`, and pages `tails.read` for each ferret
  FROM THE VERSION IT HOLDS up to the head it was told of (a short page is not the end; a read that fails is tried again, with a pause, at most
  8 calls at a time). Every record is pushed through the window, so a subscriber hears each once, in order, however long the drop. A drop of 30 s costs
  the records written meanwhile and nothing else: none lost, none twice (H17). `link` is true only when every tail is caught up.
- **Committed only.** A window takes rows only after the log has answered for them, so a replay can never run ahead of what a crash keeps (S4's first
  bug: "head" must mean committed).
- **Lazy.** Attaching loads nothing and the host keeps no window at all (the mirror keeps the daemon's, filled by page from the log). A host that crashed serves again from each ferret's newest row (its
  source offset) and its view (cursors, registers): S4 measured 300 tails serving again in 0.10 s this way, against 2.6 s with every window loaded (M).
- **The numbers chosen, from S4:** window 200 records or 256 KiB per ferret (S4's own "e.g. 200 records or 256 KiB"; ~54 MB at 300 busy tails (C), against
  631 MB); the log keeps its batching of 64 records, 1 MiB or 100 ms with the view and receipt coalesced per ferret per batch; one pass per tap with at
  most one more waiting (a burst of file events is one re-read), reading 256 KiB at a time and growing to 16 MiB for one long line; the 1 s sweep behind the
  file watches (S4: inotify missed 26 events in one run while the loop stalled ~100 ms); register changes told once per change; a slow feed subscriber is
  given a `reset` past 1,024 waiting events, never a longer queue; the live ring keeps 4,096 rows or 4 MiB; the saved checkpoint is held to 60 KiB by dropping the oldest
  transcript files, so one fat cursor can never leave the next file with "checkpoint is unsafe".
- **Restart.** The supervisor (FT-3) waits for the old host to EXIT before the new one starts, so the new one never meets a locked database (S4, 6).
  The daemon's mirror is memory only: after a daemon restart its first `tails.resume` and the pages of `tails.read` rebuild every window. A crash needs no flush:
  the offset it had not saved is read again and the repeated records are stored once. A tap reads the file by the offset saved FOR THAT FILE, so a host that
  restarts onto another transcript file starts it at 0; a read in flight when the tap moves to another file is thrown away; a path that names another object
  is read from its start; and the transcript is opened through the kernel's descriptor walk over the harness homes (a link at any level is refused).
- **Declared gaps.** The send lane of a tail has no channel yet (a send is refused: provably nothing left, S-3); the pane and protocol taps and the
  attempt ledger come with FT-13 and the harness channels; transcript paths are fenced by the host's own guard, which the composition supplies.

## A Tail host on another machine (FT-7b, part 3)

A host that ran `fyd tails link <code> --url <daemon address> --fingerprint <daemon id>` on its own machine reaches the daemon over a host link
(docs/relay-protocol.md §18), and the daemon runs the SAME bus over it. The kernel builds it (`host/link/lib/link-bus.ts`); Gate decides who may
(`HostLinkPort`, bound by Gate: the kernel cannot import Gate's contract).

- **One host-side engine per link.** Two hosts share no id space, no caps and no credit window, a stalled link overflows only its own bus, and a refused
  hello closes only its own. The shared-outer forwarder (`host/link/lib/forward.ts`) stays in the library and is not used here: one engine for every
  link would hold each host's requests apart only by a name rewrite. It is for the day something must share ONE bus across links.
- **What a linked host may ask: `tails.link`, and no more.** The welcome says `hostMethods: ['redaction.mask']` and every grant empty. The engine answers
  every other host method `not-granted` (its handler never runs) and any other name `unknown-method`.
- **What a linked host runs for the daemon: tails, and the ferrets its owner allowed.** No plugin service is built there (the MCP wrappers are processes the
  daemon starts, and that machine's owner allowed folders for ferrets and nothing else): `mcp.*` is an `unknown-method` on it.
- **Who it is.** Gate's verdict names the principal `{ kind: 'host', hostId }` from the host KEY. The kernel refuses a verdict that names anything else, a
  hello of another kind or owner, and a build that is not this daemon's (`host-build-mismatch`: "update that machine").
- **A peer per host, one for the daemon's life.** Each linked host is registered in the hosted registry as `tails@<hostId>`, under the owner of the local
  `tails`, the first time it is admitted, and stays. A plugin keeps ONE peer for it: while the host is away, or not yet welcomed, every call is refused
  `closed` at once and never queued; the link's streams end with it and the caller opens them again when it hears `up`; event listeners move to the
  next link by themselves. A peer is always stamped with that host principal. `up` is said after the welcome is sent; a link that ends, a revoke (Gate's
  `watch.revoked()`) and a daemon stop say `stopped`. A host that links again replaces its own earlier link. GAP: a plugin can subscribe only once a host
  has linked at least once since the daemon started.
- **Declared GAP.** The ferrets mirror follows the LOCAL `tails` only. No ferret is placed on a linked host until FT-24, so a linked host's tails are
  reachable through its peer and read by nobody yet.
- **The host's end.** `fyd tails link` makes the host key (a `0600` file in a `0700` folder under `$FY_HOME/state/tails-link`), redeems the code, keeps the id
  and the daemon's address, and runs the Tail host program under `$FY_HOME/state/tails-link/tails/<pairing>` (one folder per pairing, [pairing](pairing.md#what-runs-a-ferret-there); never `state/tails`, which the machine's own daemon's Tail host holds) with its bus on the link. It builds the program once; each connection
  gets a fresh process end that says the same hello (same identity, same epoch). A drop does not end it: the link walks again with a backoff, which starts over only after a welcome, so a refused hello (another build, say) climbs to 30 s; the host says the refusal once and Gate records an equal one once. With no code, a
  host that paired before links again from what it kept. It reads transcripts only from the harness homes of its own machine (`~/.claude`, `~/.codex`, `$FY_HOME/fleet/homes`, and the agent homes of each harness that keeps a private home per ferret: `$FY_HOME/state/copilot/agent-homes`, `$FY_HOME/state/kiro/agent-homes` and `$FY_HOME/state/opencode/agent-homes` (OpenCode's database, read-only); and the ACP runner's record files, `$FY_HOME/state/acp/transcripts` and nothing else of `state/acp`; never `$FY_HOME/state` as a whole, the devices and the vault live beside them): the daemon names none for it. `fy pair --host` prints that command whole when another machine could dial the daemon; today none can (GAP, [pairing](pairing.md#pairing-a-host): no relay dial). GAP: it takes the two flags, not a pairing link (the grammar is Access's).

## What CORE-30 builds

- The engine: parsing every inbound frame, ids, answer memory, cancel, credit, beats, drain.
- The transports: `MessagePort`, stdio pipes and a socket.
- Launch in a slice, hello checks, grants from the manifest, the crash budget, idle restart.
- The first two hosts: Tails and Work.

## What CP-3 may build on now

- `BusApi`, `BusHandlers`, `BusPeer`, `BusEmitter` and every frame type, as they are.
- `BUS_PROTOCOL`, `BUS_LIMITS`, `CRASH_BUDGET` and the sentence tables.
- The host API a process calls: `HostApi`, `HOST_METHODS`, `HostPrincipal` and `BusKindHeartbeat`.
  A ledgered write from a plugin is `state.mutate` (see below), never a method of its own.
- Ledgered methods the plugin ANSWERS: return `LedgeredAnswer`. Until CORE-6d lands, no store makes a `LedgerReceipt`.
  So a plugin cannot answer a ledgered method yet. Read-only (`none`) methods can be written today.
- Not yet: anything that launches, connects or grants. That is CORE-30.

### Which process wrote a row (the Tail's process proof)

A transcript line names no process, so a row cannot say who wrote it. The Tail proves it with **brackets**: the daemon reads the ferret's
harness process identity (handle, pid, start), asks the host for a **fence** (`tails.fence`: the transcript read to its current end, then the
log head), and reads the identity again. When two successive brackets read the SAME process on both outer sides, every transcript row
with a version between their fences was written by that process, because a replaced process never returns under the same identity.
`TailApi.tailProcess.observe(ferret)` takes one step (there is no timer: the consumer asks when it needs the answer) and
`processOf(ferret, record)` answers the proved process or `undefined`, which means **not proved**, never "no process".

What it does NOT prove, so a consumer must read `undefined` as "unconfirmed": rows at or below a ferret's first fence and rows after its last
(until the next step); any bracket whose identity could not be read or differed; a ferret placed on a linked machine; anything after a daemon
restart (spans are held in memory only) or a new log epoch; and a transcript that something outside Ferretry writes while the process runs
(one harness process at a time is the assumption, and the identity is only as good as the runner's own). A pane look or a protocol echo is
never attributed. The rule is `packages/core/ferrets/tail/lib/process-spans.ts`.
