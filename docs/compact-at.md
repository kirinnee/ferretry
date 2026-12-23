# Compact memory at

A ferret re-reads its whole conversation on every step. The longer it is, the more every step costs, so a
long-running lead that is allowed to grow to the model's full window pays for a very large context on almost
every call. **Compact memory at** moves the point where the harness squeezes ("compacts") its own conversation:
smaller means cheaper steps, and the ferret keeps less detail between squeezes.

The value is `auto` (the harness's own trigger — the default, no change in behaviour) or a number of tokens.

## Where it is set

| Where                                  | How                                                                                                                                          |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| One ferret, at start                   | `fy start --compact-at 250k …`, `fy new --compact-at 250k …`, or `compactAt` on `POST /v1/ferrets`                                           |
| One ferret, later                      | `fy session compact-at <session> 250k` (`auto` for the harness's own, `inherit` to drop it)                                                  |
| One ferret, in the app                 | Actions › **Compact memory at**: Auto, 200k, 250k, 400k or a custom size                                                                     |
| Every ferret on a runtime or a profile | `compactAt:` in `runtimes/<name>.yaml` or `profiles/<name>.yaml` ([config-files.md](config-files.md))                                        |
| Read it                                | `fy status <session>` (the ferret's own value), `fy session compact-at <session>` (the same; without one it says that the runtime's applies) |

**A gap:** a ferret without a size of its own is told that its runtime's size applies, or Auto when the runtime sets none or its model
cannot take it. The daemon does not yet say which size that is; look at the runtime. In `--json` such a ferret has no `own`, and its
`effective` reads `auto` whatever the runtime sets. Nor does the daemon compare with what the process runs on: after a change, a later
read, or the same change again, does not repeat that a restart is needed.

A size is `250k`, `1m`, `250000` or `auto`. The runtime's value wins over its profile's, and the ferret's own
value wins over both. A ferret with no value of its own follows the default; an explicit `auto` on the ferret
overrides a login default, and `inherit` drops the ferret's own value so the default applies again — including a value the
ferret was started with, which does not come back after a clear.

## What is checked

- At least **100,000 tokens** — the smallest value Claude Code accepts for its own `/autocompact`. A smaller
  trigger would compact over and over without leaving room for work.
- At most the **model's context window**, when the daemon can tell it. A larger value could never trigger.

The value that would be **in force** is checked, not only one a person typed. A login default larger than a
ferret's model window is not used: the launch falls back to Auto rather than refuse to start, and the daemon's
log says so. A request that would leave a ferret on such a value — a number above the window, or
`inherit` onto a default the model cannot honour — is refused. A **start**'s own number above its model's window is refused the same way, before anything is written
(`fy start --compact-at 500k` on a 128k model); only a login default, or a value on a later relaunch after the model changed,
falls back to Auto. `--compact-at` takes `auto`, or a count such as `250k`, `1m`, `0.4m` or `250000` (v4's grammar); one
it cannot read is refused before anything is sent.

**When the window is not known** (a model whose list states none, or a runtime that is not published yet), a start's number is
accepted, and then it depends on the harness:

- **Codex** gets it. It compacts near the window it knows itself whatever larger number it is given, so the number cannot harm.
- **Claude Code** does not: a size above what the model holds would let the conversation outgrow it. The launch stays on Auto, unless
  the model's name ends in `[1m]`, which states a million.

**A size that was not used is said.** The ferret's own: on the ferret, in the answer of the start when that answer waits for the launch
(a detached or a queued start answers before it), in `fy compact-at <ferret>`, which then reads Auto and not the number, and at
**Compact memory at** in the app. A login's default: one line in the daemon's log. A Codex launch that cannot read its login's default
within 3 seconds starts without it and says so there too; it is never refused for it.

A refused value says which rule it broke and what is allowed. The config check (`fy config check`) applies the
floor to YAML; the window is checked when a ferret is started or changed, because it depends on the model.

## When it takes effect

It is a **launch setting** ([launch-settings.md](launch-settings.md)): it reaches a ferret when its CLI is next
launched — **Restart CLI**, a revive, a restart after `fy daemon restart` or a migration all build it again from
the ferret's saved config. A change on a running ferret says so ("takes effect when the ferret restarts"), and keeps saying so — on a read
and on a repeat of the same change — for as long as the process still runs on the value it launched with (read
from the launch arguments the daemon recorded). That value is the one the process actually uses, so the
last word wins: the flags of the owner's own settings come first and the daemon's own after them, on both harnesses, so a size set here wins
over one written there. A
ferret that is not running takes it at its next launch.

It is **not** sent to a running harness. Claude Code's `/autocompact` would do that, but it writes the login's
_shared_ settings file, so one ferret's choice would change every other ferret on that login. A value given at
launch overrides that file anyway.

| Harness             | How the launch carries it                                                                                                           |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Claude Code 2.1.281 | `autoCompactWindow` in the one `--settings` overlay the launch builds (shared with fast mode; Claude honours only one `--settings`) |
| Codex 0.170.0       | `-c model_auto_compact_token_limit=<tokens>`                                                                                        |

**The number is not the exact point on Claude Code.** It compacts earlier: set to 100k, Claude Code compacted at 66,000 to 69,000 tokens, 11 times
in one run (Opus 5.6, 23 December 2026). Codex 0.170.0 compacted at 120,000 used and not at 90,000 when set to 100k.

`auto` passes nothing, so the harness's own trigger and the login's own environment stay in charge.

**One exception on Claude Code.** On Auto, a model whose window is known to be 1M or more is launched with `autoCompactWindow: 1000000`, because
Claude Code 2.1.353 otherwise stops the ferret on its "Autocompact now defaults to 400k tokens" screen. A model with a smaller or unstated
window still gets nothing. The rule and its declared gap are in [launch-settings.md](launch-settings.md).

### An environment variable beats it

Claude Code reads `CLAUDE_CODE_AUTO_COMPACT_WINDOW` from the environment before its settings. A login that sets
it — the Kimi provider preset does, to `1000000` — overrides `compactAt`. Remove the variable from that login's
`env` to let `compactAt` through.

## What does not change

`auto` is the default, so nothing changes until someone sets a value. The value is not a quota or a limit: the
harness still compacts on its own at its usual trigger if the conversation reaches it first.
