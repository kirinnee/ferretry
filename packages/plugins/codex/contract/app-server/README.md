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
