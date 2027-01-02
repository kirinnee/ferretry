# Remote machines: the worker link

A **worker** is another machine that dials in to this one: a paired record of its own kind
([pairing.md](pairing.md#workers-another-machine-that-dials-in), `platform: "worker"`, every grant off). The `remotes` plugin
(`packages/plugins/remotes`) owns the one socket it dials and the registry of workers whose links are up. What runs over a
link (a phone screen or a remote browser) belongs to the piece that uses it.

## The link

`GET /v1/remotes/link` is a **stream session** ([relay-protocol.md](relay-protocol.md) §14), so it rides the relay (or a direct
socket) like any stream. Its route declares `principal: 'worker'`: Gate admits a registered worker there and nobody else, and
refuses that worker on every other route ([grants.md](grants.md#a-worker-machine-reaches-only-its-own-route)). The accept asks
again that the session proved a device; the worker's id is **the device id the session proved**, never a word of its hello.

| Frame                          | Meaning                                                                                                                          |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| worker → daemon, text, first   | `{"t":"hello","protocol":"ferretry-remotes/1","name":"…","capabilities":[…]}`; within 10 s of the stream opening                 |
| daemon → worker, text          | `{"t":"welcome","protocol":"ferretry-remotes/1","worker":"<device id>"}` (plus `"notes":[…]` when it changed the hello)          |
| either way, binary, after it   | the [worker capability channel](#the-worker-capability-channel): length-prefixed frames, in `data` frames, read once and bounded |
| a text frame after the welcome | a protocol error: the link closes                                                                                                |

**Counts** (`counts`, e.g. `android` × 3) are listed at most `MAX_COUNT` (64). A hello that says more is **capped, never refused**: the daemon lists 64,
logs it and sends the worker one sentence in the welcome `notes`, which the worker prints (a worker also says so when it clips its own advertisement). Only a count past
1,000,000, or one for a capability the hello did not offer, is refused.

**Capabilities** are `android`, `ios`, `ipados`, `watchos`, `browser` (`REMOTE_CAPABILITIES`). A hello that offers any other
name (but `terminal`, [commands](#commands-on-a-worker)), repeats one, is malformed, names another protocol or carries a field it does not know is refused **with one sentence**:
the link closes `4400` and the close reason is the sentence (a close discards what is still queued, so a separate message
would never arrive). A binary frame before the hello and no hello inside the deadline (`4408`) close it too. Nothing about a
worker is kept until its hello is accepted.

## The registry

One entry per worker, in memory (a restart starts empty; every worker redials). A worker that links again **replaces** its
older link (`4409`), so a reconnect is never refused by its own ghost. A new worker past 64 links is refused (`4429`).

`GET /v1/remotes` lists the live workers (id, the name it calls itself, capabilities, when the link came up). It is a person's
read of `fleet.use`; a worker, a ferret and a warden never reach it.

## Revoke

Revoking or idle-expiring a worker ends its link with `4403`, the refusal a revoked device gets everywhere
([relay-protocol.md](relay-protocol.md)), and removes it from the list. Two things do it, in either order: the session layer
ends the device's sessions, and the plugin hears `access.devices-changed` (`revoked`, `expired`) and ends the link itself.
Tabs a worker's machine owns end with its link (a later piece subscribes through the registry's `onLinked` and the link's end).

## The Machines list (app and `fy remote`)

**Settings › Machines** and `fy remote list` show the same list, joined by `contract/machines.ts`: the workers **registered** (Access's
paired records with `platform: 'worker'`, from `GET /v1/pair/devices`) with the ones **linked now** (`GET /v1/remotes`). A linked worker
shows an online dot and the chips for what it said it can run. A registered worker with no link shows offline and when it was last seen,
with no chips: the daemon keeps no capability list for a link that is down. An offline row offers **Start it**, the owner's own steps for a
stopped machine. Ferretry never starts one and holds no cloud key.

- **Revoke** asks once, naming the machine, then calls Access's `DELETE /v1/pair/devices/:deviceId`; the link ends with `4403` as above.
  `fy remote revoke <name|id>` asks by typing `revoke` and refuses off a terminal without `--yes`.
- **Add machine** mints a worker code (`POST /v1/pair/code` with `kind: 'worker'`), which the app can only do behind a passkey step-up
  the carrier raises by itself. The screen shows the full pairing link as ONE install line, `fyw register '<link>'`, a QR drawn in the
  page, and a two-minute countdown. The code lives in component state only: the link and its line are `aria-hidden`, the QR's name never
  says what it encodes, and the page holds the pairing-screen marker while the code shows ([pairing.md](pairing.md)). No relay, no link:
  the screen says so instead of showing a line that cannot work.

## The bus transport

The bus engine does not know what carries it. The plugin's `StreamByteLink` is a byte link (the five calls the kernel's own
stdio, socket and message-port links implement) over the stream's `data` frames; the host link (FT-4) puts the kernel's framed
transport on top of it, so the length prefix, the size cap (`too-large`) and the `malformed` close stay the bus's own. A plugin
does not import the kernel's engine, which is why the link is handed over as bytes. A bus byte is **never dropped**: a session
drops a binary frame it is backed up on, so the link takes no more while more than 256 KiB wait in the session, answers `0`, and
says `onWritable` when there is room. The registry hands each new worker to its listeners synchronously, before the link
reads another frame, so a listener sees the worker's first bytes. What a listener holds is a **lane** of that byte link (next section),
never the whole of it.

## Lanes: one link, more than one wire

Two kinds of thing ride a worker's link after the welcome, and each has a framing of its own: a phone's screen ([the capability
channel](#the-worker-capability-channel)) and a process the daemon asked the worker to run ([channels](#channels-what-runs-over-a-link)).
Two readers on one byte stream would each take the other's frames for garbage, so the link is cut into **lanes** (`contract/lanes.ts`,
one class that runs at both ends, so the daemon's reader and the worker's writer cannot drift):

```
u32 big-endian N (2 ≤ N ≤ 1 + 32 KiB), u8 lane id, then N - 1 bytes of that lane's stream
lane 1  phones      the capability channel's own frames
lane 2  processes   the channels' own frames
lane 3  commands    the commands' own frames, and only with a worker that offered them
```

- **A lane is a byte stream, not messages.** A lane frame is a slice of it, cut anywhere; the reader on the lane (the capability
  channel's, or the channels') puts it back together. A reader sees only its lane's bytes and nothing else can reach it.
- **Fair by construction.** A lane frame is at most 32 KiB, a lane has one frame waiting at a time, and lanes take turns, so a megabyte
  picture cannot hold the link while a browser's keystroke waits behind it.
- **Fails closed.** A frame with no body or over the cap, or a lane id this contract does not name, ends the link (`4400`, `badChannel`).
  A lane nobody reads (the plugin for it is off) drops its bytes, which is not a fault.
- **A lane's `close` ends that lane's use only**; the link is Remotes'.
- Remotes lends other plugins the links through `RemotesPort` two ways: `linked()` / `onLinked()` give each worker and its `lane(name)`
  (Devices reads `phones`); `state()` and `open()` run a process on a named machine (Browsers).

## Channels: what runs over a link

A **channel** is one process the daemon asked a worker machine to run, carried as two streams of text, so the daemon drives it the way
it drives a child it started itself. Today the one kind is `browser` (a remote identity's browser: [browser-mode.md](browser-mode.md#an-identity-on-a-worker-machine)).
The `processes` lane carries **length-prefixed JSON frames** the plugin owns (`contract/process-channel.ts`, `contract/frame-link.ts`), not
the kernel's framed transport: a plugin does not import the kernel's engine.

- Daemon → worker: `open` (channel number, kind, one `launch` text of at most 16 KiB), `data` (a chunk of at most 32 KiB), `close`.
- Worker → daemon: `opened`, `refused` (one sentence), `data`, `ended` (exit code and, when there is one, why).
- **Nothing the daemon can name runs a command.** An `open` names a kind the worker offered in its hello; the worker's own program
  for that kind decides what to run. No path, command or environment is on the wire.
- **Bounded at the edge.** A frame over 193 KiB, an empty or unreadable one, or a frame of the wrong direction ends the link with a
  sentence (the worker's session is ended too); a reader that stops reading ends it at 8 MiB of unsent bytes; a worker carries at most 8
  channels; an `open` not answered in 10 s is a refusal.
- **The owner names the worker; the daemon resolves it once and sends only to that worker's PROVED device id.** A name or an id the owner gives is
  looked up one time, at the moment of the send, among the live links, and the secret rides to the device id that link's session proved, never to anything a worker said.
- **A machine is named by what its worker calls itself, or by its device id.** A reference shaped like a device id (`fy_device_id_…`) is
  read as an id and **never as a name**, and a hello whose name is shaped like one (or equals another live worker's id) is refused, so a
  worker cannot take another's launches by saying its id. The name is display text, not an identity: two live
  links with one name are refused ("Two workers call themselves …"), never guessed between, and an open that carries a secret
  (`byId`) reaches only the worker whose **device id** it names, after its `before` step (the audit record) has succeeded. The other plugins reach the machines through the `remotes` port
  (`state` and `open`), which is optional for them: with Remotes off, every named machine is unknown.
- **Over a slow line a browser's picture gives way**, by the rules of a [page under a yes](#a-web-page): of each page only the newest picture waits, and
  every other word goes before it. The daemon says nothing on this lane of what it has taken, so more goes once the last has left the worker's own
  side: a word typed in a terminal beside it can take some three seconds over 40 KB a second. A browser that says more than may ever wait is closed by
  itself, with that reason.
- **A drop ends every channel**, each with a sentence naming the machine ("The link to … ended: …"). Nothing is reopened or run elsewhere.

## The browser driver (the worker's half)

`agent/drivers/browser/` reads the link's `processes` lane and answers an `open` for a `browser` channel by running **one fixed program**, `fyd-browser-worker --host`, and
carrying its lines. The daemon chooses nothing about the command: the `launch` text goes to the program's **stdin** (never an argument or
an environment, where other users could read a proxy's sign-in), the program gets only an allowlist of this machine's environment, at most
8 run at once, and a link that ends stops every one (SIGTERM, SIGKILL after 10 s).

The program (`packages/plugins/browsers/daemon/worker/host.ts`) does what the daemon's own launcher does for a local browser, on this machine:
it takes the identity's profile under the worker's own state (`$FYW_STATE`, else `~/.local/state/fyw` or `~/Library/Application Support/fyw`, `0700`,
one running per identity), starts Chrome with DevTools on a loopback port, accepts the endpoint only when Chrome's own stderr announces it AND
`/json/version` agrees, runs the proxy sign-in relay in its own memory, then runs itself as the browser worker against that Chrome.
When the worker or the link ends, Chrome is reaped (SIGINT, its orderly end, so a sign-in of the last moment is kept; then SIGKILL after 2 s; confirmed) before the profile is freed. The stop handling is installed before Chrome is started, Chrome runs as its own process group (a signal reaches every process it started), and a stop during the up-to-20 s startup cuts the wait short and reaps Chrome first, so a `close` or a link drop at that moment leaves no browser behind.

**What the daemon may ask of it is decided there.** The program holds one table of every request it takes (`packages/plugins/browsers/daemon/worker/elsewhere.ts`), and a request that is
not in it is refused, a new one too until it has its row. An address the daemon names is `http` or `https`; uploads, downloads and PDFs are refused; a page that shows something not from
the web can only be left. What a page makes by itself (an empty popup, `blob:`, `data:`) stays usable, for sign-ins need it. The program takes its table from its own start (`--host`), never from
the `launch`, and a word after `--host` that it does not know starts nothing. Requests on the daemon's own computer are the program without `--host`: nothing of this holds there.
**Offer `browser` only on a computer whose files this computer may see.**

**Declared gap: loopback on a worker.** On a worker the DevTools port and the proxy sign-in relay are random loopback ports, as in the daemon's own default, with no per-user firewall (`browserPorts` has no worker equivalent). Any process of the same user on that worker can reach them, and on a worker other people log in to, they can drive the identity's browser (CDP has no authentication) and send traffic through the proxy as the owner's sign-in; they still cannot read the credential. This is the same caveat as the proxy-credential GAP in [secrets.md](secrets.md) and the "Declared limits" of [multi-user-host.md](multi-user-host.md). The worker also has no orphan-Chrome sweep: a host killed with SIGKILL leaves its Chrome running.

## The worker program: registering

`fyw register <link>` (`packages/plugins/remotes/agent`, compiled per target beside `fyd`; its name is the `bin` key of the
package, never typed twice) is how a machine becomes a worker. It takes the **whole pairing link** that Add machine shows, not the bare
code: the link carries the daemon's fingerprint, and the worker proves the daemon against it before the code leaves the machine
([relay-protocol.md](relay-protocol.md) §14, pair mode). A bare code is refused with a sentence saying so.

1. It creates and checks the key directory (`0700`, yours) **before anything leaves the machine**, so a directory that cannot hold the
   key never spends the code. Then it reads the hosted relay's advertisement (the same read the browser makes) and opens a sealed `pair` session through the
   rendezvous, using the app's own client (`/app/pair-client`, a leaf entry over `pairOnLeg`, not a copy). **It dials out
   only**: it never listens, and it never tries the daemon's own address, which from another machine may be a private address that is
   someone else's. A relay switched off or unreadable is a sentence and a non-zero exit.
2. It generates an Ed25519 key, redeems the worker code with the public half, and checks the daemon's sealed answer names the daemon the
   link named.
3. It saves the key **once**: `identity.json` at `0600` in a `0700` directory (`$FYW_HOME`, else `$XDG_CONFIG_HOME/fyw`, else `~/.config/fyw`), written under a temporary name (removed on any failure) and hard-linked into place, so a second register can never replace the first (that
   would orphan the daemon's record of this machine). The private key is non-extractable in memory after that export, and is never
   printed, logged or put in an error.

**It refuses to start on an exposed key file.** Any command first reads the key file and refuses, with a sentence naming the path
and the mode, a file or directory another user can read, one owned by someone else, or a link: tightening the mode afterwards would not
un-read a key somebody may already have, so the person is told to remove the machine in the app and register again. A damaged file is
refused without quoting it.

A wrong, spent or expired code is one sentence and exit 1; nothing is saved. A session that ends after the code was sent says the
machine may be registered without a key here, and to remove it in the app.

## The worker program: staying connected

`fyw run --offer <what this machine can run>` opens the link with the key `register` saved and stays. `--offer` is a comma list of
`android`, `ios`, `ipados`, `watchos`, `browser` (or `FYW_OFFERS`): a worker with nothing to offer has no hello to send, so it says
`Say what this machine can run: fyw run --offer <…>` instead of guessing.

- **Every dial starts from the file.** It reads the key (and refuses an exposed one, as above), reads the relay's advertisement
  again (it may have moved while this machine was off), opens the app's own stream session
  (`SessionTransport`, through `/app/pair-client`) to `GET /v1/remotes/link`, says hello and waits for the welcome (15 s).
- **The line is kept alive from its first word.** The rendezvous ends a socket it had no ping of for 45 s, and no output counts there: so
  the worker pings every 15 s. Without one word in for 40 s after a ping it ends the line itself and dials again; after a sleep it asks
  once more first.
- **A drop dials again**, after a drop of the link, a restart of the daemon or the rendezvous (`4404`), no network, or a reboot (the
  service below starts it again). The wait is `min(60 s, 1 s · 2ⁿ)` with jitter in its upper half, so many workers that lost one
  rendezvous together do not come back in the same second. A link that stayed up **30 s** starts the schedule over; one that came
  up and dropped at once does not, so a flapping daemon is dialled less often, not more. After several restarts in a
  row a worker can therefore be away for up to a minute.
- **It stops for good, says why in one sentence, and never dials again** on exactly these:
  - `4403` — the machine was removed in the app (heard on an open link, or as the refusal of the first dial after a reboot). Another dial
    would be a refused proof against the daemon that removed it. Register again with a new code to use the machine again.
  - `4409` — another copy of this worker linked in this one's place. Dialling back would replace that copy, which would dial back:
    two copies fight for ever. One copy per machine.
  - an unusable key file (exposed, damaged, gone). Waiting does not fix it; the sentence says what does.
- Anything else (`4429` the daemon is full, `4408`, `4400`, a refused hello) is retried on the same schedule, and the log line names the reason.
- **A stop is heard at any moment**, also while it dials: a link that still comes of that dial is left at once and serves nothing. What ferrets
  run there ends first (five seconds before it is killed). Then the program goes, whatever the line does: about 6 seconds after its last
  word at the latest, 11 while a browser is still ending. A second Ctrl-C ends it at once.
- **Exit status.** `0` after a stop by signal; `78` (`EXIT_FINAL`) after any of the three stops above and after a refused setting; `1` for a bug.
  The service definitions below stop restarting on `78`.

## The worker program: running as a service

`fyw install --offer …` keeps `fyw run` going across logins and reboots; `fyw uninstall` undoes it. It runs **as you**: Linux gets a
systemd **user** unit (`~/.config/systemd/user/fyw.service`), macOS a **LaunchAgent**
(`~/Library/LaunchAgents/com.ferretry.fyw.plist`, a login item). A run as root is refused with a sentence; nothing here writes outside your home,
asks for `sudo` or a password.

- **Both names are derived** — the unit from the package's `bin` key, the label from the product name and that key — never typed.
- **Install is idempotent**: the same definition is the same file, and enabling it twice changes nothing. It needs a registered
  machine (`fyw register` first) and carries `FYW_HOME` / `FYW_NAME` from the shell that installed it, so the service finds the same key.
- **Restart policy.** Linux: `Restart=on-failure` with `RestartPreventExitStatus=78`, so a crash returns and a final stop does not.
  macOS: `KeepAlive` on `Crashed` only (launchd cannot prevent by status), so a final stop stays stopped, and so does a plain bug exit.
- **On a Mac, an older worker may still be ending** when the new one is loaded, and loading is refused until it is gone. So it is tried again
  for up to 25 seconds, unless there was no older one. Seen once on a real Mac: installing again took some five seconds, and the new one linked.
- **Uninstall removes only what install wrote.** Each file starts with a marker line; a file at that path without it is left alone and
  said so. The key file and the machine's registration are untouched: remove the machine in the app to forget it.
- **Linux and logging out.** A user unit runs while you are logged in, or while lingering is on; `fyw install` tells you the one command
  for that (`loginctl enable-linger $USER`) and does not run it, since it may ask for a password.

`fyw` ships with the daemon: the release archives, the Linux packages, the Homebrew cask and the Nix package carry it (named from the
Remotes package's `bin`, like `fyd-browser-worker`).
A standalone `fy update` swaps `fyw` (and the browser program) too when they are installed beside `fy`, and never puts a worker where there was none ([updating.md](updating.md)).

## The worker capability channel

After the welcome, the `phones` lane carries **the capability channel** (`contract/channel.ts` is the one place that cuts it into frames and
says what a frame may mean, so the daemon's reader and the worker's writer cannot drift):

```
u32 big-endian N (1 ≤ N ≤ MAX_FRAME_BYTES), then N bytes: u8 kind, then the payload
kind 1  message  UTF-8 JSON, at most 64 KiB, one of two closed tables (daemon → worker, worker → daemon)
kind 2  picture  worker → daemon only: u8 idLength, the phone id, u32 serial, u16 width, u16 height, a JPEG (at most 1 MiB)
```

**A reader fails closed.** A length that is zero or over the cap, an unknown kind, JSON that does not parse against its table, a picture that
is not a JPEG: the channel ends and the link closes `4400` (`badChannel`). It holds at most one frame's bytes while one arrives, and joins a
frame once, when whole. Remotes lends other plugins the links' lanes through `RemotesPort` (who is linked, each link's `lane('phones')`, what it
offered); **one plugin reads the lane** (Devices today).

## Commands on a worker

A ferret can run commands on a worker, for work this machine cannot reach itself (another network, another system). The plugin
`worker-access` owns who may and what is written down; `remotes` owns the link and the worker's half (`agent/commands/`).

```
fy remote mine                                    which computers, what each reaches, whether I may
fy remote ask office-box --for 4h --why "…"       one question to the owner
fy remote run office-box -- uname -a              after the yes; --dir, --keep, --out <file>, --json
fy remote read <run>  ·  fy remote stop <run>
fy remote terminal office-box --name build        a live terminal there, under Terminals; --dir, --json
fy remote open office-box <address> --name wiki   a web page there, among the ferret's own pages; --json
```

**Nothing is on by itself.** A worker takes commands only when it was started with `--offer terminal` (`fyw install --offer
terminal`) AND it knows whose yes to take. Without the second it does not offer them and its log says what to do. **With `browser` offered
too, pages of the owner's own browser identities open there without a yes**; the lines the app shows for commands leave it out. A computer that was added with both keeps both until `fyw install --offer terminal` is run
there once more; whoever wants their own browser identities on it leaves it as it is.

**A worker serves only what it was started for.** It looks itself, at what its hello of this link offered, whatever the daemon asks: an
`open` for a browser it did not offer is refused with a sentence and starts nothing. That is the worker's own program, so it holds where `fyw` was updated and started again.

### The worker checks the owner's yes itself

The daemon cannot open a worker. The page makes a passkey **for worker computers only**, and its public half goes to the worker as a word the
person carries there (`fyw yes-from fyk1_…`, or `--yes-from` in the install line). The word passed through a clipboard, so `fyw` shows a short
form of it, the page shows the same, and a person compares them once; with nobody at a terminal nothing is kept. Each Allow is then a signature
the worker checks:

1. The press asks the worker for a number. It is used once and lives five minutes.
2. The page signs, in one passkey prompt: the worker's id, the name it calls itself, its user, what it reaches, the ferret, the minutes, the ferret's sentence
   and the number. When the worker says something else of itself than the page shows, nothing is signed and the page reads it again.
   Of a worker that can more than run commands, **the list of what a yes allows** is signed too, as the request shows it.
3. The worker checks the signature against the words as IT knows them, the address of the page, that the passkey asked for the finger or the
   face, and that no other page framed it. Only then is there a grant, and the grant is the worker's.

- "What it reaches" is one line of 160 signs at most that can all be seen; some emoji hold a hidden one, and the page says so before it asks for
  the passkey.
- **A computer is called by the name it was added under**, which it cannot change: on the request, in the question, in what a ferret is told, and
  `fy remote … <computer>` finds it by that name or its id only. Where it calls itself something else today, the request and Settings › Machines
  say so right under it ("It calls itself … today"). The name it was added under comes from this machine and is NOT signed: a daemon that was
  taken over could show another one. What is signed is the worker's id and the name it calls itself, so a
  yes for one computer is refused by every other one, whatever either is called.
- When two connected computers bear one name, in either of these two ways, the end of each one's id stands beside it.
- **The name it calls itself and "what it reaches" are the worker's**, signed by the owner and checked again each time they are read, so a daemon cannot make a
  test computer out of an office one.
- **A yes never grows.** It allows what the request said and nothing that a later version of either side can do as well; a yes with no list in it
  allows commands. A worker refuses a list that names something it was not started for, and a newer yes that covers less ends what it does not cover.
- **24 hours at most, checked at the worker.** It counts the time by two clocks and takes the earlier.
- **An unlock is never such a yes.** What is signed here begins with words of its own and is longer than 32 bytes, the page's ordinary passkey
  prompt signs exactly 32 bytes and nothing else, and the id of this passkey never leaves the page.
- The page offers the passkey a worker took last. When one refuses it, the next press offers every passkey, for that worker may know another.
- **Where the key stands.** `fyw yes-from` with `sudo` puts it in `/etc/fyw/yes-from`, which only root can change, and that file then
  counts alone, also when it is empty: `sudo fyw yes-from --remove` leaves it there with no key, and nobody's yes counts. Without `sudo` it stands beside the worker's own key, and a command that ran there once could add another.
- The signature counter of a passkey is not kept: the number, used once, does that work.
- Another phone is never added by a yes: it needs a line of its own at the worker.
- A key belongs to the address of the app it was made at. When that address changes, each worker needs a new line.

### What a yes is worth

For that ferret **and the ferrets it started**, on that one worker, until its time is over. Which ferret a command comes from is the
**daemon's word**: a daemon that was taken over can use a yes that runs, and cannot make one, lengthen one, or move one to another computer.

- The daemon asks at **every** command whether the yes still stands, by the worker's device id, and the worker asks again.
- **The button says for how long**: `Allow for 4 hours with passkey`, first the time the ferret asked for, then the one you choose.
- A ferret whose yes covers less than the worker can do may ask again before the time is over.
- One question waits for each ferret and worker. After a No it is not asked again for ten minutes.
- **It ends** with its time, with End in the app, with the ferret's chosen end (not with a crash, a restart or a move to another login),
  when the phone it came from or the worker is removed, and when the worker's program starts again. Ended while the worker was away, it ends there
  at the next link, for the daemon names then whose grants still run. The daemon looks at its start, too, whether the two devices are still paired;
  a list of devices it cannot read ends the yes of a phone.
- **After an older Ferretry ran in between** (going back without the copy), a yes that has hours left stands again, as after a restart. The older
  one runs nothing under it, and what ran on the worker ended with its link. It cannot end the yes either: stop `fyw` on that computer if it
  matters, and press End after updating again.
- **Its end ends what runs there:** the process groups and everything that carries the mark the worker put into their environment, first
  asked, after five seconds killed. A second small process (`fyw __keep`) does it when the worker itself is killed hard. A
  service manager tells that one to stop as well: it goes on, and ends when its work is done.
- **Not found:** a program that left its group AND emptied its environment, and work given to a service that was already running (a service
  manager, a container engine, a scheduler, ssh to a further computer). **Found and not ours to end:** what became another user with `sudo`; it is said.
- What one command changed there (files, settings, a login item) stays. The request says so.

### A command

- Words, never a shell line: what stands after `--` is the program and its arguments. A pipe is `-- sh -c '…'`.
- As the user that runs `fyw` (the name is asked of the system, not read from `USER`), in that user's home folder, with no input, without the worker's own `FYW_` variables.
- At most eight at once on a worker, and 4 MiB of output each; what is past that is counted and not sent. A slow link loses nothing: the end is
  told when all of it is on its way. Of a command that was stopped, what is not sent any more is counted too.
- **No stored secret goes there.** A command that holds one (in clear, or as a `${secret:NAME}` place) is refused and names it. Secrets shorter
  than eight letters are not looked for. A stored secret that comes back in the output is hidden.
- **The output is a stranger's text.** `fy remote run` names the computer, begins each of its lines with `> ` and takes out the signs that move a
  cursor. Only `--out` and `--json` give it raw.
- The exit code is the command's own. `125`: nothing ran. `255`: not known. `--json` says whose it is in `codeIs`.
- `fy` ended softly ends the command. When `fy` is gone without a word, the command is stopped 30 seconds after its last read came, unless it was
  started with `--keep`.
- **Never run twice.** Each run has an id of its own and a worker runs an id once. A link that is lost ends what runs, and nothing is sent
  again: the ferret hears that it is not known.

### A live terminal

A shell on the worker that the person sees under Terminals, watches, types into and ends, and that the ferret drives with the terminal tools it has
(`terminal_send`, `terminal_read`, …) by the name it gave. It needs a yes that names terminals.

- **The shell is the worker's own fact:** the login shell of the user `fyw` runs as, in that user's home folder or `--dir`. The daemon can name no
  program and no environment. `TERM` is always `screen-256color`. At most eight at once on a worker, counted beside the commands.
- **The pane here holds no shell of this machine.** It runs one verb of this machine's `fy`, which carries keys, sizes and output; when the terminal is
  over it says why, and a key closes it. A second window opened in that pane's tmux session ends at once. Only the plugin `worker-access` can ask
  Terminals for such a pane: no route and no tool takes a program.
- **Its title always ends with the computer** (`build, on office-box`), whatever it is renamed to.
- **The pane comes in with a word** of 32 random bytes, in a file only this user reads, gone once it was read. It counts once and for 15 seconds.
  Shown a second time, it ends the terminal that came in with it, and both panes say so.
- **It ends** with everything that ends a yes, when the pane is closed here, when this daemon ends or is updated, when `fyw` ends and when the link is
  lost: nothing waits there for a pane to come back. Its end hangs up, then asks, then kills: what carries the mark, what still stands in the
  terminal's session, and what either of them started, looked up each second while it runs.
- **What is started there with `sudo` can go on after the yes is over.** What is found and is another user's is named in the last line. What got away
  before it was seen is not, so the last line never says that nothing is left. On a Mac only the shell's own process group is
  found: what was started there in the background goes when the shell tells it to, or stays.
- **No stored secret goes there**, as far as it can be seen: a paste, or what a tool types, is looked through and not sent when it holds one.
  **Typed letter by letter it is not found.** A question for a password (`terminal_request_input`) is refused for such a terminal: this machine can not
  see who would read it there. The person types it into the terminal.
- A terminal has no end to what it prints. Over a slow link the oldest is left out, a line says so, and the screen is drawn anew. While one is open,
  everything from that worker goes in small pieces and in turns, the terminal first: over 40 KB a second a typed line is answered after four to five
  seconds beside a command that prints without end. Commands there are slower for that time, and much slower beside a phone screen. The first
  terminal opened while such a command already runs comes once what was on its way is through: about half a minute over such a link, and after two
  minutes it is given up. A yes pressed beside it is taken after about a minute, and within some six seconds while a terminal is open there. Over a
  slower link it may be given up: the page then says that the computer did not answer, nothing more than before is allowed, and it can be pressed
  again once the command is over.

### A web page

A page in a browser on the worker, for a site only that computer reaches. It is the ferret's own page: the same tools, by the name it gave, and the
person sees it as a tab that says "wiki, on office-box", and can take it over. It needs a yes that names web pages.

- **The worker decides everything about that browser.** The daemon sends a size and the beginning of the page names on a lane of its own (`pages`,
  4), and no profile, proxy, path, program or mode: a field more ends the link. So nothing said there can open one of the owner's own profiles.
- **One browser for one yes**, made for it: the ferret and its helpers share it, two yeses never do. Four at most on a worker. Its profile, its
  home folder and its temporary files stand in folders of their own that only that user can open. So a ferret in secure browser mode gets an ordinary
  page in it.
- **It goes with the yes**: when the time is over, at End, with a yes for less, a lost link, a stopped worker, its last page, or after 15 minutes that
  nobody used it. First its processes are ended and looked for until none is found, then the folders are taken away. A process that is known only by
  the folder in its command line is told and not ended. A worker that was killed has a keeper that does the same, and its next start does it again.
- **Chrome's own sandbox is on.** Where the computer gives it none, no page opens. Chrome 142 at least, never as root, over a pipe and no open port,
  with no display, clipboard or service of whoever sits at that computer. The process that draws stands behind it too, and the price is that 3D
  pictures (WebGL, as some maps use them) are not drawn there.
- **Tried before anybody is asked.** `fyw` opens such a browser once by itself when it starts. Only then it says `page`; where it does not open, the
  computer's row says why and what helps, and a yes for it covers no pages. To say `page` it links a second time, once, and not while a command, a
  terminal or a page runs there. One of the owner's own browsers or a phone's screen that was opened on it in those first seconds is cut off by that.
- **http and https alone**, for the ferret and for the page itself (a page may also open `about:blank`, `blob:` and `data:`). No upload, download or
  PDF. The worker's own program refuses them, whatever the daemon asks.
- **It reaches what that computer reaches**, its own addresses among them. That is what it is for, and the question to the owner says so. This machine's proxy
  setting does not count for it.
- **No stored secret goes there.** No saved sign-in, no secure paste or copy, and `browser_request_input` is refused. What a ferret types, sends as an
  address or runs as a script is looked through and not sent when it holds one. The person types into the page after `browser_ask_owner`.
- `browser_open` never opens there, and `fy remote open` never here.
- In a browser with a window a running picture goes on when a person there opens a file in the same tab.
- **Over a slow line it is the picture that gives way.** Of each page only the newest picture waits at the worker, and one that a newer has overtaken is
  dropped; every other word of the browser goes in its order, before the pictures. The daemon says what it has taken, and the worker sends no more ahead of
  that than arrives within about half a second, so what is typed in a terminal there is not behind it. A browser that says more than may ever wait (48 MiB)
  is closed by itself, with that reason, and the link stands.
- **A gap: a large answer over a slow line beside a terminal that prints without end.** They take turns, so over 40 KB a second 60,000 letters of a page
  take some 12 seconds. The daemon gives an answer up after 60, so one of some 300,000 letters, a large screenshot for one, does not come there.

### On the wire

Lane 3 of the link, a line of JSON for each frame (`contract/command-wire.ts`), in the sealed session of the two computers, so the relay sees
sizes and times and no word of it. Commands go **over the relay only**: a worker that is linked another way is listed as such and sent nothing. A
frame that was changed, left out or sent twice ends the session, and what ran there ends with it.

`terminal` stands in the hello's `capabilities`, with `commands: {user, reaches, can}` beside it. An older daemon refuses the unknown name
(`4400`); the worker then links without it, says so, and offers it again at the next link. An older worker never offers it. `GET
/v1/remotes` does not name it, so an open page of before is not stopped by a word it does not know. `can` is what a yes there can allow (`run`,
`terminal`, `page`; or `nopage` and a word for why), and a name the daemon does not know is passed over. The list of a yes is sent only to a worker that says more than `run`, and the
frames of a live terminal (`open`, `in`, `size`) only to one that says `terminal`: an older one would end the link at a word it does not know.

### What is written down

Each command, whole, in the plugin's own private list (`commands/<worker>.jsonl`, web pages in `pages/<worker>.jsonl`; 4 MiB each, the oldest go first) **before** it leaves;
one that cannot be written down is not sent. What looks like a key or a password is hidden there; one that looks like an ordinary word is not,
and the page says so. Its end is a second line. **Of a live terminal stand who opened it, under which name, in which folder, when, and its end; nothing that was
typed or printed there. Of a web page stand who opened it, when, its end, and the host it was opened at; not the rest of the address, and not where it
went afterwards.** The person reads them under the computer in Settings › Machines; no ferret reads the list. The
[security log](audit.md) gets the yes, the No, the end with the number of commands, terminals and pages, and a change of "what it reaches".

## Phone screens: the Devices plugin

`packages/plugins/devices` is the daemon half of the phone screen
([design](https://ferretry-surfaces.pages.dev/devices/)); the phone itself runs on the worker, never here.

- **The list.** A worker says `phones` (the whole list, every time; at most 16: id, kind, name, shape). A phone whose kind the worker did not
  offer in its hello is not listed, and a phone that leaves the list ends its screen. `GET /v1/devices`.
- **Open and close** (`device.configure`). `POST /v1/devices/:worker/:phone/open` asks the worker to start capturing and waits for its answer
  (10 s, then "did not answer in time"); at most 8 phones are open on a machine. An offline worker, a phone not listed, a worker that refuses
  (its one-line sentence is passed on) and a worker that goes away mid-act each refuse with a sentence. `close` tells every screen and the worker.
- **The stream** (`device.use`). `GET /v1/devices/:worker/:phone/stream`, person-only: pictures down, a person's touch, keys and typing up as
  small JSON (`touch` down/move/up with a pointer 0-9 for real multi-touch, `key`, `text`). **Newest wins and memory is bounded**, the
  browser's rules: a screen holds at most one picture waiting (a newer one replaces it), pictures leave at most every 66 ms and only into a
  stream with nothing buffered, a picture the transport dropped part-way is sent again whole under a new serial, and a screen that attaches
  late is handed the newest picture at once. At most 4 screens watch one phone. Input to a worker that is not keeping up is **refused**
  ("catching up"), never queued past 64 KiB.
- **The text tree** (`device.use`). `GET …/tree`: rows of reference, role, label, bounds, actions, at most 500, read inside one redaction scope.
- **Take over / hand back** (`device.use`). `POST …/control` `{act}`: while a person holds a phone an agent is refused with a sentence; a person
  always may drive. Audited `phone.opened`, `phone.closed`, `phone.control` (ids only).
- **Who may call.** Every route and the stream ask the `device` grant (and the passkey unlock for a governed device) and are `caller: 'person'`.
  **A ferret is not admitted yet**: a ferret credential holds no grants, so a route open to it would drive a phone with no `device` grant at all.
  The agent door is the agent tools of the design's build order, behind the owner's "what agents may control" switch; the take-over rule for an
  agent is built and tested for them.
- **Declared gaps.** A picture cannot be masked: test accounts only, until hiding is designed (the design page says so). The worker answers this side for Android ([The phones lane on the worker](#the-phones-lane-on-the-worker)); Apple is not served yet.

## The phones lane on the worker

`packages/plugins/remotes/agent/phones/` is what `fyw run` does with the `phones` lane. `phoneLane` (the one composition `main.ts` and the
integration proof both call) serves it for the drivers the hello **offered** on that link (a worker that offered no `android` never
touches `adb` for the daemon). **The worker keeps its own rules and does not trust the daemon.**

- **What is listed.** Only phones that are **running and ready** (for Android: `adb devices -l` says `device` and `wm size` answers). A
  stopped emulator is not listed; starting one from the app is a declared gap, and the empty panel says what to start on the worker. The
  list is looked at again every 10 s and sent **only when it changed**. A look that fails (a busy `adb` is normal) keeps the last list; an
  open phone leaves it only when a look that WORKED no longer names the phone, and a known phone's size is not read again. A phone's name is cleaned (control, format and line-separator
  characters become a space; cut to 64) before it is encoded, because the channel's reader fails closed on a bad label. Every phone is
  checked against the channel's own table before it is listed: one whose size or name does not fit is left out with one log line, and the
  others are listed. **This includes your own phone if it is on the cable and allows USB debugging: anyone allowed to use phones on this
  daemon can then see and use it. Unplug it or turn off USB debugging to keep it out.** Phones that `adb` reaches over the network are
  listed the same way. The first time a real phone (not an emulator) is listed the worker's log says so, without its serial. **The
  worker offers Android only if `adb` sees an emulator defined on that machine or a phone plugged in when it connects** (it says "Not
  offering android" in its log otherwise): define or plug in the phone, then start `fyw run` again on that machine. An id that comes to name **another** phone
  (`adb`'s `transport_id` changed: one emulator stops, another starts on the same port) ends the open screen; the change is seen at the
  next look, which can be **up to 10 s** later.
- **Only what this link opened.** Capture, touch, keys, text and the tree are done only for a phone the worker listed **and** this link
  opened. A phone never opened is never captured, touched or read, whatever the daemon sends. `open` answers inside the daemon's 10 s
  (the worker's own limit is 8 s) with yes or the driver's one sentence. When the link or the lane ends, every capture stops, every waiting
  act is dropped and every open phone is forgotten: nothing survives into the next link.
- **Everything is bounded.** One capture at a time per phone; a new picture only after the last one has left the lane (newest wins, never
  a queue of pictures); an unchanged screen is not sent again; input runs in order, one act at a time per phone, in a queue of 8 (typed
  characters waiting together are one `text`), and when it is full the **newest** act is dropped and one line says so. No typed text and no
  position is ever logged. A phone whose screenshots fail three times in a row is `ended` for that phone only; the other phones and the
  browsers on the same link go on. A frame the daemon sends that the channel cannot read, or a lane that ends while the link is up,
  is a link fault (the loop dials again), exactly as for the `processes` lane. **Tool calls are counted outside any open phone**: at most
  4 `adb` calls run for one phone and 24 for the whole worker, a call counts until it has **settled**, a new `open` of a
  phone whose last calls are still ending is refused with a sentence, and the count belongs to the worker, not to a link, so a redial
  starts over the old children, never fresh. A close and the end of the link **kill** the `adb` children made for them (SIGKILL). **A killed call settles when the kill is sent, and its child ends a moment later (on Bun 1.4.4 under 1 ms apart): what protects a close or a redial is the kill, not the count.**
  **That does not call back what the phone already has**: a tap or a key already handed to the phone may still happen, and a screen dump
  already started on the phone may keep running there for a moment, so a text-tree read straight after can be refused by the phone ("could
  not get idle state") and a second try some seconds later works. A tree read is given up after 9 s, before the daemon's own 10 s wait, so
  a second try is never told "already being read" by a read the daemon has stopped waiting for. Every message the worker sends is parsed with the channel's own table first; one that does not parse is
  dropped with a log line that names its kind only, and a request is still answered. A late timer or answer acts on the screen it was
  made for, never on whatever holds that phone's id by then.
- **Pictures.** A driver returns a PNG (at most 16 MiB). The worker reads the PNG's own header first (signature, then width and height) and
  refuses anything that is not a PNG, has a side over 8192 or holds more than 8 megapixels, **before any decoder sees a byte**; then
  `Bun.Image` (statically linked into the pinned Bun, so the compiled `fyw` needs nothing installed beside it) makes the JPEG the channel
  carries (quality 70, stepping down to fit 1 MiB, halved as a last resort), one decode at a time. A broken, cut-off or giant PNG is one
  sentence for that picture; the link and the worker live on. **Phone bytes are decoded inside the process that holds the device key**
  — a **declared gap**, not a judgement. What is checked first: the header (signature, sides, pixel count) before any decoder sees a
  byte, one decode at a time, bounded output. A bug in the decoder would give away what the user running `fyw` can do, **the device key
  included**; a second process under the same user would **not** protect the key. The real answer is a process with no files and no
  network, **after 5.0**. Until then: phones and apps you trust. A 1440 x 3120 screen of photographs (a 12 MB PNG) becomes about 0.4 MB in 60 ms.
- **Touch.** Pointer 0 only. A `down` and `up` close together with little movement (24 px) is a **tap** at the down point; held 0.5 s or
  more it is a **long press** for the time it was held; otherwise a **swipe** from the down point to the lift point over the real time,
  held to what the drivers accept (10 ms to 5 s). Other pointers are ignored. **Pinch is a declared gap.**
- **Buttons are named once.** `contract/abilities.ts` says, per kind of phone, which keys a driver presses, whether it can type, read the
  tree and what touch it takes; a driver's key table is **typed** over it, so a key named there that a driver cannot press does not compile,
  and `KEY_REASONS` gives every key a kind cannot press the sentence a person reads. The app draws such a button **greyed with that
  reason**. Android presses Back, Home, Recents, Enter and Backspace (Android's `delete`); Rotate, Shake, Crown and Side are not offered
  (no `adb` command that is safe to press for Rotate; the others do not exist on Android).
- **The text tree.** Rows are `ref, role, label, bounds, actions`; **`bounds` is `[x, y, width, height]` in the picture's own pixels**
  (a corner and a size, never two corners; Android's `[l,t][r,b]` is converted). Labels are cleaned and cut like names, at most 500 rows,
  and the whole message is cut to fit 64 KiB (a tree is read from the top).
- **Declared gaps of the Android driver.** Typed text stands in `adb`'s arguments for a moment, where other users of the worker machine
  can see it (`ps`); use a machine nobody else uses, and never type a secret into a phone from here. If `adb` on the worker is a wrapper
  script that starts another program, only the script is killed, not what it started.
- **Proof.** Unit tests of the worker's parts and a **real-daemon integration test** (`packages/plugins/devices/tests/integration/worker-phones.test.ts`:
  the real Remotes and Devices plugins, the real phones lane of the worker, `androidSystem` running real programs, only `adb` a small shell
  script that records its argv). **Proved on a real emulator on GitHub's standard Linux runner, not on a real phone**: a workflow that exists only
  on the branch `proof/worker-phones` (the PR head plus that one file, never in a PR) runs the real `fyw` process (`agent/main.ts`) and
  the in-process lane against an emulator and real `adb`, and checks that no `adb` child of the worker is left after a close and after
  the worker stops. **Apple is not proved on a Mac.**

## Key rotation

### The route (Access's half)

`POST /v1/workers/key` is the one route a worker can replace its key on (a browser rotates inside a passkey ceremony, which a worker holds none of). **Access owns it**; **Gate's own admission decides who may call it**: the route declares `principal: 'worker'`, so a registered worker is admitted with no unlock, and a browser device (however granted or unlocked), the admin token and a ferret are refused before Access runs (`worker_only`, `owner_only`); a worker is refused on every other route (`worker_not_admitted`). Access asks the worker rule a second time (`not-a-worker`) because a wrong answer on a key swap is a stolen machine.

- **Proof of the current key.** The request is carried by a session the CURRENT key opened, so a caller without it has no session to send on. The NEW key signs `deviceRotateMessage(transcriptHash, deviceId, newKey)` over that same session, so the proof names one session, one worker and one key.
- **Refusals, in order, with nothing changed:** `not-a-worker` 403, `no-session` 400, `gone` 404, `bad-proof` 403, `same-key` 409 (`worker_key_<reason>`). A proof replayed in another session or for another worker is `bad-proof`; the same proof sent again in its own session is `same-key`.
- **The old key is dead at once.** The new key is written first and adopted once written; the old key opens no session from then on and every OTHER session the worker holds lapses and reopens on the new key. The carrying session is spared so the answer reaches the worker; its next lease renewal is checked against the new key.
- **Audit: ids only.** The `device.key-rotated` lines name the worker's id; no key, proof or transcript is written anywhere, and the answer carries only the instant.
- The contract is `packages/plugins/access/contract/worker-rotation.ts`.

### The worker's half

A key a daemon wants replaced is replaced without a moment where the worker has no key or two. The replacement is **kept beside** the
identity (`identity.pending.json`, `0600`, written under a temporary name and renamed) until the daemon's answer settles it:
`rotated` renames it over `identity.json` in one atomic step; `refused` deletes it; **no answer** keeps both, and the session transport
tries the pending key once when the old one is refused (the browser's own recovery), promoting it when that opens. The NEW key signs
`deviceRotateMessage` over the session that carries it, so it can never be replayed in another session or for another device.

## The Android driver (the worker's half)

`packages/plugins/remotes/agent/drivers/android` shows and drives phones that **already exist** on the worker's machine: the emulators
(AVDs) defined there and USB phones that are plugged in. It never creates or deletes an AVD, and it installs an app only into an
emulator (a size-capped file the daemon sent, written to a private temporary file and removed after).

- **What it does:** list phones and AVDs, start and stop an AVD, a screen picture (`screencap`), tap, swipe, text and key input, the
  screen's text tree (`uiautomator dump`), install.
- **No shell on this machine.** `adb` and `emulator` run with an argv array. A phone id is a checked shape that cannot start with `-`;
  an emulator name must match one the machine lists; positions are bounded whole numbers; keys are names from a table.
- **The one shell is the phone's.** `adb shell` hands the joined words to the phone's own `sh`, so typed text is plain keyboard
  characters only (a newline, a non-ASCII character or a `%s` is a sentence, not a guess), turned into `%s` for spaces and wrapped in
  single quotes. Nothing typed is ever shell syntax.
- **Every failure is one sentence** (`{ ok: false, sentence }`): a missing `adb`, a timeout, an adb error with control characters
  stripped. Nothing throws for a bad request.
- **The hello says how many.** `fyw run --offer android` offers `android` with `counts: { android: N }` (AVDs defined plus USB phones
  that are ready), worked out at **every dial**; with none it leaves `android` out and says why. `counts` is optional, holds only names
  the hello also offered, and is listed by `GET /v1/remotes`.
- **Where the tools are:** `ANDROID_HOME` (or `ANDROID_SDK_ROOT`) when set, otherwise `adb` and `emulator` on PATH.

The phones lane asks it to do all of the above for the phone tab ([next section](#the-phones-lane-on-the-worker)); a phone is listed only while it is running and ready. **Not exercised against a real adb** by the unit tests (a fake that records argv); the integration test runs real programs standing in for `adb`; a real emulator is the proof run below.

## The Apple driver (the worker's half)

`packages/plugins/remotes/agent/drivers/apple` shows and drives iOS, iPadOS and watchOS **simulators that already exist** on a Mac worker
(`xcrun simctl list devices available`). It never creates, erases, deletes or clones one, and installs nothing.

- **What it does:** list, boot and shut down a simulator, a screen picture (`simctl io … screenshot --type=png -`), tap, swipe, text and
  button input (`idb ui …`), and the screen's text tree (`idb ui describe-all --json`). An **Apple Watch** simulator gets pictures and
  taps only. An iPad is told from an iPhone by its name; tvOS and visionOS are not offered.
- **No shell, on either side.** `xcrun` and `idb` run with an argv array. A simulator id must be a UUID and must also appear in what
  `simctl` just listed, and it is the listed spelling that reaches the command. Positions are bounded whole numbers, buttons come from a
  table (`home`, `lock`, `siri`, `side`), and typed text (plain keyboard characters, at most 200) follows `--`, so text that looks like a
  flag is still text. The text tree is parsed as data with a schema, capped at 500 nodes and 1 MiB.
- **Every failure is one sentence**, control characters stripped; nothing throws for a bad request, a missing tool or a timeout.
- **The hello says how many.** `fyw run --offer ios,ipados,watchos` offers each with `counts` (the simulators defined here, held to the
  64 a hello may say), worked out at every dial. A family with none is left out with one line; a machine without `xcrun` (any Linux
  worker) offers none of the three. `idb` is needed only to tap and read the tree: without it those calls are a sentence naming what to
  install, while pictures and boot still work.

Not yet: **the phones lane does not serve Apple simulators** (Android first); the driver is not asked to do anything over the bus. **No hardware check — the Mac mini is not here yet**: the unit tests use
fakes that record argv, so the real `simctl` JSON, `idb` flags and `describe-all` shape are still to be confirmed on a Mac.

## Declared gaps

- **Only the hosted relay.** A daemon that dials a relay of its own cannot be reached by a worker: the link names no rendezvous
  (the same declared gap as [relay-protocol.md](relay-protocol.md) §13 for a fresh browser).
- **`fyw run` serves Android phones on the `phones` lane; Apple simulators are not served yet.** The `phones` lane of a worker that offers `ios`, `ipados` or `watchos` is still unread (a lane nobody listens on drops its bytes, which is not a fault).
- **Phones: what is not done.** Pinch and any second finger; Rotate, Shake and Crown (greyed with a reason); starting an emulator or simulator from the app (a phone is listed only while it is running); typing anything but plain keyboard characters on Android (such a character fails alone; the text around it is still typed); a phone whose size changes by rotation keeps its listed size until its next picture.
- **The browser program must be installed on the worker.** `fyw` runs `fyd-browser-worker --host` (found by `FYW_BROWSER_PROGRAM`, beside
  `fyw`, or on the PATH); a machine without it does not offer `browser` and says why in the log. Every release channel puts the two side by
  side. In a source checkout the program is Node over the source entry (a wrapper named by `FYW_BROWSER_PROGRAM`).
- **A real window on Linux needs the user's own display.** The worker has no private X server: a `window` or stealth launch on a Linux
  worker with no `DISPLAY` refuses in a sentence, and headless works anywhere.
- **Web pages under a yes: the process of Chrome that fetches stands outside its sandbox**, as Chrome has it on Linux. What shows a page and what
  draws it stand inside.
- **Commands: what is not done.** A command has no input (a terminal has). **Not tried:
  Safari, real phones and a worker on macOS.** The passkey was pressed in Chrome only, and the worker ran on Linux only. On macOS there is no
  `/proc`, so an end finds the process groups and not what left them. The worker and its commands run as one user, so a command can read the worker's own key file; a second
  user for them is the next step.
- **With the machine's own token** a program on the daemon's computer can start a ferret under any other one and so use a yes that runs, and can
  press No. It can never press Allow: that is the passkey's.
- **A Ferretry update restarts the daemon, and with it the links**: what runs on a worker then ends. `--keep` does not change that.
- **One session lasts 12 hours at most**, this link's too: it is then made anew, and what runs at that moment ends. The yes goes on.
- For a minute and a half after a link ended a ferret is told that the computer links again by itself, and not that there is none.
- **Link activity is not an audit line.** A worker has `worker.registered` and `worker.revoked`; a reconnect is not an event, and a
  flapping worker would flood the bounded log.
- **Not exercised on a real service manager.** The unit and the LaunchAgent are rendered and driven through ports in tests; `systemctl --user`
  and `launchctl` themselves were not run in CI.

### Browser proxy choice

`--offer browser` is sufficient for every browser route, including an inheriting browser while the machine proxy switch
is off. There is no `proxy` offer or channel. The daemon decides the route for every launch and sends it on the browser
program's stdin, inside the existing end-to-end session. The worker holds no policy between launches. An unreadable launch
refuses with “update this worker”; it never guesses direct. A close is acknowledged by `ended` only after the browser
program exits. That program closes its relay and waits for Chrome and its driving process to exit before ending.

"The program exits" means its whole tree is gone. The browser host tells the worker, on a pipe the worker gave it, the
process group of the Chrome it started and when that group is confirmed gone: Chrome's leader ending is not that, because a
member of the group can outlive its leader without holding its pipes. The host confirms the group has no member left before it
retracts the group, says Chrome has exited or frees the profile, and while it cannot confirm that the worker keeps the group for
its sweep, so neither `ended` nor a replacement is admitted. A stop reaches the host first (it cancels
its startup, including the debugging-port probe, which also has its own two-second deadline); if the host does not end
within the grace, the worker kills it, then kills every group still reported and waits until none is left. Only then is
the identity free for a replacement and `ended` sent. Declared residual: a host killed in the instant between starting
Chrome and writing its record leaves a Chrome the worker was never told of.

A machine proxy sign-in is copied to a worker only after its exact worker/entry pair was approved with the owner's
passkey in Settings › Proxies, and after an audit naming the identity and worker id. The sign-in lives in the relay's
memory only, never the worker's argv, environment, profile, logs or audit. Both the worker and browser host refuse
secret-bearing input unless core limits and (on Linux) dumpability are confirmed closed. The link dropping stops all its
browsers as before. See [the same-user memory gap](secrets.md#worker-proxy-sign-ins).
