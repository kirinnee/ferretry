# The writing prompt

One prompt the owner owns tells every ferret how to write: task titles and specs, agenda asks, topic pages and any
title. It starts from the site style and is changed in one place.

## Where it lives

`$FY_HOME/config/writing.yaml`, one key:

```yaml
prompt: |
  Write for a reader who skims. ...
```

It is a config file like any other ([config-files.md](config-files.md)): human-editable, comments survive a save (a
reset included: it writes a blank `prompt`, which already means the default, so the key and the comments around it
stay), a broken file keeps its last good version in effect and a raw secret is refused. Words cannot widen spend or
authority, so `loosens` is `neverLoosens`, but one thing is still held for the owner: a `${secret:NAME}` reference a save
adds (the kernel holds every new reference). The old prompt then stays in effect, the answer says so, and Settings and
`fy writing set` show what waits; the owner confirms it in the Files panel or with `fy config confirm writing.yaml`. Absent, or with a blank
`prompt`, the built-in prompt applies (`DEFAULT_WRITING_PROMPT` in `packages/plugins/writing/contract/prompt.ts`):
titles of 2 to 6 words, the answer first, one idea per line, short lines, plain words, what to leave out, in
Durian Markdown.

**Why its own file, not `instructions/<name>.yaml`:** that folder holds components a profile names, so a prompt kept
there would reach only the ferrets whose profile includes it. The writing prompt is machine-wide and reaches every
ferret, so it is a plugin's own file (as `lessons.yaml` is), owned by the `writing` plugin.

## Who reads it

- **Every launch** gets it as an instruction (`launch.parts`, id `writing-prompt`), read when the ferret starts, so an
  edit is in the next ferret started. Leads and helpers both read it.
- **Every running ferret** is told when the owner saves a new prompt (Settings or `fy writing set`/`reset`): a queued
  message that does not interrupt carries the whole new prompt and says it replaces the old, so it is in the ferret's
  context before its next write. It is the same way a passive-learning switch reaches a running ferret (listed as
  **live** in [launch-settings.md](launch-settings.md)). A stopped ferret is not woken; it reads the prompt at its next
  launch. A ferret that cannot be reached is logged and never fails the save. A **held** save tells nobody: the old
  prompt is still the one in effect.
- **Board and Asks** ship the line "follow the writing prompt" (`plugins/board/instructions/*.md`,
  `core/asks/instructions/asks.md`); this plugin ships the prompt itself, so a style change is made once.
- **`fy writing`** prints the current prompt from the daemon. A running ferret reads it there when it may have changed.

Declared gap: an edit made by hand in `writing.yaml` is not announced. It is in every ferret launched afterwards, and a
running ferret reads it with `fy writing`.

## Who changes it

- Settings › Writing: an editor over the file, with a button to go back to the built-in prompt.
- `fy writing set <file>` (`-` reads stdin) and `fy writing reset`.
- By hand in `writing.yaml`.

`GET /v1/writing` (any credential this daemon issued) and `PUT /v1/writing {text, etag}` (a person's `fleet.configure`
act; a ferret never rewrites the prompt it is told to follow). The answer is one document read as ONE snapshot (the etag
first, then the text and state, so a hand edit the watcher has not reloaded yet is never shown under the new etag):
`text`, `isDefault`, `etag`, `problems` (a broken file) and `held` (what waits for the owner; `text` is then still the old
prompt). Settings names the etag it read, so a save there never lands over a change the owner has not seen (409
`writing_conflict`); a refused save keeps the owner's draft in the editor, shows the stored text beside it, and lets
them save over it or take it. `fy writing set` reads the etag and writes at once, so it overwrites what is there now.
Blank text writes a blank `prompt`, which restores the default.
