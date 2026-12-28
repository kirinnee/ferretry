# Settings asked for in the chat (`fy setting`)

A person says "my voice is too fast"; the ferret puts a box into the chat; the person presses it. This page is the
contract: what a setting must declare, what a ferret may run, and what the app draws.

**A ferret can ask, never set.** No command, route or message carries a value to a device. The box is drawn from the words
of the ferret's command, checked again by the app, and the write is the person's own press on their own device.

## The path

1. The person says what bothers them.
2. The ferret runs `fy setting find <words>`, then `fy setting set voice.speed slower`. `fy` checks the words and answers
   "Nothing is changed yet"; it sends nothing anywhere.
3. The app reads the command off the transcript row (`ConversationRowEntry.fyCommands`), checks its words with the same
   reader `fy` used, and draws the box under that row.
4. The person presses "Use 1.0x". The value is written into this device's own store, the one Settings writes.
5. Undo puts back exactly the old value.

## Declaring a setting

A plugin lists it in its manifest (`ui.settables`, `packages/core/kernel/manifest/settables.ts`) and binds it in its app half
(`shell.settings`, `packages/app/src/shell/setting-bindings.ts`). A test fails a declared setting with no binding, and a binding
that does not take a value it is said to take.

| Field   | What it is                                                                                                               |
| ------- | ------------------------------------------------------------------------------------------------------------------------ |
| `name`  | `<area>.<setting>`, such as `voice.speed`. It is the word in `fy` and never changes                                      |
| `where` | `device`: kept in this browser, and only there                                                                           |
| `title` | What Settings calls it. The box shows this, never the ferret's words                                                     |
| `says`  | Words a person uses for it, for `fy setting find`                                                                        |
| `value` | A number with a range and a step, a switch, a choice, a window of the day (`times`), or a name only the device can check |
| `note`  | What the setting does not reach. `fy` tells the ferret and the box tells the person                                      |
| `page`  | The Settings tab that holds it                                                                                           |

The settings: `voice.speed`, `voice.voice`, `voice.read-aloud`, `voice.read-button`, `voice.pause`, `look.mode`,
`look.text-size`, `look.motion`, `layout.menu`, `layout.density`, `notify.quiet-hours` and the six notices `notify.needs-you`,
`notify.finished`, `notify.failed`, `notify.new-device`, `notify.prs` and `notify.requests`.

### The layout, and "On all my devices"

`layout.menu` (`side` or `bottom`) and `layout.density` are bound by the app's shell over this device's own layout store
(`shell/layout-setting-bindings.ts`), because the shell owns that store.

- **The key in force at this width.** A phone follows `phone.nav.side` and `phone.density` before `nav.side` and `density`, so
  the binding reads and writes the one the screen it stands on follows.
- **A press at a wide width leaves the phones as they are.** Neither built-in layout has a phone part, so a phone with no key of
  its own follows the wide key. A wide press therefore writes the phone's key beside it (`phone.nav.side`, `phone.density`) with the
  value a phone shows today, unless the phone already has its own (this device's, or the layout's); it is the same function for the
  press on one device and for "On all my devices", and Undo takes both away. Undo takes the phone's key away only while it still
  holds the value the press wrote: a phone value the person chose afterwards stays, and the wide key still goes back. A press at a
  phone width never touches the wide key.
- **Undo removes a key that was not there.** A device that follows the machine has no key; the box keeps a note of what the
  key held (`mark`) and `DeviceLayoutStore.restore` puts exactly that back, removing the key and an object it leaves empty.
- **"On all my devices"** is a second press on the box, offered only when every line of it can be kept there and the machine's
  Layouts and config routes are allowed. It is the person's own act, through today's route (`PATCH /v1/layouts/current`, the
  write `fy layout set` makes), at the key of this width. This device's own key would hide the change, so the same press takes
  it away. A ferret's credential is refused on that route and on the config write below (a test each). The box says one short
  line before the press (the setting's note) and puts the filled "Use … here" button first, so a keyboard that leaves little
  room still shows it; the longer sentence about "all my devices" appears only after that press.
- **A lost answer** is looked up before anything is said: if the PATCH's answer did not arrive, the file is read again and a key
  that is there means it was kept; if the file cannot be read either, the box says "It may not have been kept: look in Settings",
  never "Nothing was changed".
- **Its Undo** puts back both: the machine's key exactly as it was, by an edit of `layout.yaml` through the person's
  `PUT /v1/config/file` (the PATCH can set a key and never remove one), and this device's own. It refuses, and puts nothing
  back, when another device changed the layout since (the file just read, with its revision, is what the check and the write both
  look at), or when this device chose its own since.
- `layout.yaml`, `layouts/` and `themes/` stay closed to a ferret's own write: the box sets listed values by the press.

### Notices and quiet hours

The six notices and `notify.quiet-hours` are bound by Agenda over the one device filter store Settings writes
(`features/chat-settings/setting-bindings.ts`). That store does not follow other tabs, so a press and an Undo read the storage
first. `notify.quiet-hours` takes `22:00-07:00` (24 hours, this device's clock, it may pass midnight) or `off`. **Quiet hours
hide every notice, "needs you" included, and only on this device**: the setting's note says so on the box and to the ferret,
and turning "needs you" off warns before the press. The box shows the window's two times as fields, so a wrong guess is a
touch. The window is written everywhere on the box (the line, the button, the fields) as this device writes a time, "10:00 PM to
7:00 AM" or "22:00 to 07:00" by its habit; the stored value and what a ferret reads stay the 24-hour text. Undo gives back all
three fields, also a window that was off.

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
nobody can see in the command. It reads `fy setting set` and `fy show`; another plugin's box uses the same field. `voice.speed` counts for replies the device reads itself; the computer's own voice has its own line, Settings › Voice › Voice mode › Computer's voice (`replyVoice.speed` in `voice.yaml`).

## Declared gaps

- The small pictures of the layout page (`MiniShell`) and of the look are not in the box: they belong to the Layouts plugin and
  the box may not import another plugin's views. The box says the change in words.
- A box for the layout pressed at one width and drawn at another reads the setting at the width it was pressed at
  (`readAt`), so it still says "kept" and Undo puts back the key it wrote, whatever the width is now.
- Only settings of this device can be asked for, and each waits for the press; a setting that a ferret may change by itself
  needs its own words here and in the ferret's instruction. Settings of the computer are files ([config-files.md](config-files.md)).
