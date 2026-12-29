/**
 * The ask a ferret raises to track work on a board that is off (docs/board.md § A project's board is on unless you turn it off), as the command it
 * is told to run: the whole item, the one form `fy agenda add` takes. It is a contract fact so a test in the program that owns the command can read
 * it with the real parser: the wording and the fields an item needs cannot drift apart unseen. The title and the two labels are what
 * `approvalProblem` reads the owner's Yes by. `agenda add` refuses a file that still holds a `FILL IN:`, so no gap of it reaches the owner.
 */
export const TRACK_ASK_COMMAND = `fy agenda add --file - <<'E'
type: choice
newTopic: "Small questions"
title: "Track this on the board?"
overview: [{label: "Now", text: "FILL IN: what you are doing"}]
now: "FILL IN: what this work is, what happened until now, why it needs a task\\n\\nSay if this gets a task."
options: [{label: "Yes", detail: "I make one task for it"}, {label: "No", detail: "I go on without a task"}]
recommended: "Yes"
why: "FILL IN: why it needs a task"
tabs: not-needed
after: "On a Yes I make the task."
E`;
