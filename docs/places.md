# Places: what a plugin adds to a task, a topic, an agenda item and a plan

A plugin can add to the things other plugins own, and those plugins do not learn what it is. Four places, one hook:

| Place     | What it is                                                                    | Who shows it                      |
| --------- | ----------------------------------------------------------------------------- | --------------------------------- |
| `tags`    | a short word on the row and the page of a thing, with a tap target            | the pages, through `/v1/places/…` |
| `segment` | a part of its own on the thing's page; `planLines`: lines in a task's plan    | the pages; Board, in the plan     |
| `border`  | text for the ferret that starts on the thing, or for the one that reviews it  | Board at a start; the reviewer    |
| `says`    | a sentence after the answer of a verb, and after the owner's yes (`approved`) | Board                             |

The contract, with every limit, is `packages/core/asks/contract/places.ts`. Asks declares the hook because it is always there.

## Add something from your plugin

1. Take the hook `Places` in your manifest and contribute one `PlaceSource` under your plugin's id.
2. Answer only the methods you have something for. Nothing to say is `undefined`.
3. Keep your own facts in your own file, by the id of the thing (`F12`, `A3`). A task, a topic and an item get no field of yours.

Only the owner's own pages read a tag and a segment (`caller: 'person'`): a ferret is refused, and a guest, a member and a shared page have no such
route. Nobody checks the thing they stand on, so a tag still never says more than the page of its thing does.

Hold your answer ready: a source is asked at each read and must not read the network for it. `planLines` is asked while the task itself is being
written, so never write to the Board from there.

## Read what others add

Use the port `PlacesPort` (`asks.places`). No call throws, and none waits longer than 200 ms. A source that fails, is late or answers a wrong
shape has nothing to say, and the log names it. So a place is **no lock**: a rule that must hold is not built on it.

## What Board does with it

- **A plan.** While a version is written, Board asks for `planLines` and stores them at the end of the plan's own text, under
  `## Also in this plan`. The owner reads them there, the yes covers them, and a reviewer reads them. A line with `decision: true` ends in
  `(new)`: it counts as a new decision, so the plan goes to the owner (after the owner's "Build it" it is noted as decided on the way, like a decision the
  plan makes itself). The lines are fixed from then on. For the next version the section is written anew: a plugin with nothing to say takes its
  old lines back. A plan with no room for them is stored without them. A ferret's own rows under that
  heading are refused with a sentence, never dropped.
- **A start.** A ferret that works on a task gets `border(task, 'work')` as an instruction of its own beside its start text, at each launch and
  from the first one on: a start names its task to Ferrets, so the launch knows it before the task is the ferret's own.
- **A verb.** `fy task triage`, `spec`, `stage … built` and `… done` print the sentences after their own answer; they are never stored. After
  the owner's yes they end the one line the task's ferret is sent.

With no such plugin on, the plan, the start and every answer are the same, word for word, as without this.

## Not there yet

The pages do not draw `tags` and `segment` yet; the two routes answer them. The text for a reviewer is asked for by the plugin that starts the
reviewer.
