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
