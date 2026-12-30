# Places: what a plugin adds to a task's plan, its ferret's start and its verbs

A plugin can add to a task, and the Board does not learn what it is. Three places, one hook:

| Place       | What it is                                                                    | Who shows it       |
| ----------- | ----------------------------------------------------------------------------- | ------------------ |
| `planLines` | lines in a task's plan; a line may be a new decision                          | Board, in the plan |
| `border`    | text for the ferret that starts on the thing, or for the one that reviews it  | Board, Loops       |
| `says`      | a sentence after the answer of a verb, and after the owner's yes (`approved`) | Board              |

What a plugin draws on a page is not here: it is a panel of its own in a slot the page offers (docs/design/plugin-system.md), so with the plugin off
there is nothing to ask for.

The contract, with every limit, is `packages/core/asks/contract/places.ts`. Asks declares the hook because it is always there.

## Add something from your plugin

1. Take the hook `Places` in your manifest and contribute one `PlaceSource` under your plugin's id.
2. Answer only the methods you have something for. Nothing to say is `undefined`.
3. Keep your own facts in your own file, by the id of the thing (`F12`, `A3`). A task, a topic and an item get no field of yours.

Hold your answer ready: a source is asked at each read and must not read the network for it. `planLines` is asked while the task itself is being
written, so never write to the Board from there.

## Read what others add

Use the port `PlacesPort` (`asks.places`). No call throws, and none waits longer than 200 ms. A source that fails, is late or answers a wrong
shape has nothing to say, and the log names it. So a place is **no lock**: a rule that must hold is not built on it.

## What Board does with it

- **A plan.** While a version is written, Board asks for `planLines` and stores them in the plan's own text, under
  `## Where it stands`, right behind `## Goal` (at the end when the plan has no goal). A stored plan keeps the old heading `## Also in this plan`: a
  new version takes it out and writes the new one, never both. The owner reads them there, the yes covers them, and a reviewer reads them. A line with `decision: true` ends in
  `(new)`: it counts as a new decision, so the plan goes to the owner (after the owner's "Build it" it is noted as decided on the way, like a decision the
  plan makes itself). The lines are fixed from then on. For the next version the section is written anew: a plugin with nothing to say takes its
  old lines back. A plan with no room for them is stored without them. A ferret's own rows under that
  heading are refused with a sentence, never dropped.
- **A start.** A ferret that works on a task gets `border(task, 'work')` as an instruction of its own beside its start text, at each launch and
  from the first one on: a start names its task to Ferrets, so the launch knows it before the task is the ferret's own.
- **A verb.** `fy task triage`, `spec`, `stage … built` and `… done` print the sentences after their own answer; they are never stored. After
  the owner's yes they end the one line the task's ferret is sent.

## What Loops does with it

A loop asks `border(task, 'review')` when it starts a reviewer and puts the text into its prompt, with how to send what breaks it as a finding. A
reviewer that runs already keeps the text it started with.

With no such plugin on, the plan, the start and every answer are the same, word for word, as without this.
