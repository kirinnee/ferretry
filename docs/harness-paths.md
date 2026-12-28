# Where the harnesses are

This document is the contract for how a Ferretry daemon decides where `claude` and `codex` live on
the host it is running on, what an operator may say about that, and what it reports back.

It is about **where the harnesses are**, and — since the wrapper pins the answer — **which one a session runs**. A start still resolves an account to the **absolute wrapper path the fleet manifest publishes** and launches that, never a harness command. See [CLAUDE.md](../CLAUDE.md) for why that rule exists. What changed is the last step: the wrapper itself no longer runs the harness by name (see "Which one a session runs" below).

> **5.0 status (docs lag the code).** The 5.0 code reads the harness program from `binary` and `searchPaths` in
> `config/harness-claude-code.yaml` and `config/harness-codex.yaml` (`packages/plugins/claude-code/contract/index.ts`,
> and Codex's beside it); any change to either is held for the owner. The `harness` block in `config/daemon.json` and the
> `FY_CLAUDE_BIN` / `FY_CODEX_BIN` / `FY_HARNESS_PATH` variables described below are 4.x surfaces the 5.0 code does not
> read. This page still describes the 4.x surfaces and the `packages/daemon` / `packages/fleet` paths; it is a declared
> GAP, not a rewrite, until the resolution rule is re-verified against the plugins.

## The bug this exists for

The daemon located a harness with a `which`-style lookup against **its own** environment. A daemon
started by **systemd or launchd at login inherits a minimal environment** — not the operator's
interactive shell — so `claude` works perfectly in their terminal and is invisible to their daemon.
There was nothing they could write down to fix it.

The CLI had already solved exactly this for the daemon binary: `resolveDaemonBinary` in
`packages/cli/bin/program.ts` reads `FY_DAEMON_BIN` before falling back to a `PATH` lookup, _because_
"systemd requires an absolute ExecStart, so a bare name on PATH is resolved here". The harnesses got
no equivalent. This document is that equivalent.

## What an operator may say

Two surfaces, and **both** exist on purpose. A unit file can set an environment variable and cannot
edit a JSON document; an operator with a shell can edit the document and should not have to write a
unit file. Offering only the variable would move the problem rather than fix it.

### `config/daemon.json`

```jsonc
{
  "harness": {
    // The exact file to run for one harness. Absent means "search for it".
    "paths": { "claude": "/opt/harnesses/claude" },
    // Directories to look in, in order, on top of whatever this daemon inherited.
    "searchPaths": ["~/.local/bin", "/opt/homebrew/bin"],
  },
}
```

Every value is a path: **absolute, or written against `~`**. A relative path is refused when the
document is parsed, because this daemon's working directory is whatever a service manager handed it,
so `bin/claude` names a different file depending on where the unit happened to start. `~` is
expanded when the declaration is read. **No credential belongs in this block, and none is one** —
this file travels into backups and screen shares like the rest of the document it sits in.

### Environment

| Variable          | Means                                                              |
| ----------------- | ------------------------------------------------------------------ |
| `FY_CLAUDE_BIN`   | The exact file to run for Claude                                   |
| `FY_CODEX_BIN`    | The exact file to run for Codex                                    |
| `FY_HARNESS_PATH` | Extra directories to search, colon-separated, as `PATH` is written |

A **blank** variable has said nothing: `FY_CLAUDE_BIN=` is not an override.

## The resolution rule

One rule, in the order an operator would expect it, applied per harness:

1. **explicit override** — the path they named, from `FY_<KIND>_BIN` or `harness.paths.<kind>`.
2. **extra search path** — `<directory>/<kind>` for each declared directory, the environment's
   first, then the document's.
   **Pinned copy** — between 2 and 3, the copy Ferretry itself installed when somebody ticked Claude Code or Codex on a
   machine that had none (under that plugin's `downloads/`). It is on no `PATH`, so a bare name never finds it. It is
   found ahead of `PATH` only because it exists, and it never exists unless it was asked for.
3. **inherited environment** — the ordinary `PATH` lookup this daemon has always done.
4. **install folders** — only when 1–3 found nothing: `~/.local/bin`, `~/.npm-global/bin`, `~/.bun/bin`, `~/.claude/local`,
   `~/.nix-profile/bin`, `${XDG_STATE_HOME:-~/.local/state}/nix/profile/bin`, `/usr/local/bin`, and
   `/opt/homebrew/bin` on macOS. A daemon's `PATH` is captured when its unit file is written, so a tool installed
   afterwards into a folder `PATH` never listed would otherwise stay invisible until a restart. Every harness uses this list; it has one owner (`packages/core/ferrets/contract/harness-fallback.ts`), shared by the setup
   scan and the Claude Code and Codex lookups. The setup scan cannot read `XDG_STATE_HOME` (Runtimes may not start
   `printenv`), so it searches `~/.local/state` there; the two Agent CLI lookups use the real value.

**Logins asks the same rule.** A sign-in, a sign-out, the 1-year token and a Codex renewal run the harness's own command, and
ask the harness's plugin for it at every use through the slot `logins.harness-programs`
(`packages/plugins/logins/contract/harness-programs.ts`), so a tool installed a moment ago is found with no restart. A tool that
is nowhere is said in words (`missingTool` on the ended sign-in), and the page offers to install it and to look again.

**The environment outranks the document**, per harness. Somebody repairing a service-managed daemon
edits the unit file, and a document that quietly outranked it would make that edit look ignored —
which is the same silent-configuration failure this whole surface exists to end. Nothing is hidden
by the choice, because every report names the key that produced the answer.

**A named path that this host cannot run is a stated failure, never a fallback.** An operator who
names a path has told the daemon something specific; searching on from there would find some other
`claude`, report success, and leave them believing they had configured something they had not. The
failure names the key to correct and says what the absence breaks.

**Nothing is ever launched to find out.** Every step is a lookup or a stat. Running an
operator-named binary as a side effect of a health check is not something this daemon does, and a
`--version` that hung would hang the boot. The one exception is a person LOOKING: Settings › Agent CLIs and `fy harness <claude-code|codex> status`
run the located file's `--version`, isolated and bounded, to show which version it is
([updating.md](updating.md) › "Updating Claude Code and Codex"). No report the daemon makes on its own does.
Reading `HOME`/`XDG_STATE_HOME` and the platform may run `printenv` / `uname -s` (fixed system programs, 10 s bound); the harness itself is never run.

**A declaration is read once per boot; the lookup is not.** Declarations are configuration and
change when the daemon is restarted, exactly like every other value in that document. Whether a
harness is installed _right now_ is asked at the moment of the lookup, so a harness installed after
the daemon came up is still found.

## Which one a session runs

The wrapper a session launches through ends in `exec <harness>`, and that word used to be the bare name
`claude` or `codex`, looked up on the **session's** `PATH`. So the file the operator configured, and the
one the import found, could differ from the one a session ran: a different `claude` earlier on `PATH`
won silently. The same resolution rule above now decides it. When the daemon writes a wrapper it resolves
the harness (`FY_CLAUDE_BIN` / `FY_CODEX_BIN`, `harness.paths`, search paths, then `PATH`) and writes
the **absolute path** into the `exec`. A decoy `claude` earlier on `PATH` is not run;
`packages/fleet/tests/integration/wrapper-harness-path.test.ts` proves it with a real shell.

A republish whose manifest is unchanged still rewrites a wrapper whose resolved path moved: the manifest
does not record the path, so the daemon also compares each wrapper on disk with the one it would write.

## What it reports

Every surface reports **which harnesses were found, the absolute path each resolved to, and which
rule produced it** — and, when one is not found, what that breaks.

- **At boot**, as a `harness commands located` milestone naming each harness, its path and its rule.
  It is said every time, not only on failure: an operator who has just written a line has no other
  way to see whether this daemon read it.
- **At boot, as an unfilterable notice**, when an explicit override names nothing runnable.
- **`fyd --check`**, as a `command` line per harness beneath the existing `harness` line, plus the
  consequence of each absence.
- **The doctor report** (`GET /v1/doctor` and the settings surface it feeds), as one check per
  harness. The report's own promise is "programs this daemon host needs, and what each absence
  breaks", and `found on PATH` answered neither _which_ `claude` nor whether an override took.

The doctor's stated limitation carries the same caveat it always did, widened by one clause:
resolving a program and stating that this host could run it is all any of this proves. **Nothing
here was launched**, so none of it says a harness is signed in, in credit, or able to reach its
provider.

## Where the code is

- `packages/daemon/src/lib/core/harness-readiness.ts` — the document schema, the declaration
  reading, the resolution rule, and every sentence built from them. There is **one** detector; a
  second one would be a second notion of what "installed" means.
- `packages/daemon/src/lib/runtime/config.ts` — the `harness` key on the operator's document.
- `packages/daemon/src/lib/core/doctor.ts` — the per-harness checks.
- `packages/daemon/bin/fyd.ts` — the only place both surfaces are available at once, so the
  declarations are read there, once, and handed to every reporter.

## Declared GAPs

- **A harness installed after the wrappers were written is picked up at the next republish.** The wrapper bakes in the path the daemon resolved when it was written. A boot (and every catalog change) republishes the fleet and rewrites any wrapper whose path moved, but a harness installed or an override edited while the daemon runs is not seen by a running daemon's wrappers until then. A harness that was not located when the wrapper was written is exec'd by name, which is the old behaviour and the only case where a decoy earlier on `PATH` can win.
- **There is no way to set this without editing a file.** Both surfaces are hand-edited — a JSON
  document or a unit file. A route and a settings panel would need the mutation machinery the grant
  surface has and this one does not; the daemon at least _reports_ what it read, from three places.
- **Only the document's declarations are schema-checked.** No schema stands between a unit file and
  the reader, so a relative directory in `FY_HARNESS_PATH` is kept rather than dropped: it finds
  nothing, and the report names every directory that was searched.
- **A resolved path is not verified to be the harness it claims to be.** A file named `claude` in a
  declared directory is reported as Claude. Confirming that would mean running it.
