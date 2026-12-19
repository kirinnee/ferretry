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

## Declared gaps

- **No program speaks this yet.** The worker program (`fyw`) and the Machines list arrive in later pieces; today a test is the
  only worker.
- **Nothing runs over the bus yet.** The registry exposes the bytes; the engine, grants and methods for a worker are the
  pieces that need them (FT-4).
- **Link activity is not an audit line.** A worker has `worker.registered` and `worker.revoked`; a reconnect is not an event, and a
  flapping worker would flood the bounded log.
