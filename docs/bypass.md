# The way past a no (`fy bypass`)

When Ferretry refuses a ferret, the refusal carries one ready line. With it the ferret asks the owner for **exactly the call that was refused**.
The owner gets one Request with Allow and No. Allow runs that call, once, and the ferret is told what came of it. The ferret goes on with other
work meanwhile, and makes no item of its own for it: the Request is the one question.

## The path

1. A ferret's call is refused with a `403`. The refusal keeps its own words and code and adds:
   `To ask the owner for exactly this call: fy bypass a1b2c3 --why "<one sentence>".` The code also stands in the field `bypass`.
2. `fy bypass a1b2c3 --why "The project is finished."` sends the code and the sentence (`POST /v1/bypass`, a route only a ferret may call; no page does, so it closes no open page after an update), nothing else. With no code it is the
   last call that was refused.
3. One Request is raised (raise key `bypass:<ferret>:<code>`), in the chat, the agenda and on the phone like every other. The title says who
   asks for what, with a ferret by its callsign and a project by its name. Below it stand what the act means, the reason in the ferret's own words,
   and the exact call with everything it sends, both drawn as written and whole. The Request gives no advice of its own.
4. **Allow** sends that call again, unchanged, as the person who pressed. **No** runs nothing. Both are told to the ferret, with their words.

One place does it for every door: the dispatcher (`packages/core/kernel/host/dispatch.ts`) hands each refusal of a ferret's call to
`packages/core/kernel/host/bypass/bypass.ts`. No plugin does anything for it.

## Who it runs as

The call goes through the same table as every call, with the session of the device that pressed. So its grants, its unlock and its passkey are asked
as when the person presses the button of that act in the app: a door that wants a passkey shows the prompt on that press, and the call runs
after it. The security log names the person. The ferret gets no right that lasts. A yes is taken from a paired device only
(`right-questions.ts`), never from the machine's own token, which every program on the machine could hold.

## A no that is a plain answer: `gh` and `git push` in a pane

The stand-ins in a ferret's pane print a sentence (`{ refused }`, status `200`), so a `403` never comes. The door that made the sentence says so
itself: `call.wouldPass({ act, words, capability, run, longest })` means "a person's own call would pass". The dispatcher then puts the same line at
the end of the sentence, and cuts the refusal before it, never the line, when both are longer than the client of that door takes (`longest`).

Allow sends the refused call as every other, but `run` stands in the place of the door's handler, behind the question a door for persons alone
asks: `capability` (setting up Git accounts, for both), the unlock and the passkey of the device that pressed. A merge claims its passkey as the
person's own merge does. `run` lives in memory only: no address, header or body leads to it, and a person who calls the same address gets the door
itself. It writes its own line in the security log, with the person's name.

- `gh`: that one command runs, with its rows open for this one run.
- `gh pr merge`: the pull request is read when the line is offered. Its number and repository stand in the title, its commit under it, and the
  command that runs is held to that commit. It is read once more right before the send: with another commit nothing is merged, the question goes, and the ferret is told
  to ask anew, which takes the older question away. When it can not be read, or when `--auto` would leave the commit to GitHub, there is no line and
  the refusal says what to do. Where merging is open to ferrets, as it is from the start, none of this happens: the ferret merges.
- `git push`: nothing runs, for a push needs the ferret's own folder. The yes leaves a pass for that ferret and exactly that push, for ten minutes and
  one use, and the ferret is told to run the same command again. A yes to a change of the default branch holds the branch and both commits: another
  commit, an overwrite or a delete is asked anew. A yes to push to a repository at all says nothing about its default branch.
- `git` to another host: only Git's own commands, to a host that is not GitHub under any of its names. The Request names the repository and the host.
  It says that the computer's own ssh settings can lead that name to GitHub too, where nobody asks about the branch then: the settings are not read
  for it, because reading them can run a command out of them. An ssh option Ferretry does not take is no other host: the refusal names the option and says to run the same without it, and nobody is asked.

A text that holds a kept secret, a command this `gh` has for nobody and a question that already waits carry no line.

## A question in the door's own words

