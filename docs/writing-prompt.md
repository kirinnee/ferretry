# The writing prompt

One prompt the owner owns tells every ferret how to write: task titles and specs, agenda asks, topic pages and any
title. It starts from the site style and is changed in one place.

## Where it lives

`$FY_HOME/config/writing.yaml`, one key:

```yaml
prompt: |
  Write for a reader who skims. ...
```

It is a config file like any other ([config-files.md](config-files.md)): human-editable, comments survive a save, a
broken file keeps its last good version in effect, a raw secret is refused, and an edit never needs the owner's
confirmation (words cannot widen spend or authority, so `loosens` is `neverLoosens`). Absent, or with a blank
`prompt`, the built-in prompt applies (`DEFAULT_WRITING_PROMPT` in `packages/plugins/writing/contract/prompt.ts`):
titles of 2 to 6 words, the answer first, one idea per line, short lines, plain words, what to leave out, in
Durian Markdown.

**Why its own file, not `instructions/<name>.yaml`:** that folder holds components a profile names, so a prompt kept
there would reach only the ferrets whose profile includes it. The writing prompt is machine-wide and reaches every
ferret, so it is a plugin's own file (as `lessons.yaml` is), owned by the `writing` plugin.

## Who reads it

- **Every launch** gets it as an instruction (`launch.parts`, id `writing-prompt`), read when the ferret starts, so an
  edit is in the next ferret started. Leads and helpers both read it.
- **Board and Asks** ship the line "follow the writing prompt" (`plugins/board/instructions/*.md`,
  `core/asks/instructions/asks.md`); this plugin ships the prompt itself, so a style change is made once.
- **`fy writing`** prints the current prompt from the daemon. A running ferret reads it there when it may have changed.

Declared gap: a ferret already running keeps the prompt it started with; nothing pushes an edit into it.

## Who changes it

- Settings › Writing: an editor over the file, with a button to go back to the built-in prompt.
- `fy writing set <file>` (`-` reads stdin) and `fy writing reset`.
- By hand in `writing.yaml`.

`GET /v1/writing` (any credential this daemon issued) and `PUT /v1/writing {text, etag}` (a person's `fleet.configure`
act; a ferret never rewrites the prompt it is told to follow). A save names the etag it read, so it never lands over a
change the owner has not seen (409 `writing_conflict`). Blank text removes the key, which restores the default.
