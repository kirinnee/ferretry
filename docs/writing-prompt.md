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
- **Every running ferret** is told when the prompt IN EFFECT changes, whoever changed it: the daemon watches the file,
  not one route, so a Settings save, `fy writing set`/`reset`, `fy config`, a hand edit and the confirm of a held edit
  all reach it the same way. The telling is a **note under the ferret's next message** (`{ kind: 'agenda', delivery:
'with-next' }`, [message-delivery.md](message-delivery.md)): one paragraph that opens "Ferretry changed the writing
  prompt" and says to run `fy writing` and follow what it prints before the ferret's next write. It is never a turn of
  its own: an idle ferret is not woken and a working one is not interrupted. It carries no prompt text and is never
  recorded as the owner's words (it is a known sentence of the Mailbox, part Writing, and the app takes it off the
  bubble again).
  - **Only a change in effect is told.** The daemon remembers the prompt it last told: a rewrite that leaves the prompt
    as it was, a repeated save and a **held** save (the old prompt is still in effect) tell nobody, and the confirm of
    that held edit tells everybody once.
  - **One telling at a time, newest words.** Tellings run in turn, and each compares the prompt in effect when it
    sends with the last told, so an older save never lands after a newer one.
  - A stopped ferret is left no note at all (it is not on the list): it reads the prompt at its next launch. A ferret
    that cannot be reached is logged and never fails the save.
  - **Cost.** None in turns: no ferret is woken by it. Of several notes waiting for one ferret, only the newest goes.
  - **Who hears it is unchanged:** every running ferret of the machine, helpers too, each with its own copy (it is an
    order for its own next write, not news of a task).
- **Board and Asks** ship the line "follow the writing prompt" (`plugins/board/instructions/*.md`,
  `core/asks/instructions/writing.md`); this plugin ships the prompt itself, so a style change is made once.
- **`fy writing`** prints the current prompt from the daemon. A running ferret reads it there when it is told the prompt
  changed (above), and Board and Asks tell it to follow what it prints.

The note is sent by the Writing plugin in the Agenda's note voice, which Conversation lets Writing use for this one
purpose, as it lets Board and Topics; the Mailbox keeps only the known sentences (`isCarriedNote`), so nothing else
can go that way.

## Who changes it

- Settings › Writing: an editor over the file, with a button to go back to the built-in prompt.
- `fy writing set <file>` (`-` reads stdin) and `fy writing reset`.
- By hand in `writing.yaml`.

`GET /v1/writing` (any credential this daemon issued) and `PUT /v1/writing {text, etag}` (a person's `fleet.configure`
act; a ferret never rewrites the prompt it is told to follow). The answer is one document read as ONE snapshot (the etag
first, then the text and state, so a hand edit the watcher has not reloaded yet is never shown under the new etag):
`text`, `isDefault`, `etag`, `problems` (a broken file) and `held` (what waits for the owner; `text` is then still the old
prompt). A save answers the same document plus `inEffect`: whether THIS save is the prompt now (`false`: held). The
writer says so itself, so a newer save that lands between this one's commit and its reply cannot make it read as held. Settings names the etag it read, so a save there never lands over a change the owner has not seen (409
`writing_conflict`); a refused save keeps the owner's draft in the editor, shows the stored text beside it, and lets
them save over it or take it. `fy writing set` reads the etag and writes at once, so it overwrites what is there now.
Blank text writes a blank `prompt`, which restores the default.
