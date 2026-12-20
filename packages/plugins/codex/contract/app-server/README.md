# Codex app-server wire types

The TypeScript types of the messages `codex app-server` speaks, **generated** from the exact Codex release the plugin pins
(`../../daemon/lib/release.ts`), checked in under `generated/<version>/` and pruned to what our client uses.

- `roots.txt` — the paths the client uses (sorted, one per line). The kept files are their import closure.
- `generated/<version>/` — what `codex app-server generate-ts --experimental` wrote for those roots, byte for byte, plus one
  flat `index.ts` and `PINNED_WIRE_VERSION`. Never edit by hand.

```sh
bun scripts/local/codex-wire.ts generate   # rewrite generated/ for the pinned release
bun scripts/local/codex-wire.ts check      # fail on any file that differs, is missing or is stale
```

The script downloads the pinned tarball and refuses it unless its size and SHA-256 equal the pinned ones, before `tar`
runs; it never uses the `codex` on PATH. The `Codex Wire Types` workflow runs `check` on a pull request that changes the
pin, `roots.txt`, the generated folder or the script. After a bump with `scripts/local/pin-npm-harness.ts codex <version>`,
run `generate` and commit the result.

## The client's pure half

`../../daemon/lib/app-server/` reads these types and nothing else; no pipe, clock or file is touched there.

| File            | Owns                                                                                                                                                                                                                |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `events.ts`     | `parseServerMessage(line)` → one `CodexEvent` (the tail Translator's `E`), or `ignored`, `wire-error`, `reply`, `rpc-error`. Never throws; a wire error names fields, never values.                                 |
| `view.ts`       | `reduce(view, event)`: per thread the turn state (`isIdle`, `activeTurnId`, `phaseOf`), open reply drafts, held approvals, reconnect gaps, token usage, how often the next-turn queue changed; account rate limits. |
| `rpc.ts`        | `CodexRpc`: request ids, replies matched by id, deadlines, late replies dropped, an id never used twice. Time is an argument.                                                                                       |
| `ws-frame.ts`   | WebSocket (RFC 6455) client framing: masked frames out, `WsReader` in (fragments, ping/pong, close), the upgrade request and its answer. Keys and masks are supplied by the caller.                                 |
| `wire-check.ts` | `reads<Generated>()(schema)`: a reader that names a field the generated type lost or retyped fails `task check`.                                                                                                    |

The fixtures `tests/fixtures/app-server-0.174.0/*.jsonl` are what the pinned binary wrote to a fake model; re-record them with
`tests/realworld/record-app-server-fixtures.test.ts`.

## The link (the impure half)

`../../daemon/adapters/app-server-link.ts` is the one connection from the daemon to a ferret's own `codex app-server`, behind the
`CodexLink` port in `../link.ts`. It spawns `codex app-server proxy --sock <path>` (a raw byte pipe to the server's unix socket;
checked against the pinned 0.174.0 binary: the proxy takes the WebSocket upgrade `ws-frame.ts` builds), speaks WebSocket and
JSON-RPC over its stdin and stdout, and turns what the server writes into `CodexEvent`s with the pure half. The rules it keeps:

- **One thread, the launch's.** After `initialize` (with `experimentalApi`) and `initialized` it resumes the thread id it was given and
  nothing else; it never asks `thread/loaded/list`. The server writes every thread's notifications to every client (measured), so
  events of any other thread, such as the TUI's side threads, are dropped. A thread with no turn yet has no rollout and cannot be
  resumed (measured: "no rollout found"), so a refused resume is retried like any other lost connection.
- **It never answers a server request.** The TUI shares the server and the first answer wins, so even `-32601` for a request this
  client does not read would pre-empt the TUI's approval. A request becomes an event (approvals) or is logged by method and id.
- **A lost connection is replaced** after a capped, doubling wait; waiting requests fail with `link-down`, and the stream says
  `reconnected` and then re-states the thread with a snapshot, so the view ends open drafts and re-learns the turn state.
- **A request's deadline fails that request only**; a reply that comes after it is dropped and can never answer another request.
- **`stop` closes our end only:** a close frame, then the proxy child. The server and the TUI are not touched and no request is made.
- **The log holds method names, ids, counts and field paths** and no word the server or the thread said.

Declared gaps: the link follows the one thread id it was given, so a TUI that moves the conversation to a NEW thread (for example
`/new`) leaves it blind until the launch names the new id; sending, stopping and answering approvals are later changes that use this port.
