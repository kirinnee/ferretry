# Settings asked for in the chat (`fy setting`)

A person says "my voice is too fast"; the ferret puts a box into the chat; the person presses it. This page is the
contract: what a setting must declare, what a ferret may run, and what the app draws.

There are two kinds, and each says so in its box:

- **A device's** (the look, the voice of this phone). **A ferret can ask, never set.** No command, route or message carries a
  value to a device. The box is drawn from the words of the ferret's command, checked again by the app, and the write is the
  person's own press on their own device.
- **The computer's** (how many helpers, the agenda). It is one key of a configuration file. The ferret's command changes it at
  once, where the owner lets agents change settings; what allows more than before waits for the owner. The box says what it is
  now and puts the old value back.

## The path of a device's setting

1. The person says what bothers them.
2. The ferret runs `fy setting find <words>`, then `fy setting set voice.speed slower`. `fy` checks the words and answers
   "Nothing is changed yet"; it sends nothing anywhere.
3. The app reads the command off the transcript row (`ConversationRowEntry.fyCommands`), checks its words with the same
   reader `fy` used, and draws the box under that row.
4. The person presses "Use 1.0x". The value is written into this device's own store, the one Settings writes.
5. Undo puts back exactly the old value.

## The path of a computer's setting

1. The ferret runs `fy setting set helpers.at-once 5`.
2. `fy` reads the file through `POST /v1/agent/config`, changes the one key (comments and other keys stay) and writes it against
   the etag it read. A file that moved is read again, once. **A file with a change already waiting for the owner is not
   written**: the whole text would be saved over that change and mixed into it.
3. The daemon alone decides: in effect, held for the owner, or refused because the switch "Ferretry settings" is off (the
   ferret is told, exit 1).
4. `fy` prints one line per setting that the app reads, with the value before (`settingAnswerLine`). It comes first, because a
   chat keeps only the first 2 KiB of a long answer.
5. The box reads the file itself for "now", again whenever the daemon says it moved. So every device says the same, and an old
   box says what is true today: in effect, waiting, back at the old value, or changed again since.
6. Undo is the person's own `PUT /v1/config/file` of that key. A key that was absent is removed again. An Undo that allows
   more than now is held like any edit.

**The value before is a claim.** Any program can print such a line. It is taken only when the setting takes such a value, and
the button says what it would write ("Undo: back to 20").

**A command the app cannot read** (`fy setting set helpers.routing "$(cat new.txt)"`, or one inside a script file) changed the
setting all the same. Then the printed line alone tells of it, and the box is drawn only when the file holds what the line says. A
long text is known by a short mark, so an Undo is still refused once somebody changed it again.

## A file changed another way

A ferret can also change a setting with `config_write`, an editor or a shell command. The same box stands under that row.

1. When another version of a file with a declared setting comes into effect, the daemon keeps the ONE version it replaced, in a
   record of its own (`state/kernel/config-before/`). The accepted record, which the holds stand on, is untouched. This record
   may be lost: then there is no box, and nothing else changes.
2. `GET /v1/config/file` then says `changed`: when, which declared settings moved and what they were, and `ferret` when a
   ferret's own config door wrote it. A save found in the file says `found` instead: the daemon knows what changed, not who.
   Of the old text nothing else leaves the daemon, and a value the read mask cuts is left out.
3. The row that names the file and began last before that moment draws the box. For a `found` change it says "Changed in the
   file packs.yaml."
4. Undo is the same press as above.

**Only the newest change of a file is known.** A box that is on the page says "changed again since"; after a reload an older
change draws none. A change that waited and was allowed later is not tied to a row.

A person who runs `fy setting set` in their own terminal changes the file as themselves, over `PUT /v1/config/file`.

## Declaring a setting

A plugin lists it in its manifest (`ui.settables`, `packages/core/kernel/manifest/settables.ts`) and binds it in its app half
(`shell.settings`, `packages/app/src/shell/setting-bindings.ts`). A computer's setting needs no binding. A test fails a declared setting with no binding, and a binding
that does not take a value it is said to take.

