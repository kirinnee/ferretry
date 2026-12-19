# Remote machines: the worker link

A **worker** is another machine that dials in to this one: a paired record of its own kind
([pairing.md](pairing.md#workers-another-machine-that-dials-in), `platform: "worker"`, every grant off). The `remotes` plugin
(`packages/plugins/remotes`) owns the one socket it dials and the registry of workers whose links are up. What runs over a
link (a phone screen, a remote browser, a proxy switch) belongs to the piece that uses it.

## The link

`GET /v1/remotes/link` is a **stream session** ([relay-protocol.md](relay-protocol.md) §14), so it rides the relay (or a direct
socket) like any stream. Its route declares `principal: 'worker'`: Gate admits a registered worker there and nobody else, and
refuses that worker on every other route ([grants.md](grants.md#a-worker-machine-reaches-only-its-own-route)). The accept asks
again that the session proved a device; the worker's id is **the device id the session proved**, never a word of its hello.

| Frame                          | Meaning                                                                                                            |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------ |
| worker → daemon, text, first   | `{"t":"hello","protocol":"ferretry-remotes/1","name":"…","capabilities":[…]}`; within 10 s of the stream opening   |
| daemon → worker, text          | `{"t":"welcome","protocol":"ferretry-remotes/1","worker":"<device id>"}`                                           |
| either way, binary, after it   | the [process bus](process-bus.md): length-prefixed frames, in `data` frames; the bus parses and bounds every frame |
| a text frame after the welcome | a protocol error: the link closes                                                                                  |

**Capabilities** are `android`, `ios`, `watchos`, `browser` and `proxy` (`REMOTE_CAPABILITIES`). A hello that offers any other
name, repeats one, is malformed, names another protocol or carries a field it does not know is refused **with one sentence**:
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

## The bus transport

The bus engine does not know what carries it. The plugin's `StreamByteLink` is a byte link (the five calls the kernel's own
stdio, socket and message-port links implement) over the stream's `data` frames; the host link (FT-4) puts the kernel's framed
transport on top of it, so the length prefix, the size cap (`too-large`) and the `malformed` close stay the bus's own. A plugin
does not import the kernel's engine, which is why the link is handed over as bytes. A bus byte is **never dropped**: a session
drops a binary frame it is backed up on, so the link takes no more while more than 256 KiB wait in the session, answers `0`, and
says `onWritable` when there is room. The registry hands each new worker's `bytes` to its listeners synchronously, before the link
reads another frame, so a listener sees the worker's first bytes.

## The worker program: registering

`fyw register <link>` (`packages/plugins/remotes/agent`, compiled per target beside `fyd`; its name is the `bin` key of the
package, never typed twice) is how a machine becomes a worker. It takes the **whole pairing link** that Add machine shows, not the bare
code: the link carries the daemon's fingerprint, and the worker proves the daemon against it before the code leaves the machine
([relay-protocol.md](relay-protocol.md) §14, pair mode). A bare code is refused with a sentence saying so.

1. It reads the hosted relay's advertisement (the same read the browser makes) and opens a sealed `pair` session through the
   rendezvous, using the app's own client (`/app/pair-client`, a leaf entry over `pairOnLeg`, not a copy). **It dials out
   only**: it never listens, and it never tries the daemon's own address, which from another machine may be a private address that is
   someone else's. A relay switched off or unreadable is a sentence and a non-zero exit.
2. It generates an Ed25519 key, redeems the worker code with the public half, and checks the daemon's sealed answer names the daemon the
   link named.
3. It saves the key **once**: `identity.json` at `0600` in a `0700` directory (``, else `/fyw`, else
`~/.config/fyw`), written under a temporary name and hard-linked into place, so a second register can never replace the first (that
   would orphan the daemon's record of this machine). The private key is non-extractable in memory after that export, and is never
   printed, logged or put in an error.

**It refuses to start on an exposed key file.** Any command first reads the key file and refuses, with a sentence naming the path
and the mode, a file or directory another user can read, one owned by someone else, or a link: tightening the mode afterwards would not
un-read a key somebody may already have, so the person is told to remove the machine in the app and register again. A damaged file is
refused without quoting it.

A wrong, spent or expired code is one sentence and exit 1; nothing is saved. A session that ends after the code was sent says the
machine may be registered without a key here, and to remove it in the app.

## Declared gaps

- **`fyw` only registers.** Staying connected (backoff, reboot, key rotation, `4403` stop) and the install line are the next piece. It is
  compiled by `scripts/release/compile.sh` but not yet carried by the release archives, the Homebrew cask or the Nix package.
- **Only the hosted relay.** A daemon that dials a relay of its own cannot be reached by a worker: the link names no rendezvous
  (the same declared gap as [relay-protocol.md](relay-protocol.md) §13 for a fresh browser).
- **Nothing runs over the bus yet.** The registry exposes the bytes; the engine, grants and methods for a worker are the
  pieces that need them (FT-4).
- **Link activity is not an audit line.** A worker has `worker.registered` and `worker.revoked`; a reconnect is not an event, and a
  flapping worker would flood the bounded log.
