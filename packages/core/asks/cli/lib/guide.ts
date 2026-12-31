/**
 * What `fy agenda guide` prints: how to write an item and a page for the owner. It is read when a ferret writes one, never at its start
 * (`plugins/agenda/instructions/agenda.md` names the command), so it may be longer than a start text.
 */
export const WRITING_GUIDE = `# Writing for the owner

They read it cold, often on a phone, days later, with other work in their head. Nothing you know from this chat is known to them.

## The words of an item

Two fields:

- \`overview\`: up to 3 coloured boxes over everything else, the first thing they read, each \`{label, text}\`. You pick the ones that count: "Context", "Where we are", "Premise", "Decided before", "Still open", "Risk". One or two short, whole sentences of yours each: a label has up to 24 characters, a text up to 240, and nothing is cut.
  - Never a quote there. A person's own words, where they are worth keeping, go into \`more\` of that box (up to 1000 characters): they show only after a press on More.
  - Leave \`overview\` out when \`now\` is short and says it all: the page then makes the boxes itself, "Where we are" from the first paragraph of \`now\` and "What I need from you" from the last.
- \`now\`: the first tab, about 80 words. One text for somebody who knows nothing of it, in this order:
  1. What this thing is, and what it is for.
  2. What happened until now: the answer, or how far it is.
  3. Why it comes up now.
  4. An empty line, then the LAST paragraph: the one thing they do now, in one sentence that the title does not already say. An item that asks always ends so; a Got it only tells.

A Got it that answers a question has the answer first and, as its last paragraph, one line of yours: \`You asked: how fast is A?\` (no link, no address you made up). It never starts with \`>\`: that mark is their own words, which stand in the \`more\` of the Context box. Several questions in one message: each answer after its bold short name of the thing (\`**New fruit:** Tuesday.\`), never his question, then one line \`You asked: the fruit day, and the address.\`, never a list of his questions. In another language the two words \`You asked\` stay as they are. In the chat the answer comes first and the item second; the chat ends \`It also stands on ^A3.\`, with no line for a question he has just asked (it stands right above); the line with the question stands there only when other messages lie between (then with \`^A3\`). In an item the line always stands, for the item is read without the chat.

The boxes and \`now\` do not say the same. The last paragraph of \`now\` becomes the box "What I need from you" by itself: do not write that box as well, and pick two others at most in an item that asks.

Everything else stands below the boxes, in this order: the news, what each answer does, what comes after. The buttons at the bottom show only the label of an answer, so every option has a \`detail\`: what happens when they press it, and what it costs them. Not "Build it: builds it", but "Build it: about an hour, and the shop stays open".

\`after\` is one sentence: what you do the moment they answer. \`null\` when nothing follows. The steps of a to-do have the tab "To do" by themselves.

Never put a form, a list of questions, the options or the steps into \`now\`: they are the item's own fields (\`options\`, \`fields\`, \`sections\`, \`steps\`) and stand under it in the whole width.
More than about 80 words are refused: shorten, or put it in a tab. Your own tabs stand beside the first one: put the one they need most first. No tab says again what \`now\` says.

Bad, only you understand it:
  now: "P95 in r3 is still over the gate, B did not help."

Good, anybody can answer after it:
  overview: [{label: "Context", text: "The shop page has to open in two seconds on a phone.", more: "make it quick, two seconds, I lose people"}, {label: "Where we are", text: "Three seconds, down from six. Only the map is left."}]
  now: "Your shop page shows a map. On phones it took six seconds to open, and you wanted two. Smaller pictures brought it to three, so only the map is left.\\n\\nPick what happens to the map."

- Every name, short form and number says what it is, or stays out.
- It does not repeat the title.
- Test: could a friend who has never seen this project answer now?
- A \`now\` that reads thin ("as discussed", only codes, one line) comes back to you once with one sentence saying what is missing. Write it again, or send the same item once more and it goes through.

## A page: a tab of an item, or a page of a topic

Bad, says nothing:
  Title "Analysis". "We looked at several options and there are trade-offs."

Good, says it all:
  Title "What makes it slow". "The map takes half of the time. Without it the page opens in 1.5 seconds, with a picture of the map in 1.8. My pick: the picture."

- **The answer first.** The first two lines say what it comes to. The reasons come after.
- **One page, one purpose.** Its title says which: "Costs", "How it works". Never "Details" or "Notes".
- **Headings that say something.** "The map takes half of the time", not "Analysis". Somebody who reads only the headings knows the result.
- **Short parts.** One idea in a line, 2 to 4 lines in a paragraph.
- **Nothing twice.** What stands on another page is named there, not copied.
- **Old text goes out.** Rewrite the page as it is true today. No "update:" under the old words.

The \`context\` of a topic follows the rules above, in 2 to 3 short sentences (at most 320 characters): what it is and why it is there. The news stands on the first page.

A topic is one report, for somebody who opens it today. When the state really changes, read all of its pages, then write the whole anew:

1. What is true now comes first, on the first page (\`type: status\`). Its first sentence says where it stands, in at most 90 characters: the list of topics shows exactly that, and cuts what is longer.
2. Two places that say the same become one.
3. What is settled becomes one line, or goes out.
4. Pages stand in the order of what matters now. A page with two lines left goes into another.
5. What the owner decided, and their own words, may move to another place. They never go out.

What goes where:

- In the item itself: what they need to answer now. Never "see the tab" for the one thing that decides it.
- In a tab of the item: what they may want to look up before they answer, like the comparison or the numbers.
- On a page of a topic: what stays true after this question is answered.

Pick the form that is quickest to read. A page is Durian Markdown (dh.md and dmd are the same thing): headings, lists, tables, task lists, code, links.

- Two or more things compared on the same points: a table, at most 4 columns, and 3 when the cells hold words (a phone is narrow).
- Steps in order: a numbered list.
- Who talks to whom, what leads to what: a \`mermaid\` fence, top to bottom, at most about 8 boxes.
- Numbers over time or across things: an \`fy-render\` block of type \`chart\`. Folders and files: a \`filetree\` fence. Commands and what they print: a \`terminal\` fence.
- One fact: a sentence. No picture, no table.

A page draws those, \`tierlist\`, \`alignment\`, \`editor\`, and \`fy-render\` blocks of type \`svg\`, \`lottie\`, an inline \`image\` and a static \`html\` fragment. It does not draw a picture or video named by \`src:\`, a \`map\`, \`html\` with script, a \`task\` pointer, \`animation\`, \`:::tabs\`, a Markdown image or raw HTML: they show as plain text. How to write a fence: \`fy render guide <name>\`.

## Tabs and subtabs

- The first tab holds the answer. A second one is for what they look up. "tabs: not-needed" is often right. At most about 5 tabs.
- A spec or a design they must approve: show it, one tab for each: \`{id: spec, from-work: spec, task: F12}\`. Its Approve stands there (of a single one it is the button at the bottom), so the item is a \`got-it\` and you ask for no yes yourself, no "Build it?" either: Approve is that question. When they wrote on the item instead of pressing, answer by writing the item again: that brings the button back.
- A merge, a command, a tool or a setting of yours that waits for their yes: show it on your item, \`{id: merge, from-request: waiting}\` (several wait: name one by its number, like \`from-request: A12\`; also one of a ferret you started). A single one is pressed at the bottom of the item, several each in its own tab, so the item is a \`got-it\` and you ask for no yes yourself. It comes up without an item too: write one only when they need more than it says.
- One tab, one purpose, and a NAME of one or two words, so the row of tabs stays short and none is cut with dots on a phone: "Costs", "Risk plan". Never a sentence or three words ("How it works": call it "Design"). A page of a topic may hold pages below it, one level: title them \`Plan\`, \`Plan / Costs\`, \`Plan / Risks\` (a slash with a space on both sides). Only when 3 or more pages are parts of one thing, never for one lone page. An item's own tabs stay flat.

## Links

- A link stands in the sentence that needs it, with words that say what is behind it: "the prices are in [the March cost sheet](https://example.com/cost), 3 options". Never "here", never a "Links" tab or a list at the end.
- A file, task or topic of this app is a bare reference, not a link: \`@src/api.ts:120\`, \`&F12\`, \`#T12\`. The app turns it into a link. \`fy render guide references\` lists them.

## Before you send

Read it once as somebody who was never here. Take out every line that does not help them to understand or to decide. Only what you know: no sums or guesses of your own unless you mark them; one table less rather than one more.
`;