| Field    | What it is                                                                                                          |
| -------- | ------------------------------------------------------------------------------------------------------------------- |
| `name`   | `<area>.<setting>`, such as `voice.speed`. It is the word in `fy` and never changes                                 |
| `where`  | `device`: kept in this browser, and only there. `computer`: a key of a configuration file                           |
| `stored` | A computer's setting: the file, the key, what a file without the key means, and the keys that go with the old value |
| `title`  | What Settings calls it. The box shows this, never the ferret's words                                                |
| `says`   | Words a person uses for it, for `fy setting find`                                                                   |
| `value`  | A number with a range and a step, a switch, a choice, a name only its place can check, or a text                    |
| `note`   | What the setting does not reach. `fy` tells the ferret and the box tells the person                                 |
| `page`   | The Settings tab that holds it                                                                                      |

The first settings: `voice.speed`, `voice.voice`, `voice.read-aloud`, `voice.read-button`, `voice.pause`, `look.mode`,
`look.text-size` and `look.motion`.

Of the computer: `helpers.routing`, `helpers.at-once`, `helpers.depth`, `agenda.mode`, `agenda.reminder`,
`agenda.deadline-hours`, `voice.short-words`, `voice.fix-names`, `voice.stop-words`, `voice.clean-up`, `usage.time-zone`,
`runtimes.default` and `runtimes.auto-resume`. `helpers.routing` is ONE text for all kinds of work: a ferret reads it first
(`fy setting show helpers.routing`) and sets it whole.

## The words

| Command                                              | Meaning                                                      |
| ---------------------------------------------------- | ------------------------------------------------------------ |
| `fy setting find voice too fast`                     | which settings fit, and what each takes                      |
| `fy setting show voice.speed`                        | one setting; its value now is on the device, unknown to `fy` |
| `fy setting set voice.speed 1.2`                     | one value                                                    |
| `fy setting set voice.speed slower`                  | one step from what the device holds                          |
| `fy setting set voice.speed --by -0.3`               | an amount from what the device holds                         |
| `fy setting set look.mode=dark look.text-size=large` | several, in one box                                          |

A step exists because a ferret does not know the value on the person's device, and must not guess it.

## What the box does

- **It starts nothing by itself**: not when it is drawn, not after a reload, not on a second device.
- **Now and then**: "1.1x → 1.0x", with − and + for a setting that has an order, and "Hear it" where it can be heard.
- **Several settings, one press.** A line can be switched off first. All are written or none.
- **A second step is never offered.** The device remembers a press (`fy:conversation:setting-changes`: setting names, old and
  new values and times; the newest 50), so a box drawn again after a reload shows what was kept, and Undo still works.
- **A double press is one press.** "Undo" stands where "Use" stood, so the box takes no second press for half a second.
- **A name the device is still looking for** (a browser lists its voices late) is "still looking", never "none".
- **Changed since?** Then there is no Undo, and the box says why.
- **Old requests fold.** A newer box for the same setting, or 12 hours without a press, leaves one line with "Open again".
- **A command that failed, or that the app cannot read whole, draws nothing.**

## Which commands become a box

The reader (`packages/plugins/conversation/app/chat/fy-commands.ts`) finds `fy` commands inside a shell call and hands out only
words it could read exactly. It refuses a word the shell would expand (`$X`, `$(…)`), so a box never shows a value
nobody can see in the command. It reads `fy setting set` and `fy show`; another plugin's box uses the same field.

## Declared gaps

- The computer's own voice has no speed setting yet, so `voice.speed` says that it counts for replies the device reads itself.
- One command changes settings of one place: a device's and a computer's, or two files, need two commands.
- A change that waits is allowed in its pop-up or in Settings › Files, not in the box yet.
- When the old text of `helpers.routing` is too long for the 2 KiB the chat keeps, the box has no Undo and says so.
- Budgets have no name here yet; they are files ([config-files.md](config-files.md)).