A door that has more to say than an address and a body gives the whole question (`OwnCard`, with `wouldPass`): its title, what a press does, and the parts
that are drawn as written, before the ferret's reason and the call itself. Its buttons are **Start** and **Not now**. A ferret has one open question of
such a kind, the newest; it goes when its ferret has ended, and the lead of a helper is told once that it was asked. The one door so far is a
top-level start ([pack-mode.md](pack-mode.md#a-start-with-the-owners-yes)).

With the Agenda off, or in a place that draws the plain question, the parts of every such question are read beside it, and a yes waits until they stand on the screen.

## What is kept, and where

- **Only in memory.** A call can hold a value, so it is never written to a file, a log or the Request as it was: there everything that looks like
  a credential reads `•••• (hidden)`, and a long call says how much of it is not shown.
- **After a restart** of Ferretry its Request is taken away and the ferret is told to run the same command again at once, which asks anew.
- The newest 20 refused calls of a ferret are kept until they are asked for. A call over 256 KiB is not kept, and its refusal carries no line.
- **Twice is once**: the same call asked for again finds its Request; two presses run it once. Another call, or other arguments, is another Request.
- **What the person who pressed reads.** A door may answer with one line of its own for them (`did`, beside `told` for the ferret), such as
  "Started: Otis". In the window it stands where the button was; a door without one leaves "Sent: Allow" there. Neither is shown elsewhere: the
  item's own page closes and the chat says "Answered …: Start", and in the chat the question folds to "Allowed". The line is kept with the
  answer, so the same press sent twice reads the same.

## What the ferret is told

That it is done, and the door's answer only for a read or a piece of ordinary work, never when the answer holds something that looks like a
credential. A command that ended with an error ran, but it is not done: the first paragraph says how it ended. What a command printed is named as
that, not from the owner and no order, with `> ` before every line and a line of ours behind the last one: an issue or a review is written by strangers, and this message is typed to the
ferret where the owner speaks. A letter with such lines goes by file, and the line that points at the file calls it an answer, not a task; one that is joined with
other messages keeps the ordinary pointer. The answer stands after a blank line: the chat shows the person the first paragraph and keeps the rest behind "Show", while the
ferret is typed all of it. When the door still says no (a project is gone, a disk is full), both are told its words, and it does not count as done. A press by somebody who may not do it (a device without the right) is no answer: they read why, the ferret is told nothing, and the question stands. A ferret that
ended meanwhile is not started again by it.

## Doors that are open

Many of the doors that are part of the work ask nothing at all: a ferret goes through them as itself, and the security log names the ferret, never
the person. The same table says which (`open`), and the dispatcher tells Gate (`AdmissionInput.open`); only a ferret's own credential goes through,
never the Warden's or the machine's token.

- `ferret`: every ferret goes through.
- `lead`: the door acts on other ferrets or on a whole project (which repositories its ferrets may push to is one). A ferret nobody started goes
  through; a helper hears `fy send <its lead>`, and asks the owner when its lead has ended.

A door that names a ferret is for that ferret, its lead and the leads above it, from Ferrets' own lineage; for any other ferret it asks. Nobody
answers its own question, and whether a helper may start helpers of its own is its lead's to say.

A door is opened only after its handler was read for who it thinks is asking: it must not take the ferret for the owner, hand out a value or give
the ferret a right. A door of the work that is not open yet asks the owner, as above.

## The doors that can not be asked for

`packages/core/kernel/host/bypass/doors.ts` names every person-only door of the program in one list; a test over all manifests fails when one is
missing. A yes would give nothing at these, so the refusal says what to do instead:

| What it is                                                            | What the refusal says                    |
| --------------------------------------------------------------------- | ---------------------------------------- |
| the owner's answer to something that already stands in their Requests | it waits there already; go on            |
| the value of a secret                                                 | use it by its name (`fy secret use`)     |
| a step of a form or a sign-in the owner has open                      | ask them in the chat to do it in the app |
| something that is drawn on their own screen (a code, a link, a file)  | ask them in the chat to do it in the app |
| their own message box, screen, call or device                         | `fy send`, and the ferret's own tools    |

A file that Ferretry does not show because it holds a value stays closed, with its own words.

## Not built yet

- A no that never reaches the daemon carries no line: a command the harness stopped, the answer of an agent tool, a stream that is refused.
- A no with another status than `403` (a limit, a conflict, a busy file) holds for a person too, so a yes would not change it.
- "Allow for this ferret always".
- A request the owner's own message asked for a moment ago still raises a Request.
