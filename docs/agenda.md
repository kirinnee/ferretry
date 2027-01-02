# Agenda

The agenda is what the owner has to decide or do, and what each item blocks. It replaces "Attention"
as the name of the feature. A plain notification with
nothing to decide is a **notice**, not an agenda item (see [Notices](#notices)).

**An agenda is one channel of the owner's attention** ([One channel per topic](#one-channel-per-topic)): a ferret
opens one only for what the owner alone can give — information, a decision or an action — and only when no open
agenda passes the three-part test; otherwise it adds to the closest. It never opens one just to track or check its
own work: no "please test X", "please verify Y" or "try it after the release". Testing a task goes through the task's own agenda — the board
runs itself and a task never asks (the owner, 2026-11-04: _"TASK no longer have user interactivity anymore! agenda
tracks all those and are the one request user to test so it can move it"_): a spec waiting for the owner's yes is a task ask on the
task's agenda, and the owner's answer there moves the task ([board.md](board.md#tasks-show-progress-their-asks-ride-the-agenda)). The ferret's instruction says all of this (`AGENDA_INSTRUCTION`,
[notifications.md](notifications.md#agenda-mode)).

**A question the owner asks is answered on the agenda too.** The owner reads the agenda, not every reply, so an answer
given only in chat can be missed. When the owner asks a question ABOUT an open item ("[re ^A163 …] what is X?"), the
ferret answers ON that item, in the same `put` that rewrites it (the answer in `now`, or, for an older item without `type:`, in `context`, plus an `answer:` line; `fy agenda put A163 --file f`), which brings it back to the owner's list, in its old place, with an "Answer to your
question" block above its own options, which stay visible and answerable. **A question item keeps its own answer shape
until the ferret closes it with `done`**: the owner's answer rests it, waiting on the ferret ([States](#states)), and
never closes it. The owner's reply never turns
it into a Got it; only the ferret finishing it does (`fy agenda done <id> --result "<what came out>"`: [Finished](#finished-is-a-got-it)). An answer is never a separate Got it standing in for it: tapping Got it on an item that only tells
resolves only that item, never the question it was about. A question the owner asks about nothing in particular
gets one `type: got-it` item holding the answer (`now` = the answer, then one line "You asked: …" that names the question, readable with no chat
open; their exact words in the `more` of its Context box; asked in the chat, the answer is written there first, then the item, and the chat ends "It also stands on ^A3.", the line with the question only when other messages lie between); a follow-up edits that item rather than adding another. `fy agenda done` on a question the owner has not
answered asks for `--result` (what came out) or `--reason`: with `--reason` the item reads as **withdrawn**, never as answered; with
`--result` it becomes a Got it whose first line says `You did not answer this: <question>`.
The Board alone may put one fact on an item a ferret raised (`AsksApiV2.addFact`): that the change it reports is not committed ([Board](board.md)). What the ferret told stays whole; only its Got it sentence and its `after` give way to the question.

## The one Inbox

**The Agenda page IS the Inbox, one list with one line of options over it.** The two words never mix: **Inbox** is the PAGE, with requests and agenda items on it; an **agenda item** is what a ferret raises, and no ferret text calls an item an Inbox. One page, no places and no tab strip: the **Requests** group on top
(open agendas that stop work, on a tinted ground with a sign on each row), under the heading **Agenda** the agenda items, and over them one line:
the filters (Needs you, Updates, Later, Done), the search icon and the "Answer quickly" button (v4's name; no "…" menu in the head). The Requests group stands only while a Request is open. With the
Agenda switched off the Inbox is the core's own page (`inbox`, in the same place of the menu) and shows the SAME tinted Requests group with the same rows: a password, a permission
and a question a ferret asks through its own tool; it has no agenda item and says nothing of agendas. Nothing is stored twice: the page reads what the daemon already holds. A list is read in pages of 25 and **never ends in silence**: while more
wait behind what was read its numbers say `n+` and it ends in Show more.

**Where the old places went.** _Requests_ and _Inbox_ are the two groups above. _Topics_ is no place of this page: a topic is reached from a row's topic word (a mouse or the
keyboard; with a finger it is plain words and the row takes the press), "Open topic" in a row's menu, the search (it filters by topic), an item's own page and the Topics tab
beside a ferret's chat; the list of followed topics with its per-device "changed" dot is gone from this page. _Log_: closed items are the **Done** filter (a row names who answered when it was not the owner: "answered by Mira", "answered for you" while no name is known);
the security log is Settings › machine › Security log, task history is the Board's, archived topics are read through the search (closed) and the Topics plugin; the Warden and rule-answer records of the old Log are not shown here.

- **Requests.** A row is a sign, the title (two lines at most), one quiet line (the ferret's NAME and how long ago) and ONE button at its right. **A press on the row unfolds the request right under it** (`RequestHere`, surface `list`), with its own buttons and guards; a second press folds it, one stands unfolded at a time, and the row under the finger stays where it is as far as the page can scroll. A kind with a field, or a request no kind draws, stands there as **Open the request**: a list never draws a field, a code or a value. When it is over, wherever it was answered, one line in its place says how, who and when, from the machine’s record, until it is folded. The button unfolds it too (**Open**, then **Close**), or goes straight to the ONE Requests modal the shell owns (`openRequest`; **Enter** for a password) or to the request’s own page where the list cannot draw it. The row itself never answers. A row is a Request
  when it is open, on your turn, and carries `request`: the machine marks a row it raised itself as an approval, a code or password, a
  sign-in (a login that ended is always one), a command to allow or a held setting. The one table is
  `packages/core/asks/contract/v2/request-rows.ts` (kind, or raiser and raise key); a ferret's words, a `request` block it wrote or its
  urgency never make one. `own` is the Request, `twin` the small agenda or topic an older build made beside it, shown only when the Request itself is
  gone. A list asks for `requests=only` or `requests=none`. Nothing is stored for it.
  **Declared gap:** the modal draws only the kinds registered with it (a password or code, an approval on the phone, held settings). Any other Request,
  such as a command to allow, is answered on its own page, not in the modal.
  Its "…" menu holds Later, and Put away where the machine lets the owner end it himself; the ones he put off stand in a closed fold under the group,
  **Requests for later (n)**, with Bring back. When the list could not be read the page says so and never "All done". With the Agenda off the same acts stand under the opened row.
- **Inbox.** A row is ONE line of the grid: the title (two lines at most), under it one quiet line ("Nova · 7m · Phone file speed": who, how long ago, the
  topic as plain words, left out when it is the item's own title), and at its right the answer button and the "…" menu. **Only a plain "Got it" is a button.** An item with more than one
  answer (a choice, an approval, a plan, a to-do, a form) has no button and a press anywhere on the row opens it (the topic word is only words under a finger, and a mouse or the keyboard
  still opens the topic from it). **One rule decides** the Got it (`app/lib/answer-acts.ts`): a row gives it only when its raiser acts on it, an ALLOW list (a ferret's own asks, and tools, warden, board,
  conversation's questions, git-accounts, create, each with the code that reads the answer); a notice keeps Got it from anybody. Accounts' link-again ask keeps the ordinary Approve and Reject on its page beside its panel.
  **Later fits every open round** (the owner, 2026-12-23: Later works on everything; it replaces "this round asks for choice; the reply is later"):
  the owner's `later` parks a choice, a got-it and a form like any other, the round is not used up (it is the same question when it
  comes back), and the open, etag and Request-authority checks around it stay.
  **A tap answers the round the button showed.** The row is drawn from one read of the agenda (its etag and its action type: only a got-it round gives a button). The tap reads the agenda again and, when it no longer says what was shown (the
  writer rewrote the round or moved the etag), sends nothing and says "This changed. Open it to answer."
  The etag sent is the one of the draw, never one read in the tap, so the daemon also refuses a round rewritten in between.
  A row with no button draws no slot, so its words have the whole width.
  **Every row says where it stands, in words** (Needs you, New answer, With the ferret, Later until a time, To read, Answered, Not needed;
  `lib/row-state.ts`), **and has a menu**: "…" at its end, a right-click or a held finger, the same in the Inbox, in a ferret's list and in the
  list above the message box (`features/agenda/row-menu.tsx`). It offers Open, **Open topic** (without the name) where the row has a topic (the way to a topic from a phone), the one-press answer where the row does not show it already,
  Later or Bring back now, Copy reference, Copy link and Not needed, and only what works for that row (`lib/row-acts.ts`). Nothing is read until
  something is chosen. A list the device only holds (a locked machine) is read-only and its rows have no menu. Not needed closes at the press, with the Undo described under "An open ask"; an item that was rewritten since its row was drawn comes back and says so.
  A row shows its topic as a chip that opens the topic. Rows that need your words open their own page. An empty list says
  "All done". While a ferret's own question is in its first minute (it becomes an item only after it) an empty **Needs you** says
  "A ferret just asked something. If it still needs you in a minute, it shows here." instead, and "Checking what needs you…" while that
  is not known; the first page uses the same reading (`useFerretJustAsked`). The counts on the tabs and filters come from the page's one open read; while more of it waits behind a cut they
  say `n+` (and `99+` past 99), never an exact-looking number.
- **Topics.** Not a place of this page (see above). The "changed since you looked" dot was per device (its own browser storage, sent nowhere) and is not drawn on this page.
  With the Topics plugin switched off there is no such place: no tab, no chip on a row, no topic filter and no archived topics in the Log; an
  old link to a topic says that topics are switched off, and an item with a page of a topic says so once above its answer, whichever tab is
  open, in Answer quickly too; the Inbox row of such an item says Open, never a one-tap answer. Nothing is deleted.
  With the Board switched off the search box names no task, has no kind filter and asks for none. Only a
  machine that SAYS the plugin is off counts: an older machine that does not know it keeps its topics (`usePluginOff`).
- **Log.** Gone from this page. The Done filter lists the closed items; the security log and the task history stay where they were read (Settings › machine and the Board).
- **What changed.** A topic's page has a "What changed" control, and an agenda item's page has it in **"…"** on top (the owner, 2026-12-25: never under the
  answer), ONLY when the daemon has a previous stored version of it. On an item it opens right under the title and closes by its own button. It opens the current words against that version, block by block, through the app's one Work prose renderer ([topics.md](topics.md#what-changed)).
- **Search.** One box behind the search icon at the head of the Inbox, calling `GET /v1/search` ([work-search.md](work-search.md)) with kind,
  open or closed, and a topic. One request per 200 ms pause in typing; a new keystroke abandons the one in flight; the daemon's
  `more` is a "Show more" you press. The box holds at most 200 characters (the daemon's bound). Nothing is searched on the device.
  A machine without the search (a 404, or an older search refusing `v`) says "Update its daemon"; any other refusal shows the
  daemon's own sentence.

## An open ask

An agenda is a smaller view of a conversation (the owner, 2026-12-23), so an open ask (`agenda/:ferret/:ask`) is its words over **that
ferret's real message box**, never over a text box of its own. **It is as wide as the owner chose the conversation** (Settings › Appearance › Conversation width: Compact, 1200px or
Full, which is the standard), as a page and over a page, and so are Answer quickly and the Inbox: words, answers and tables end at one right edge, the page's own, at most 1200 px.
**One column at every width, never two** (the owner, 2026-12-26), always in this order:

1. **Its short topic, a clock, "…" and an X.** Two lines at most, three on a phone; a tap on a longer title shows the whole of it. The X goes back to where the ask was opened: the
   ferret's chat, else the Agenda. The **clock** (44 px) is **Later** at the default time (tomorrow 9 AM), an answer like any other: the page goes on to the next item, under the line "Later: <title>. Back at 9:00 AM tomorrow. Undo" (with this browser keeping nothing the page stays and says "Back at 9:00 AM tomorrow · Change · Undo"). **"…"** (44 px) holds Skip, Later at… (1 hour, 4 hours, tomorrow 9 AM, my own time), Ask about this, What changed (below), Copy link and Not needed (the owner, 2026-12-23, replacing the row of Skip, Later and Not needed under the options). Only a notice has no clock. An agenda round is put off by its own `later` reply, under the etag on screen, so a round rewritten since is refused and never parked unseen. **One answer per item at a time**: an item opened again while its answer is on its way says so and takes no second one. Under the title only a state that matters (snoozed until, answered): never who asks, since when or its number (the owner, 2026-12-23).
2. **Up to three coloured boxes over the tabs** (the owner, 2026-12-28: "everything else needs to go to content tabs"): each has a name of up to 24
   characters and one plain paragraph of up to 240, and is **never cut**, never stands in another and has nothing to answer in it. **The ferret picks them** (context, where we are, what I need from you, premise, risk,
   decided before, still open …); the colour goes by the name. One that picks none gets the good ones that are filled: Context, Where we are, What I need from you. **A person's own words never stand
   on a box**: they are its `more`, which a press on **More** shows. A box that only says the title or another box again is left out. Then **a row of tabs**: **Now**, always first and always open first, **To do** (the
   steps of a to-do), the document a yes is for, the ferret's own tabs, the topic's pages, the other documents of the task: what is heard of late stands behind what stands already, so no tab moves under a finger. **Now** (`item/now-part.tsx`) says, each under its bold name: **Latest update** (`now` without what a box says already), what is
   needed when no box holds it, **What each answer does** (its detail, my pick and why), and **After your answer**, left out when nothing follows. Over the message box stand the answers alone, on
   every tab: what is asked is read in "What I need from you" and in Now. **Nothing stands over a document but its own bar**: no note, no summary. Of what Board says to look at before a yes, what matters most
   (it changes stored data, can spend money, touches sign-in or security, goes past an agreed limit, is hard to undo) is one line under that document's name in To do, or first in Now where the item has one
   such document (`lib/yes-warnings.ts`). **A tab whose thing has buttons of its own shows those alone while it waits**; once it is over, what the item still waits for stands at the foot again and takes no press for half a second (`footOfTab`). **What is shown from elsewhere says so**: the tab
   of a topic's page or of a task's document has that thing's mark, and "Open topic", or the icon "Open task", on its first line opens the original beside the chat (a page of its own on a phone), and
   Back brings the item again.
   **An item stored before** opens the same way, and none of its words is lost (`itemWords` in `contract/v2/item-words.ts`, the one function every reader asks): what it is about is the box Context ("My idea" where nobody asked
   for it) and the first paragraph of where it stood the box Where we are; a part that is too long for a box, or no plain paragraph, stands whole in Now, with the context, what it was based on and what was needed, in that
   order, under **Background**. A Now of more than 14 lines shows ten and **Show all** (`item/now-text.tsx`); never where a press rests on it. Nothing stored changes until its ferret writes it again. An item a part of the
   program raised has the same boxes, made of its own words; what a yes rests on stays whole in the box of what is asked.
3. **What I need from you**: the ask, a step larger and stronger than the rest and always whole, directly on the page with no ground or box behind it, then **its options below it**, each with what it means, **all the same size, in the order of the text**; two or three short ones stand in one row, the rest
   one under the other. An answer is as tall as every other button (44 px under a finger) with its words in the middle. **One to three plain answers stand at the very bottom, right on the message box** (`dock-answers.tsx`; an agenda item's at the foot of the page where there is no message box), with their names alone, whatever tab is open; Now says what each one does. **What allows something stands there too, on this page and never in the chat** (a permission, a command, a push, a tool; up to four, two and two, for a yes that can last): its yes can be pressed from the start, for nobody has to read to the end of anything or type a word first (the owner, 2026-12-30: "Remove the three"); only while the text it is about could not be loaded whole it waits, and a line beside it says so and reads it again. Its button says what the program itself proved that it allows (`yes-says.ts`: Install this tool, Spend $0.40; never read from a ferret's words), and a press counts only when the button has stood still for half a second (`useStoodStill`), so words that change or a box that grows put no yes under a finger. **More than three plain answers of a ferret are a form**: one question to pick from, sent by the arrow of the message box (`lib/pick-form.ts`); what goes out is the picked answer. Never at the bottom: an answer that needs words (but Change it, whose field opens right over the buttons; one begun on an earlier visit is one line there, that opens it) or a form; those are answered in the item. While one or more of several answers there end below the edge of the page, a row over the message box counts them ("3 answers below"): words, never a press, so nobody jumps over what stands before the answers (`answers-below.tsx`).
   **In the ferret's chat they stand on the message box too, without opening the item** (`chat-answers.tsx`): while EXACTLY ONE item of that ferret needs the owner, under its question in one line, which opens it.
   Only what the ferret asks for itself; never what gives a right (Asks' own list, `isRightQuestion`), and not when what is written about an answer (its detail, the question, what happens after it) says that it costs money, deletes or goes public. "Details" at the end of the question's line says that the item explains an answer. Where the box and the answers do not both fit (keyboard up, a file in the box), the answers fold away until they do and the line ends in "Answer": Send is never pushed off the screen (`hooks/use-foot-room.ts`). A press goes the page's own way (`hooks/use-give-answer.ts`), under the version it was drawn from; the words and files in
   the chat's box **go along** (the owner, 2026-12-29), and the box is empty afterwards; a file that is still uploading holds the press and says so. A refusal puts the words and the buttons back and says why. **Below the answers stands only what is looked up.** That words are an answer too is said by the message box
   itself ("Answer this item", behind a small tray; with words in it the tray and "Item"), by no line of the page (the owner, 2026-12-25). **Over its own ferret's chat the chat and its item share ONE message box** (the owner, 2026-12-28; `chat/item-box.ts` of Conversation): the item ends above the box at the foot of the chat, and
   **there is one arrow and no switch**. Every message stands in the chat, and **what stands on the screen now decides what a message is, never what waits**:
   - **An item is open over the chat, or its question stands over the box:** what is typed is the reply to it, and carries that one item with its title, what it asked and every choice.
   - **It is closed** (the ✕, Escape, Back, a swipe, the **✕** beside its question): the box is a plain message box. It wears no sign, a message carries no item and answers none, however many wait. The number at the box
     stays, and a press on it opens the item again. **It stays closed on that device** (`lib/closed-items.ts`: noted as it opens, over a reload and a change of ferret): it does not open by itself and its question does not stand over the box
     until it is opened again or asks something new (another question, other answers, another round; news in its text is none). **Skip** is no closing: what was skipped comes again when the ferret is opened anew. Another device keeps its own.
   - **Words begun under it go on in the chat's box** when it closes onto its chat, behind what waits there, and go as a plain message; what is still being dictated follows them. A box with a file or a place in it
     keeps everything with its item, and so do words that go with an answer on its way.

   **An item is answered by typed words, and sleeps, only when it is surely the one that was meant**: it is known to be the only one that waits (one whose own box stands in the chat
   counts too), it stood there unchanged when the words were begun in this very box, typed or spoken (words from another device or from before the page was opened are never sure), and nothing it asks speaks of money, deleting or going public. **Words that are known to be older than the question over the box are no reply to it**: they go as a plain message that names nothing, and the question stays. In every other case nothing is pressed: the item goes with the words, [is with the ferret](#with-the-ferret) then, and the ferret reads that nothing was answered by itself: it acts on words that clearly
   answer it and settles it, else it asks ([reference-standard.md](reference-standard.md#what-a-reply-from-an-item-holds)). The box says no more about it than its
   sign and its grey line ("Answer this item"). **What waits in the chat's box when an item opens is never taken along**: an open item has its own words, files and dictation, and a pencil on its box says that
   unsent words wait in the chat. **Typed words never allow anything**: about a permission, a plan, a
   spec, a design or a Request they reach the ferret as words about that item, with the sentence that nothing was answered. An item with buttons says "Or say what you want instead". A link opened cold, or a reload, stands over that ferret's chat; over the home page where the machine has no such ferret (its own items). From the Inbox
   or over another ferret's chat the item keeps a box under itself. **Talk** can be started there too: the call is the chat's, its keys are in the call
   bar and never in this box, so nothing added to the answer is sent by the call. Not in Answer quickly and not on an item's page alone, where no chat lies under it. The recommended one only wears a small **My pick** badge with its reason, never a fill (the owner, 2026-12-23).
   **A press goes on at once** (the owner, 2026-12-25: "it should be instant ... close or move on to the next agenda immediately"): the answer goes into this device's outbox (`features/outbox/`), and in the
   same frame, before it is stored and with no "Sending…" on the page that is left, **the next item that needs the owner** stands there, read ahead (the order of the list it stands in, then from the top; Requests first in Requests; never news or a secure entry; opened from a ferret's chat, only THAT ferret's items; opened from the Inbox, the next one there, whoever asks it), or, when there is none,
   the place or the chat it all began in. A line in it says "Answered “<title>”: <answer>", ONE low row in which a long title runs once and the answer stays beside it; for half a second it takes no touch, so a double tap never answers it. The machine hears it behind that, once and only once, also over a reload or a lost line. Every answer goes this way: a choice, words, a
   form, a to-do, Approve, Got it, Not needed, Later, a tap on an Inbox row.
   <a id="with-the-ferret"></a>**An item the owner replied to is with its ferret**, from the press on and before the machine has answered: "Awaiting <ferret>", and "<Ferret> is working on it" once the reply stands in that ferret's transcript (`reply` on a row, `contract/v2/find.ts`; until the machine says it, this device does, from its outbox: `lib/with-ferret.ts`).
   It stands in none of the Inbox's lists and in no number there: not under Needs you, Updates, Later or Done. It is named on its own page, in the list of its ferret (**With the ferret**, which is no number on the chat's agenda button) and by the search. The buttons of a round that is open stay pressable on its page all the while.
   It comes back when the ferret puts something new on it. A send that failed puts the item back where it was, with the words.
   **Open in chat**, beside the ferret's name on the page of an item that was opened from the Inbox, a link or the search (from the ferret's own chat the X leads there), leads to the chat of its ferret with the item as the subject of the message box there: one line over the box with the item's name, which opens it, and an X, which takes it off (`features/agenda/chat-subject.tsx`). What is sent there goes by the item's own door, and the line goes with it. It is kept by this page only, until the owner goes to another chat.
   **Its ferret's chat shows it from the press on** (the owner, 2026-12-29): the message the ferret will get, under the id the machine will send it as, by the machine's own functions (`contract/v2/reply-told.ts`: `toldOfReply`, `toldOfAct`,
   `moreText`). At each step it says what a typed message says there: Sending, Queued on this phone (the machine is away or locked), Sent, Queued (the ferret is at work), or Not sent with the machine's sentence, and it offers only Copy: it is changed on the item. The words are a field (`told`) of the answer's own row in this device's outbox, so a
   reload keeps them; once the machine took it, the message alone is kept there (a row of format 3, which no outbox ever sends) until the chat shows the machine's own row, at most a day. Agenda gives them to Conversation through the hook `conversation.device-replies`, and the machine's own row takes the place of this device's in the same draw. An id says which round was answered, so when another device answered it with other words both rows stand.
   The machine says in its answer to the POST whom the words went to (`told`, a ferret or `null`); a row that is not its chat's goes at once, and one the machine took goes after a minute without a record of it. Nothing is shown early for a Later, a bare Got it on a
   notice, a secret form, a closing that still has its Undo, a yes to a Request whose time is over, or a press in a place that has not read whose item it is (a topic's decisions): there the machine's own row comes, as before.
   **Any reply moves on**, typed words like a pressed option: to the next item, or back to where it was opened (an item opened over a chat closes). So do words that press nothing (a yes waits there, or only a press counts): they go to the ferret with the item, and [the item is with that ferret](#with-the-ferret) then, its buttons still there. The page stays only where the ferret stands still in a dialog (a tool permission, a sign-in) and could not read them, and says so in one line. A line says where the words went ("Sent to <ferret>, about “<title>”.") with
   **Back to it**: over the next item for as long as that page is open, over the list or the ferret's message box for eight seconds (there it takes the place of "Nothing more from ...", or lies on the last line of the talk, so nothing moves). In full screen it is read out and not drawn; what was refused stays in sight. It opens the answered item again; every line sent there goes to the same ferret as a line about this item, on the
   answer's own road (`{more}` at `POST /v1/agendas/:id/answer`), so it arrives after the answer; it answers nothing and moves nothing, and one press leads on ("Next: <title>"). When the ferret asks anew on the item, Send answers that. A typed reply
   does not finish the item: it rests until the ferret has answered. The item a press led to also takes no Send for half a second.
   **In Answer quickly** typed words pass the item like a press, and the deck keeps no page of its own for them: the bar says "Sent to <ferret>." and holds one quiet **Back to it**. It shows that item again before anything else, with the round that was answered, and what is sent there is a further line (`{more}`), never a second answer; a question the ferret asked anew on it is answered instead. It works in a review pass too. The page leaves again with the way on, and the mark ends when that page closes. An item skipped on the way keeps its count for the end of the deck.
   **What the machine refuses comes back**: the item is first in its list again with the reason ("Your answer did not count: this changed in the meantime. Look at it again."), and its page has the owner's words and picks in it. That refusal is kept on
   this device until its page was opened. An item that is in no list any more says so in one line over the list. **Where the machine
   cannot say whether an answer landed** (it went down in the middle of it) the item comes back the same way, with every word and pick, and says "Not sure this arrived"; it is not sent again by itself. An answer that has waited
   for more than a few seconds is said over the list: "1 answer waits to be sent." **A browser that keeps nothing** (no IndexedDB) waits for the machine on the page, as before. A secure entry never goes this way.

4. **Tasks, Links and History**, folded under the content of every tab (the owner, 2026-12-28: "its information ppl wanna know sometimes ONLY but should always be associated"), each with
   its number; one with nothing in it is not drawn (`item/item-below.tsx`). Tasks are the Board's own rows. **History is the whole talk of this item**: what its ferret wrote and what the
   owner replied, in order (`GET /v1/agendas/:id/talk`), read when it is opened. Every write of an item is kept: the newest 20 whole, the last one of every round whole for as long as the item
   is kept (it is what the owner answered; at most about 160 KB each), the others by their words alone, the newest 200 of those. A code, a password or a held value is "You answered", never its
   text; a saved secret a ferret wrote back is masked when it is read.

**Nothing is said twice** (the owner, 2026-12-26: "lots of repeat"). A part whose words are the title's, or those of a part above it, or only a cut beginning of them, is not drawn;
case, spaces and end marks do not count, and words that begin the same and say more are always drawn whole (`repeats` and `saidOnce` in `lib/ask-view.ts`). Where the title alone says it,
the title is shown whole. The same rule leaves out an answer's small print that says its label, a row's second line and a row's topic. Nothing stored changes.

- **How Skip and Later are shown and what they mean is the owner's, per device** (Settings › Agenda › Agenda, `lib/sort-preferences.ts`, kept in this
  browser and sent nowhere): what a swipe left and a swipe right do (Skip, Later or nothing; today Skip and Later), what Later means when no time is picked (1 hour, 4 hours,
  tomorrow 9 AM, or a time of day some days ahead; today tomorrow 9 AM), and whether they are swiped, in a menu or buttons. A broken value falls back to these (the owner, 2026-12-23).

- **No words that say nothing** (the owner, 2026-12-26): "What this is about" and "What I need from you" are headings for a screen reader only, no part has a button beside it, and the ferret
  is named by the message box ("Reply to Nova…"). **"Ask about this"** in "…" puts a one-line quote of the item into the box.
- **A message sent from there is an ordinary message** in the conversation that names the ask (`The owner wrote about ^A3 (title):`); the ask stays open. It carries the whole item: its title, its question
  and every choice. Words
  typed before an option or Not needed is pressed go with that answer. A question is answered by Send itself.
- **An open item is the item and the message box, nothing else, and its head is ONE line.** The sheet starts at the top of the ferret's column
  (its head and tabs are covered, on a phone and in a wide pane; the side list stays), and no "N rules you gave" line stands over the message box.
  The head is the title (one line; one that is too wide slides to its end and back, paused while held, hovered or focused; where motion is
  reduced it is whole and scrolls by hand, never cut with dots; a press shows it whole), the item's number, "…" and the X. On a phone the
  "…" menu holds, in this order, Menu (opens the drawer: the covered title bar's button), "Item 3 of 8", Previous item, Next item, Later,
  then Skip, Ask about this, What changed, Copy link, Not needed; the arrow keys step (the swipe only in Answer quickly). A closed item (Inbox, Done)
  keeps the "…" on a phone too, with Menu, its place, Previous, Next and Copy link. A wide head keeps
  the arrows and the clock beside the title. A page that is no item (the Inbox) keeps a Menu button: in the Inbox it is on the filters' line.
- **Connected until proved otherwise.** The connection lines (the dead-computer bar, the offline line) hang over the top of the page (`.fy-status-float`, z 61: over an open item's sheet,
  under the drawer) and take no height, so one that comes or goes moves nothing; a line that says nothing draws nothing. A computer is said not to answer after **8 s** of silence
  (`quiet.ts`), and "As of 3:42 PM" over a held body waits the same 8 s (`staleMarkGrace`) and no longer says "connecting": a held chat, list or item is drawn as it is.
  The bar has an X that puts it away until the next silence; on a phone it is ONE line of 44 px (the sentence, Try again, "More" for the other ways, the X) and, like
  the "As of" line (which hangs in the same place, so a chat's message box never moves for it), it hangs BELOW the head of what is open (the chat's row, an item's title row),
  never on its Menu, X, dots or tabs. Time a page was away (hidden, frozen, asleep) is no silence: when the page is in sight again both clocks (`quiet.ts` `resume`, the mark's
  grace) begin anew and a connection that is back within the grace is never seen to have gone. **Still open:** the lines of plugins in the status strip (a relay line, parts closed,
  a passkey wanted) still push the page; "is offline" on Settings pages and an empty list still comes after 3 s; the bar for ANOTHER computer inside an open item is still in the flow;
  the bad-network walk (`warm-return.ts`) reads the mark at the first draw and will say "not shown to be held".
- **Tab names** are one or two words ("Costs", "Risk plan"): the guide a ferret reads (`core/asks/cli/lib/guide.ts`) says so with two examples. A row that holds more tabs than room scrolls
  sideways (`PageTabs` with `sideways`): by the wheel (only while the row overflows, so a row that fits never takes the page's scroll), by a drag of the mouse and by an arrow at an end that
  is drawn only while more tabs wait beyond it; the tab on show is always scrolled into sight and no name is cut with dots.
- **Full screen for a document** (a design, a spec, a plan: a tab that is the document itself). Its button is an icon and never has a row of its own: it stands at the end of the row of tabs (they slide beside it), or beside the name of the one page; over a document of a task it stands beside "Open task", both at the end of the row that names the version. In it the item's head, its parts,
  its row of tabs and, wide, the list of ferrets and the ferret's own side panel give way: one slim bar of 44 px (the page's name and "Back", 44 px high), the text (in the middle, no wider than is good to read; a design with several pages keeps its list of pages beside the text and gets the item's whole measure,
  and its own row of pages stays right under the bar), the answers in one row and the message box. Back is the bar's button, Escape and the phone's back. Going in pushes ONE history
  entry that is marked (`full-entry.ts`; the address does not change, the item's own `fyIndex` stays): every way out of the item (an answer, the arrow keys to the next item, the X)
  first takes that entry out, so an answer given in full screen leaves no step behind and one X is one X; a step that another layer adds (a list of pages where the browser has no close
  watcher) is not ours and does not end full screen. Escape ends full screen first; only a menu, window or list that does NOT hold the item takes it before (the sheet of an item over a page
  is a modal window itself). Nothing is unmounted, so what was typed stays, Approve stays pressable where it stood, and the same line of the text stands on top going in and out (the
  distance of the text to the top of the sheet is kept in a layout effect: Safari has no scroll anchoring). A tab that is no document has no button, and full screen ends with its item
  (another item never opens full by itself). The connection lines hang below this bar.
- **`‹ 3 of 8 ›` in the head** goes to the item before and the item after (the owner, 2026-12-27), and so do the left and right arrow keys, never while a person types. The list is the
  one the item was opened from: that ferret's items from its chat, else the Inbox under the filter the item stands in, over every ferret (`lib/item-steps.ts`). The address is replaced, so Back is still the
  way out, and typed words stay with their item. Alone in its list an item has none; Answer quickly keeps its own count and arrows. An answer still goes on inside one ferret (`lib/next-item.ts`).
- **One ferret's items have ONE order** (`lib/ferret-order.ts`): what the machine did not take first, then the questions, then the Got its, in each the urgent ones first and then the one that waited longest, so a new
  item goes behind (the owner, 2026-12-29: "it should always be a queue, and it should always be behind"). The item its chat opens at is number 1 of the count; the arrows, the item after an answer, the
  press on its number and its lists ask the same function. The item he stands on never moves away under him: only its number may change.
- **Skip sends nothing** and leaves the words in the box. In a ferret's chat it goes on to the next item, as in Answer quickly; from the Inbox it is the way back, and the X always is.
- **The end of one ferret's items** is said over its chat's message box (`features/agenda/ferret-end.tsx`, decided in `features/deck/deck-end.ts` like every other end): "You skipped 2. Look at them again?" with
  **Look again** and an X, which stays until he acts (one skipped item that stands over the box with its answers is not asked about: it is there); else for eight seconds "Nothing more from Nova.", with "3 are put off. The next comes back at 4:00 PM today." and **Show them** when something is. It is about
  that ferret, never about the inbox. Nothing is said while an item or a Request of that ferret waits, nor while its list is cut or not read. What he skipped is kept for this page load and this ferret only (`lib/ferret-pass.ts`).
- **Not needed closes the item at the press** (the owner, 2026-12-27: "not needed == dismissed") and
  asks nothing first. One line says "Closed as not needed." with **Undo** for 8 seconds (`lib/not-needed.ts`): at the foot of the next item, right above its message box, so
  its arrows stay free; over a list or the chat at the top of the page.
  Until then the closing waits on this device (`features/outbox/held-answers.ts`): an Undo puts the item, its words and its picks back and the ferret never hears of it. A page that is
  hidden, left or closed before that sends it at once; what an ended page could not send any more goes with the next one, so it is never lost. Another device loses the item when the
  machine has it. A closing tells a stopped ferret only once it runs again: it never starts one.
- **The title is the item's `title`**, and its one-line ask opens "What I need from you". An item with no title of its own shows the
  ask as its title.
- A part another plugin owns (an approval, a sign-in, a secret) stands in the place of the options, drawn by that plugin.
- **Words that quote a part** (that is what "Ask about this" writes) are a reply like any other; nobody is asked whether they are a question or the answer. Only where a part of the program takes
  the words themselves as its answer (a name, a branch) a quote keeps them from it: they go to the ferret as a message, one line says "Send asks your question; this stays open.", and the item stays.
- **One send takes everything** (the owner, 2026-12-26: "we can always answer the form AND type in the composer. when sending, it should include the forms answer + the composer
  answer. the ferret will decide what to do"). Whatever is pressed on what a ferret asked, the answer carries the pick or the fields, the words in the message box and what is attached.
  A file goes as its `%attachment:` token and the send hands the file itself over with it, in the same message (`composer/answer-extras.ts` of Conversation, `withNamedFiles` of Mailbox); one that is
  still uploading holds the press and says so. Words alone stay words: never a pick, never an answered form.
- **The message box is the only Send** (the owner, 2026-12-29: "in agenda, pressing any options should include the composer text ... agenda should never have a send. replying on the composer IS the send").
  One question with options is answered **at the press, however many options it has**, also when a ferret wrote it as a form with that one question (`lib/one-question.ts`): nothing is marked first, no word is copied anywhere, and the
  words in the box go along (`lib/box-words.ts`, the one reader of the box for the page and the chat). An answer that **needs** words (Change on the Board's plan and spec question, Not good on a review) goes with those in the box; over an
  empty box it sends nothing yet: the box takes the caret, asks "What should change?" in grey, a line says that the box answers that now, with Cancel, and its Send gives that answer. Change may go empty (by a press, never by Enter); then the
  ferret asks. It holds for the version on the screen only: when the item changes the box is the ferret's again, with its words in it. With several answers the grey line counts them ("Sends your 3 answers"). Words an earlier version of the
  page kept in the box under Change stand in the message box, once.
- **A form has no Send of its own** ("there's no need for the "send" button for forms. the send button of the composer covers it"): the arrow of the message box is awake as soon as one
  field is filled, with an empty box too, and asleep with nothing at all; the grey line says "or just send" only while it is awake. A form that holds only what an earlier round left in it is sent by a press, never by Enter in an empty box. A to-do keeps its button
  while there is nothing to send with it. A form of the program is sent by the arrow too: its fields are the answer, and the words go beside it. Where no message box can take the answer (an item of the machine, a ferret that moved away) the form draws its own Send.
- **Every press takes what stands in the box along**, whoever asks, and no line asks about it. An asker that takes words with its answers names them (`wordsWith` of `AskSourceV2`; the read of an open item carries the list): the Board does, for its
  plan and design questions, also where their yes and "Not now" stand on another item. Where the asker takes none (another part of the program, a Request), or cannot open a file that is attached, or the words are longer than an answer holds, the answer is the press alone and the words and files follow it as
  his message about the item (`messageWith` of the box): they leave the box once the machine HAS the answer, also when the page was left by then, and the text marks the choice he pressed.
  An answer that is refused, or that nobody knows arrived, leaves them in the box; a page that is closed before the machine answered does too. A Later leaves them where they are.
  Words typed over a form of the program that holds only what an earlier round left are a message, and send none of those old answers.
- **What was typed and never sent comes back in the next round** (the owner: "why do we need to quote that? the ferret should always rewrite the whole agenda"; `lib/carry-words.ts`). A field with the
  same id and kind holds it again, else the one field with the very same label and kind, with a quiet "from before"; a text also when the question's words changed, a pick only under the same question
  and options. Typed words that fit no field go into the message box with their old question, after what stands there, with a line that says so and a way to take them out; the line stands there again after a reload, until he changes them. Never beside a choice: its yes
  may allow something, and words beside such a yes make it none; there they wait for the next round that is no choice. The device forgets them only once the box holds them.
- **An item of a stopped ferret keeps its message box** (the owner wants everything from the agenda, without jumping around): a line over the box says that what is sent starts the
  ferret again. It starts once, by the person's own words: an answer goes the way of the buttons (Asks' delivery; it waits on the item when the ferret cannot start), a message goes by Mailbox, and one
  that is refused stays in the box. A ferret that somebody stopped after the answer stays stopped.
- With no message box to draw (the machine's own ask), an answer that needs words has a small box of its own. **A
  secret has no message box beside it**: a password typed there would go to the ferret as a message.

## Requests

**A Request is an agenda that blocks work: only the owner can unblock it, so it carries a clock and a default.** It is not a third object, and it is
**ONE question**: a choice, a form or a got-it, never a choice followed by a got-it round (a round that is not a choice after a choice Request is refused).
It is an agenda with the request fields (below), so an agenda written before them reads with none and is never a Request. The Work
model's page is [ferretry-work.pages.dev/asks](https://ferretry-work.pages.dev/asks/#requests); the object model is [topics.md](topics.md).

| Field             | What it holds                                                                                                                                                                                                         |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `place`           | `request` (the modal), `inbox` or `log`. Only a fixed daemon part may write `request`.                                                                                                                                |
| `expiresAt`       | When it ends: an instant, or `never` (below; a fixed part may leave it out). **Required** otherwise; a Request with no expiry or no default is refused. A ferret's raise (or a lead's promotion) is kept at 24 hours. |
| `default`         | What happens then: `deny`, `park`, `wait-for-reset`, `fail` or `use-option:<id>` where `<id>` is **not** a yes option (refused on every write).                                                                       |
| `yes`             | The options of a choice round that ARE a yes. **Required for a choice round** (it defaults to the option `match` guards).                                                                                             |
| `problemKey`      | One per problem. A sign-in is keyed by place and account (`signInProblemKey`).                                                                                                                                        |
| `pushUntil`       | A read-only restatement of `expiresAt`: a push lives exactly as long as the Request, so a dead prompt never arrives late.                                                                                             |
| `topic`, `login`  | The agenda's own topic; the login it is about, when it is about one.                                                                                                                                                  |
| `cause`           | `code`, `daemon-down`, `disk-full`, `unknown-device` (the loudest kinds, which skip the push cap) or `other`.                                                                                                         |
| `kind`            | For cause `other` only: which no-expiry kind it is (`loosened-limit`, `spec-approval`, `stopped-task`, `chain-merge`, `warden-retry`); the only way such a Request may have no expiry.                                |
| `match`           | `{yes, text}`: a risky yes (a force-push) carries `text`, which the page sends itself with the press: nobody types it (`fy topic agenda answer --match` still sends it).                                              |
| `unlocks`, `undo` | One line each, for the modal: what a yes unlocks, and what Undo does after it.                                                                                                                                        |

The rules are pure and live in `packages/core/asks/contract/v2/requests.ts`; the daemon half (`daemon/lib/requests/`) only calls them.

- **Who raises.** Only a fixed daemon part (`REQUEST_RAISERS`: Warden, the board, logins, detected prompts, held changes, health checks) sets
  `place: request`, through its view: `asksV2.raiseRequest(…)`. A ferret's raise (`POST /v1/agendas` with the fields) lands in the Inbox; its lead may
  **promote it once** (`POST /v1/agendas/:id/promote`, the lead's own session credential). The owner raises none.
- **One per problem.** A raise with the key an open Request holds **joins** it: the waiting ferret is added and the same id comes back
  (`joined`). Everything that makes or joins a Request runs in one queue per key. A late joiner is `covered` only when the owner's last act CHOSE a yes option
  (never a refusal, a got-it, a form, a dismissal or any other option), and only until the Request expires. A ferret joins only a Request it is party to
  (its raiser, a waiting ferret, or in the lineage of one) or, on a key shared by design (`signin:`), the row the logins part raised; any other ferret's raise,
  a sign-in raise included, is its own row. **The one rule: a fixed part (and the owner's own path) joins ONLY a row a daemon part raised.** A row a ferret
  raised, promoted by its lead or not, NEVER shares a yes with a part (problem keys are free text a ferret or its lead chooses, `signin:` and `warden:npm-publish`
  alike): the part always makes its OWN Request, both may hold the key, and the lookup walks the rows oldest first and SKIPS the ones the joiner may not join.
  A promotion moves a ferret's row to the owner's Requests and nothing more, and **a promotion onto a sign-in key is refused** (only the logins part raises
  one). So a ferret's question is never lifted into the Requests, and the owner's yes to it never marks the part's raise `covered`. A ferret's raise waits at most 24 hours (`expiresAt` is kept there), so a stale
  row of its own holds nothing for long.
- **Expiry.** The sweep is the job that already wakes snoozes (`asks-wake`, every 30 s); there is no second timer. In the ask's own queue and ONE
  transaction it records the default as an act in the answers feed (`by: asks`, `expired: <default> was used`; never an `approve`) and marks it applied
  (`expired` on the read), so a crash leaves all of it or none and a second sweep does nothing.
  - **A Request the program raised is closed** (close reason `expired`): it stays a Request, marked ended, and waits for nobody. A late press is refused
    with "This request has ended: its time ran out. Nothing was done." One that an older build ended and left open in the Inbox is closed the same way at
    the first sweep, with no word to anybody. What waits until it is settled (a held setting, an ended login) has no expiry and never ends by the clock.
  - **A ferret's own row with request fields is an item**: it moves to the Inbox (`place: inbox`) and stays open, and the owner can still answer it there.
- **Nothing says yes for the owner.** A choice round names its yes options (`yes`), a default can never be one, and the rule is re-checked on EVERY write of the
  round (a promotion, the raiser's whole write, the round after a reply): a round that drops an option the Request names is refused. The sweep skips a Request
  whose round is answering (the owner's answer is still being applied), so a default never follows a yes and a stuck row never holds the head of the sweep; a round
  that has been answering longer than the apply deadline plus 30 s is settled with its raiser by the sweep, as a restart settles one, outside the ask's queue,
  within 5 s and once per raiser per sweep, so one raiser that never answers cannot hold back any other Request's expiry.
- **Only the owner answers one.** A lead cannot answer or snooze a Request (one in the Requests, or one whose default already ran), even one it promoted:
  `403 A lead cannot answer a Request`. A lead cannot promote an expired one either (`409`: its default was already applied: raise it again), and cannot
  close or dismiss a promoted or expired one (`403 A lead cannot close a Request`): that is the owner's, and the raiser keeps `end`.
- **A late Allow asks again.** The owner may still answer a ferret's expired row in the Inbox, but it offers no yes: a late yes is recorded for the raiser as
  `effect: ask-again` (never a second act after the default), and the raiser raises a fresh Request. A late refusal is a plain answer.
- **Ends with its cause.** `endRequest(ref, reason)` (`POST /v1/requests/:id/end`) closes it with `ended: reset | signed-in-elsewhere | resolved | cleared` and answers
  `{ended: true}`. An ANSWERED Request is not closed but **stops covering and joining**: a new cause with the same key raises its own Request and is never
  `covered` by the old yes. A Request already ended, closed or archived answers `{ended: false, reason}`. Only its raiser or the owner may end it. `fy request end <id> --reason <reason>` is that call (ending twice answers `not ended: <why>`, exit 0), and `fy request ls` prints the stack.
- **The stack.** `GET /v1/requests` (the owner's) lists the open Requests, soonest expiry first, with the clock, default, what it unlocks and how many wait.
- **No storms.** `requestPush(ref)` is the one question a pusher asks: at most one urgent push per cause (`problemKey`) per 10 minutes. Codes and
  the four loudest causes skip the cap; an ended Request is never pushed; a push the cap holds back is written on the agenda (the Log), never dropped.
- **A risky yes carries a match.** The page sends the word itself with the press (nobody types it), and the answer path no longer refuses the
  guarded option without it, so an older page that still sends it keeps working. The word goes with that one pick and is kept nowhere. The topic's Decisions tab and
  the Inbox row do not offer the option; the page does.

Declared gaps: the push itself and the two notification groups are the Surfaces lane's; the modal is Secrets' (`app/features/requests`); `place: log` is stored but nothing writes a Log row from it yet. **Never expires.** The kinds the spec gives an expiry of "none" are named exactly: the causes `daemon-down`, `disk-full` and `unknown-device`, and the `kind`s `loosened-limit`, `spec-approval`, `stopped-task`, `chain-merge` and `warden-retry` (cause `other`). Only those are raised with no `expiresAt` (the daemon stores the word `never`; saying `never` is accepted too) and the default `wait-for-reset` ("stay until the cause ends"; any other default is refused). Only a fixed daemon part may: it needs `place: request`, so a ferret's raise (it must name an instant, kept at 24 hours) and a lead's promotion can never be one, and every other Request (a `code`, any `other` with no `kind`) names an instant even from a fixed part. A raise that would be refused as a new Request is refused before it joins one. The word is stored as it is and sorts after every instant, so no sweep ever applies a default to it, a second raise of its problem still joins it, and the stack lists it after every dated Request. It ends with its cause (`fy request end`) or the owner's answer. If the owner's answer is still being applied past its deadline, the sweep settles that round like any other (it never applies a default). An end that races an answer ends the answer's cover too: it never says `ended` while a yes still covers the next raise. No "remind me" reminder is built: the push cap and the Requests modal are what keep it in front of the owner.

## Topic autonomy and pinned suggestions

The owner sets a topic's autonomy with a press on the topic's page, "Ask me first" (`ask`) or "Keep going" (`own`), or with `fy topic autonomy T12 own|ask`. The two words stand on an open topic a ferret opened (`packages/plugins/topics/app/features/topic-word.tsx`); a topic no ferret opened has none. Neither press is in until the owner says one, and nobody asks them for it. A question about it from before is answered by the word (`SpecService.wordSaid`). `own` grants the topic's lead permission to keep working and merge; `ask` asks each time. An absent autonomy field means that the owner said neither: the lead asks before it merges, and it decides who says yes to a plan ([board.md](board.md#who-says-yes-to-a-plan)); only a stored `ask` brings every plan to the owner. The owner can keep up to twelve suggestions with `fy topic pin A12 "text"` and remove one with `fy topic unpin A12 <pin-id>`. The fields travel in the whole document printed by `fy topic show A12 --yaml` and accepted by `fy topic put`; ferrets may preserve them but cannot change them.

**The "Keep going on its own" of a question from before is taken only from a paired device** (the app, on this computer too), as is the yes to a merge and to a push to the default branch: a yes that gives a right is never `fy`'s, the MCP server's, the Warden's or a ferret's. Those are refused with "Answer this one in the Ferretry app.", nothing is stored and the question stays open; a no is taken from anyone who may answer. The questions are known by their raiser and raise key, in one list (`right-questions.ts`). Such a question keeps its words: only the part that asked it writes them, and a yes names the version it was given to. One line of the list says `who: 'owner'`: the yes to a task's design, which lets nothing run or merge by itself, is taken from the owner's `fy` too, and keeps its words and its version all the same. Over the MCP server an item of the new form is answered only where a ferret asks for itself, with no Request on it ([mcp-connector.md](mcp-connector.md#what-a-tool-may-do-and-how)). What this does not close is in [security.md](security.md#what-this-does-not-protect).

## One channel per topic

**An agenda is one channel of the owner's attention: one context they switch into.** Everything in it is something
they would want to hear about in the same place, against the same background, and decide at the same pace.

- **The test.** Two things belong in one agenda when all three hold: **same place** (the owner would want to be told
  about both together), **same context** (one premise and one background explain both) and **same pace** (decisions
  on them come at about the same rate).
- **Always one:** things that depend on each other — cause and effect, a dependency, one blocking the other.
  Splitting them would make the owner decide half a thing.
- **Two answers become one item when the owner is better served by reading them together, in one look** ("what is A?", soon
  after "and what about B?"; the owner, 2026-12-25: _"will the information be useful TOGETHER in one look"_). The same topic,
  or a question that begins with "and", is no reason. A second question that comes while the first item is open rewrites that item whole.
- **Always two:** one item that would ask two independent decisions with different backgrounds, or at different
  speeds.
- **Search, check, then open.** A ferret opens a new agenda only when something needs the owner, or soon will, and
  no open one passes the test. Otherwise it adds to the closest; if unsure, it adds to the closest.
- **Close a part that stops passing the test, and raise it on its own.** `fy agenda done <id> --reason "<why>"` on the
  old item, then `fy agenda add` the new one with the old id in its context.
- **No main type: the tabs hold any kind of content** — status, to-dos, steps, instructions, explainers, results —
  one tab per kind (the owner, 2026-11-04: _"now agenda doesn't have a "main" type any more"_). **Steps and explainers
  live in the tabs and stay there** (_"make sure that steps and explainers go the body tabs and kept there!"_), after
  their ask is answered too. What the item needs from the owner right now is still recorded as its **stage**
  (explainer → question → plan → tracker → test, [below](#stage-the-tabs-and-the-detail)), but the prompt no longer
  teaches it as the item's type.
- **Open asks stay floated; answered ones go to History.** Every ask or answer on a topic stacks onto the SAME item (the
  owner, on !A404: _"don't let go of unresolved questions"_). **EVERY open ask stays floated** in the premise and in
  "What I need from you" — the item's own ask first, then each task ask, before the why, the steps and the impact — and
  an answered question moves to the **History** fold (near the foot of the item), oldest first. The fold
  counts the asks the owner **answered, read from the asks' own state** (the item's stored answer and each task ask's
  answer), not the messages in the conversation, so an answer with no transcript row still has its fold and a message
  the machine never took (still on the device, or refused) counts as nothing. Open machine-input and plan forms float
  with the other asks. A new item is opened only for a clearly separate topic. The daemon already keeps the other asks
  open when the owner answers ONE ask of a multi-ask item (an open task ask keeps the item in Needs you), so the ferret
  does not re-ask by hand.
- **Always current.** Every update rewrites the WHOLE item: the ferret reads it as one document (`fy agenda show <id> --yaml > f`),
  edits every part (the boxes over the tabs, `now`, its options and each tab) and writes it back (`fy agenda put <id> --file f`),
  so none is left stale (_"make sure the chat ALWAYS update their asks, their body? they should
  ALWAYS check such that the asks, follow up, and all the different documents are updated."_); the chat only points at it
  ([Put](#put-the-item-as-one-document)).
- **Explainers are ADHD-friendly**, walked through with hypermedia the reader drives, with an example for each point
  ([hypermedia.md](hypermedia.md#the-injected-instruction)).
- **Its states, as the ferret is taught them:** Needs you buzzes the owner; Resting is quiet. The owner's reply rests
  an item. What the ferret writes on an answered item leaves it asleep, unless it asks something new
  ([Finished](#finished-is-a-got-it)); only the ferret marks it Done, when nothing more is expected: [States](#states).
- **Chat discussion lands in the agenda.** When the owner discusses an agenda in the main chat, the ferret links the
  agenda from its chat reply and puts the owner's words, verbatim, on the item in a tab named `Conversation` through
  `put` (the owner's rule, ^A304; 5.0 has no `log` verb to copy them). Unsure which agenda: the closest, and say so.
- **Two standing rules.** Bugs reported together are ONE agenda, a line each and where it is tracked. An owner's question about an
  item is answered ON that item and its options stay; with no item to answer on, one `type: got-it` item carries the answer.

**Look first, then add.** `fy agenda ls` lists every open item of the ferret (topics are apart: `fy topic ls`); `fy agenda add` opens a new one and does not search
for you. A ferret reads the list, and opens a new agenda only when none passes the test above. If one does, it puts
the new ask there.

- **Two decisions** with different backgrounds belong in two agendas; dependent ones share one. The ferret decides that: a file asks
  one thing, in the last paragraph of `now`, and nothing guesses at its words.

**From a ferret's terminal it is the ferret's.** An item, a note or a topic that is written, changed, joined, listed or marked done in a terminal the ferret
opened (or a person handed over), in its job or in a command Ferretry runs for it, is that ferret's, with every rule of its own calls: a helper raises nothing
there either. What a person types in a terminal they opened or took over is theirs. Where nobody can say whose terminal it is, nothing is written and the
answer says what to do ([pack-mode.md](pack-mode.md#a-start-typed-in-a-terminal)). An answer typed there is taken as from any shell. A terminal opened before the
update that brought its name has none: what is written there is a person's.

**What the daemon raises on a ferret's behalf.** An input request (`terminal_request_input`,
`browser_request_input`) raises its own form item, because the form is what the owner answers. When the agent's
prompt strongly matches an open agenda of the same ferret, the item links to it ("Part of: <title>" → `^A3`), so it
does not read as a fresh topic (`closestAgenda` in `packages/daemon/src/lib/agenda/closest.ts`). The
`*_ask_owner` tools raise no agenda item at all: they bring the surface's tab forward.

**GAP: an input does not join its agenda.** It stays a separate item that links to the closest one. Folding the
form into the topic's own item needs the task asks that task gates get later, and is not built.

The daemon owns the model: the state machine is `packages/daemon/src/lib/agenda/state-machine.ts`,
the wire contract is `packages/protocol/src/lib/agenda.ts`. This page says what they mean.

## Agenda mode is a switch

A ferret keeps an agenda only while its **Agenda mode** switch is on. It is a recorded per-session setting
like Hypermedia and Pack mode (`config.agenda`, `sessionAgendaEnabled`; absent means OFF, but a new ferret records ON
from the machine default below), switched from the
ferret's **Options › Agenda** (the first row of its settings) or `fy agenda mode on|off --ferret <id>`. **It holds at once, with no restart:**

- A running ferret hears it with its **next message**, whoever sends it: one line of Ferretry's stands under those words in the same delivery and
  starts no turn ([message-delivery.md](message-delivery.md#a-note-that-goes-with-the-next-message)). A ferret that starts with it off reads the
  same line at the end of its instructions; the agenda's own text is chosen for the whole machine and still stands above it. A stopped ferret is
  left the line too, so one from before the stop is never told as the newest. After a compaction the page of `fy agenda all` says how the switch
  stands now (`agendaMode` of `GET /v1/agendas?ferret=`), because the words of the start stand again then.
- From the press on, also in the middle of a turn, the ferret's **own new item is refused** (409 `agenda_off`) and it is told to say all of it in
  the chat. Its open items stay: they may be rewritten and finished. A notice, a value to type, an approval and a Request are never refused, and
  neither is anything the owner, the Warden or the machine raises.
- Off, nothing reminds the ferret of an agenda at the end of a turn. Its open items keep their place in the chat and in the Inbox, and an answer
  on one still reaches it; one it leaves unanswered is still called to mind.

With it on, the chip above the composer says how many of the ferret's
items need the owner: a big round badge beside the icon, in the colour of "needs you", counting only that group (information, new answers and resting items are not in it; nothing waiting, no badge; from ten on "9+", and "n+" below that while the list is cut short). It is spoken as "Agenda, 5 wait for you, 2 new answers", and a tap opens the ferret's list upward out
of the chip, over the dimmed messages and never over the message box. With exactly ONE open item, needing the owner, and nothing
else in the list (not cut short, no new answer, nothing resting), the tap opens that item itself at once, over the chat: a list of one row is
one press too many (lizzette, 2026-12-26: "one open item opens directly from the number"); the number's spoken name then ends "open it". The chip counts the rows it hands that list
(`app/lib/chip-count.ts`), so the two agree; items that rest stand in the list and are not counted on the chip; only a permission prompt or a dialog
the chat itself shows is left out of the chip. A topic is no item ([topics.md](topics.md#topic)): it is never counted or listed there.
The box "What I need from you" is drawn only when something stands in it.

**The machine default** is `agendaMode` in `machine.yaml`, on unless turned off in Settings › Machines, with
`fy machine set agenda-mode on|off`. It only decides what a ferret records when it starts and has recorded
nothing; a stored per-ferret value always wins and ferrets that already exist are not touched. It is not a
loosening, so it needs no `fy config confirm`. The whole contract is
[notifications.md § Agenda mode](notifications.md#agenda-mode).

## Every item belongs to a task

An item names the board task it is about (`task`, board-design.md §2.6). In an item's file that is `links: {tasks: [F18]}`.
What the daemon raises for a session (a harness question, a Warden escalation) takes that session's **focus task** (`config.focusTask`);
a session with no focus task raises an item with no task. The task
only derives from the agenda: the open agendas that carry it are its asks, and while one carries its open
[task ask](#task-asks) the task is never stale — nothing is written to the task. A task never shows "waiting on
you": its ask is on the agenda. A notice is context, never an ask.

A to-do is `type: todo`; "task" means a board task. An older item stores its kind as `task`, and still reads as a to-do.

### Done · closes &F12

An item tied to a task can offer the owner one extra answer, **Done · closes &F12**: one tap resolves the item
AND closes the task, through the same shared Done the board uses (the Closed lane, the task's history, and the
plain message to its ferret — nothing here is a second path).

- **The daemon offers it**; no command asks for it. It is **on by default**
  for a to-do or a review on a task that is in the board's to-test lane when the item is raised —
  the lane `release.published` enters ("Released"), the one notion the board's lane facts already use. A
  notice never offers it, and an add that names no task (and the session has no focus task) never has it.
- **Where it sits**: one more answer in the one A/B/C row, in the → slot while the task gave fewer than three
  answers and in the full-width row otherwise. It is tap only: no swipe and no arrow reaches it, so a swipe
  can never close a task.
- **Order**: the task is closed first; only when that succeeded is the item resolved. A task the board refuses to
  close, or one that cannot be read, leaves the item open with "Not closed: …" under the row. The button is off
  while the task is closing, so a second tap closes nothing twice. The close is immediate: the Inbox's Undo window
  holds the item's resolution, not the task's.
- **Several tasks**: the app lists them with a checkbox each, all ticked, and asks to confirm; tasks close in
  turn and a failure names the task and which earlier ones already closed. (An item carries one `task` today, so
  the wire yields one task; the list is ready for the day it carries more.)
- **Owner only**: the tap is the owner's in the app, and the board's own gate already refuses a ferret moving a
  task into the Closed lane (`ownerGate`, standing `owner-human`).
- **The button is offered** for an item with a linked task of that machine that the daemon raised it for.

## Task asks

**Tasks show progress; their asks ride the task's agenda.** A task never asks the owner itself. When a task the owner
asked for reaches a stage that needs them (a spec's yes), the daemon puts the ask on the agenda that carries the task, and
the owner answers it there ([board.md](board.md#tasks-show-progress-their-asks-ride-the-agenda) owns the rules). The ask
carries the task and the answer reaches the board through Asks, once, by its answer id.

There is no gate ask any more: no `gate:<task>:<lane>:<entry>` reference, no Done / Not good answer, no lane-proposal ask and
no `gateAttached` mirror. A machine whose board state still holds one wipes it ([board.md](board.md#gaps-and-work-in-flight)).

## One ask per thing

The owner is asked about one thing **once**:

- **One agenda carries a task's ask.** The daemon puts it on the agenda that already carries the task rather than
  opening another (above), and a second open copy of the same ask is withdrawn.
- **A second add is refused.** An add by an agent whose file links a task whose ask is open answers
  `invalid`, pointing to the agenda that carries the task: on the agent's own agenda `&F12 already asks the owner on ^A3,
which carries the task: say yours there (fy agenda put A3 --file f, with `answer:`)`, else naming that agenda and
  `fy task note F12 "<text>"`. An add with no `--task` that would take the focus task while that task is asking is
  raised **without** the task link, and the response carries `notes` (the CLI prints each as `Note: …`). If the task's
  ask cannot be read, the add is raised without the task, with a note saying so. Notices are never refused.
- **`--thread` only links.** `fy task new --thread ^A12` sets the `task` of the caller's own open thread to the
  new task (refused when that thread is already linked to another task): that thread then carries the task's asks.
- **The duplicate sweep.** At boot and on every Warden sweep the daemon reads every agenda (pure `findDuplicates`) and
  closes only what is provably the same ask. Every rule is scoped to **one lineage** (one home): one task with more than
  one open owner item; one `source` + `sourceRef`; identical normalized titles. It keeps the **oldest** (the first
  ask) unless a newer one is on the owner's turn, and closes the rest with the note `duplicate of ^A<n>` — only when
  both were raised by the **same session**, and for identical titles only when the ask and body match too (else it
  reports). It never closes an item the owner has begun to talk about, a hands-on item, a gate the owner answered, or
  an agenda that carries a task ask, and closes nothing while any agenda is unreadable. What it leaves is listed by
  `fy doctor` ("N possible duplicate asks left open"). `GET /v1/health` gives an unauthenticated caller only the
  **count** (`duplicateAskCount`); the list (`duplicateAsks`) is for the privileged loopback path.

## States

**An agenda item is a channel: the owner and its ferret talk on it until the ferret says it is done.** Its STATE is
who it waits on, derived by one function (`agendaState`, `packages/protocol/src/lib/agenda-state.ts`) from the
fields every item already carries, so an item from any daemon reads as exactly one:

| State         | When                                                                                     | Notifies? |
| ------------- | ---------------------------------------------------------------------------------------- | --------- |
| **Needs you** | A new ask, or the ferret answered on it. It is in the Needs-you queue.                   | Yes       |
| **Resting**   | It waits on work. Sub-state **waiting on the ferret** or **working** (below).            | Never     |
| **Snoozed**   | The owner put it away until a time ([Snoozed](#snoozed)).                                | Never     |
| **Done**      | Closed, by the ferret's `done` or the owner's explicit done or dismiss. Notices read so. | —         |

**The rules (the owner's decisions on !A304):**

- **Any reply or answer from the owner RESTS the item, waiting on the ferret.** A chat message naming it
  (`[re ^A5 …]`), an answer to its ask (a choice, Approve, a typed answer, a form) and a request for more
  information all do. **An answer never closes an item**: it is kept on the open item (`ownerAnswer`) and
  delivered to the ferret as `[answer to ^A5 …]`, and the item leaves the owner's queue.
- **The ferret's answer brings it back to Needs you, in its OLD place.** An `answer:` in `fy agenda put A5 --file f` shows the answer above the item's ask and puts it back
  where it stood in the queue: the item's `waitingSince`, which is when it last STARTED needing the owner
  (`agendaNeedsYouSince`), is left as it was.
- **A genuinely new ask re-enters fresh** (`waitingSince` is now): the item the ferret raises in place of one it closed
  (`done`, then `add`).
- **Only the ferret marks it Done** (`fy agenda done`), once nothing more is expected; the owner's own done or
  dismiss closes it too. `fy agenda ls` shows each Resting item's age, so a finished one gets closed. A ferret's
  `done` on an item the owner answered needs no `--reason`: the question was answered; on one nobody answered it needs `--result` or `--reason`.
- **The silence nudge.** An item waiting on its ferret that the ferret leaves silent for **30 minutes**
  (`AGENDA_REST_NUDGE_MS`) gets the Warden's nudge (`rest-nudge.ts`): ONE message per ferret naming every item due,
  `[attention check] The owner replied on ^A5 «…» and is waiting on you…`, then again on a doubling backoff (1 h,
  2 h, … at most a day). It is off with the turn-end check (`attentionNudge` in `machine.yaml`), journalled as a
  nudge with the items named. Its send id names the resting episode (`resting.at`), not just the nudge count, so a
  later reply cycle never reuses a delivered nudge's id; the batch is recorded on each item (`resting.nudgeSend`)
  BEFORE it is sent, so a restart, or a failure after the first item was recorded, resumes that very message and
  never sends a second; and the completion is checked against the episode and count it was decided on, so a reply
  that arrives while the send is in flight keeps its own full 30 minutes. A `working` item and a snoozed one are never nudged; nor is an item the daemon raised.
  **5.0** (`agenda/daemon/lib/rest-nudge.ts`, a job every minute) keeps v4's words and schedule and adds a HARD CAP: at
  most **7 nudges per item per rest** (30 min, 1 h, 2 h, 4 h, 8 h, 16 h, then one at the 24 h ceiling), where v4 nudged
  daily for ever. Asks owns the items (Agenda reads their boards); the counts are Agenda's own
  (`state/agenda/rest-nudges.json`, per ferret and item, with the rest they belong to) and are written BEFORE the send
  and given back only when the send is known to have typed nothing, so a restart or an unconfirmed send never lets a
  silent ferret be nudged more often. The send is the turn-end check's: Conversation's `agenda` caller, which never
  revives a stopped or archived ferret and is never the owner's words. The words start with `[attention check]`, so a
  turn they start is not turn-end checked, and a rest nudge never resets that check's own cap.

**What a Resting item stores.** The field every app reads stays `parked: { reason: 'replied', at }` (or
`waitingOn: 'ferret'` for a request for more information), so an app from before Resting lists it under
**Replied** and never as needing the owner. Beside it, `resting: { sub, at, why?, nudgedAt?, nudges?, nudgeSend?, migrated? }`
says what that field cannot: the sub-state, what the ferret is doing, and the nudge clock. `parked` is what says
the item rests; a `resting` with nothing parked is dropped on the next write.

**Who is exempt.** An answer still CLOSES what the daemon acts on: an
input, an old gate item read before the migration, and every item the daemon raised for itself
(`restsOnAnswer`). A task ask is no exception to resting: its agenda rests on the answer ([Task asks](#task-asks)).

### The Needs-you queue

**Needs you is one queue, and each item is in it at most once.** `needsYouQueue(items, keyOf?)` (protocol) is the one
selector: every `needs-you` item, the first of any repeat of its key (`keyOf` names an item across boards: its
session and id), **blockers first, then by when each started needing the owner**, then by key. The daemon's badge
count (`agendaBadgeCount`, the queue's length) and its stop push (`ownerTurnItems`: the queue, so a push opens at
a blocker first) read it. The app's Inbox adopts it with the side-panel Agenda tab.

**The Resting list** (`restingQueue`) is every resting or snoozed item, each once: those **waiting on their ferret
first**, then those it is **working** on, each oldest rest first, then the snoozed ones by when they wake.

### Stage, the tabs, and the detail

- **`stage`** is what the item needs from the owner right now — `explainer`, `question`, `plan`, `tracker`, `test`,
  then `done` — separate from its state (a question can rest; a tracker can need the owner). It is read from the kind (`agendaStageOfKind`: info is an explainer, a
  permission or review a plan, a to-do a test, the rest a question).
  Every stage the item entered is kept, oldest first, in `stages` (at most 64); closing it adds `done`.
- **THE TABS ARE THE ITEM'S LIVE DOCUMENT (&F923).** The owner: _"allow agenda's body to have TABS so they can
  create things like (overview, status, decisions) etc, like files that need to be updated"_, and _"where we are at
  now should be a tab -- the main tab. so it doesnt have to be constrained into a limited segment, and can be as
  expressive too"_. The protocol owns the order (`agendaTabs`); the app, the CLI and the Changes diff read it there:
  1. **"Where we are now" — the main tab**, always first and open by default; its name is fixed and it is never
     renamed, moved or removed. It holds, in this order: the ferret's **answer to the owner's question**
     (`questionAnswer`), **decided so far** (`decided`), **still open** (`stillOpen`), then **`whereWeAre`** — full
     Markdown with every part a chat draws, as long and as rich as it needs to be (200,000), no longer a short status. In an item's
     file it is `now`.
  2. **"The full picture"** (a review's **"Reasoning"**) — `body`: the report, explainer or plan.
     It is unchanged: the gate's How to test, a notice's task and older apps all keep reading `body`. A notice draws
     it in its ask and a task gate's body is its How to test, so for those it is not a tab.
  3. **The ferret's own tabs** — `tabs: [{ id, name, body }]`, at most 6 (8 tabs in all): one per KIND of content
     (the rule below). In an item's file they are `tabs`. A tab's `id` is its name's
     slug at creation and stays through renames. A name is 1–32 characters on one line, with no `=`, unique ignoring
     case, never a fixed tab's (nor `main` or `body`), and never another tab's id, so a name or an id always means one
     tab: a reference is read as a name first (ignoring case), then as an id. Their words share 200,000
     (`MAX_AGENDA_TABS_LENGTH`).
  - **SPLIT BY CONTENT TYPE, NEVER SERIAL CONTENT (&F946).** The owner: _"the "full picture", I think should not be
    cramped into 1 tab … ask the agenda what's the best way to breakup the topic. don't split serial stuff tho, split
    by content type, unless there's no serial dependency. for example, a long continuous report should STILL be 1 tab.
    but steps, tracking, status etc or different type of results or wtv etc can be different tabs"_. So: - **Where we are now stays the main tab.** - **Each kind of content is a tab of the ferret's own, named for what it holds**: the work's Steps, Status,
    Tracking, Results, Decisions, Risks, a second kind of result. - **Serial content is never split**: a long continuous report, explainer or argument, where each part builds on
    the last, stays ONE tab, "The full picture". Only parts with no serial dependency on each other are split. - **One kind of content is one tab**: a ferret never invents tabs to fill the row. - **With everything in tabs of its own, the body may stay empty** (an empty tab is not drawn). Whether two sections build on each other only the ferret knows, so the decision is its own.
  - **A tab with nothing in it is not drawn, and one tab draws no tab row**: an item with only a body reads as before.
  - **The brief previews the main tab**: the detail panel and the board's brief draw decided so far, still open, then
    **Where we are now** (`whereWeAre`), and one line **Also in the item: Decisions, Risks** naming the ferret's own
    tabs, so the brief never hides that the item holds more.
  - `fy agenda show <id> --tab <main|body|name>` prints one tab exactly as written, so a ferret can read one; `show` lists the tabs, `show --json` gives `whereWeAre`, `body` and `tabs` as stored.
  - The owner's model: _"the chat is the stream of log, the body is the DB, like an event store."_ So:
  - **The ferret writes every tab whole**, so the tabs always hold the whole current state of the item it raises.
  - **The conversation is only the log.** The ferret answers there briefly and points at the tabs; it never retypes
    a tab into the conversation.
  - **Explainer mode by default, in hypermedia — the parts the agenda draws.** The agenda draws an ask's words with the one
    Work prose view (`WorkProse`, [hypermedia.md](hypermedia.md#work-text)). A tab draws every
    part a chat message draws: a chart, a picture, a graph, an interactive part, tabs, an accordion, a file of the ferret that
    wrote it, and a proved `&F12` reference. Raw HTML in prose stays the text it is; a fold is the accordion part.
  - `fy agenda guide` shows a good item; the Agenda-mode prompt says the rule in short.
- **`detail`** is the context explained from zero, for a reader new to the topic; the app draws it
  folded away.

The app draws them in the item view ([The item view](#the-item-view)): the stage on the head's chip, the tabs under
what the item needs from the owner (the main tab open), the detail folded, and every earlier stage in the folded
activity log.

### No size limit

There is no size limit a reader meets: **an item may weigh up to a transport bound of 1,000,000 characters of
JSON** (`MAX_AGENDA_ITEM_LENGTH`), and each field keeps its own explicit bound under it — the body, the main tab
(`whereWeAre`), the detail and an answer to the owner's question 200,000; the ferret's own tabs 200,000 together
(6 at most, a name 32); the context and every reply or answer of the owner's
64,000; a point-form segment and a step 16,000. Nothing is cut on the way: a reply is kept whole in the history,
and the app cuts nothing either — a long report, every reply and every line an edit changed are drawn whole.
The wire history (20 entries) and the revisions (10) stay bounded: the full conversation and every version live in
their own stores ([the conversation](#the-conversation), [versions](#versions)). Before an owner record leaves that history, it is durably appended to the session's
`agenda-history.jsonl`, keyed by item id. The sidecar has no eviction policy and stays off the wire. Pruning a
closed item removes its hot view, retaining all its owner words in this file: its conversation, and the closing note
and any structured answer, as the item's complete last snapshot (a `version` record). History is read only when
explicitly requested; an ordinary transaction never rewrites the committed sidecar and rereads it only for one
fallback: a thread leaving the hot ledger whose item has no version in the version store takes its last snapshot from
a `version` record **inside the committed cursor** (a line past the cursor, or in a ledger with no cursor, is never
used; the transaction fails closed instead). A pruned item's `version` record holds the snapshot with only the
bounded recent tail (8 KB) of its thread; the whole thread is in the version store.

**Storage layout.** Each line is an `owner-history` record (`id`, `entry`) or a `version` record (`id`, `item`).
`agenda.json` holds an `archive` cursor with a UTF-8 byte offset and record count rather than embedding that
history. Its current entries stay bounded; the version-4 full-conversation map ([the conversation](#the-conversation))
grows with an open item's thread and is committed with state. Transaction-local `archivePending` records are appended
and synced before the hot ledger is atomically written without them; that ledger write is the commit. Every byte
past the committed cursor was never committed (a rolled-back command's records, or an append a crash tore, split
UTF-8 characters included), so history reads stop at the cursor and the next append cuts that tail before it
writes: a retried command's records land once, and a different command never adopts another's. Before it writes,
an append puts down a `agenda-history.jsonl.pending` mark saying where it began, and every successful ledger write
lifts it, so a mark on disk means "this append was not committed". The cursor decides wherever there is one; the
mark records an append that did not commit.

**One writer, one reader rule per file.** This sidecar is the hot ledger's history and nothing else: only the
ledger write appends to it, and every read (`readArchive` and the fallback that finds a pruned item's last snapshot)
stops at the committed cursor. Full versions and full
conversations are not kept here; they live in the per-item version store ([versions](#versions)), which reads
this file but never writes it.

**An item can always be closed, rested, edited shorter and answered.** What the item says (its fields; `MAX_AGENDA_CONTENT_LENGTH`,
560,000) is bounded well under the transport bound. A response alone is at most 70,000 characters of JSON, and the
**complete response plus note** is at most 136,000 (`MAX_AGENDA_REPLY_ENVELOPE_LENGTH`), including JSON escaping.
Three retained envelopes (latest answer, Retry, closing response/note) take at most 408,000, leaving 32,000 for
control metadata. Non-evictable gate receipts use at most 16,000 of that reserve. The reserve includes all
transition-only fields: request counters, waiting state and timestamps, stage and step progress never consume
the item's own content budget. Requests and stored reply
envelopes share this check; a 64,000-character printable answer plus a printable note fits, while a note whose
escaping exceeds the envelope is refused before writing. The complete merged closed item also checks the
1,000,000-character bound, including all resolution fields.

A request that raises or edits an item past the content bound is refused, naming it. When versions or history
would push an item past the transport bound, the machine removes oldest retained versions first, then oldest
history entries (never a gate receipt), **archiving owner records in the same write before removing them**. The
20-entry wire history limit uses that same archive path. Rebuildable activity and version metadata can be shed;
owner responses and notes remain durable.

An owner's earlier answers are kept: each `replied` history entry carries the `response` (the choice or typed
answer) next to its note, because `ownerAnswer` keeps only the latest.

## Turns

The turn is the older view of the [state](#states), kept for every app that reads it: `agendaTurn(item)` (protocol)
is its one definition, and a Resting item reads as `parked` through its `parked: replied`.

| Turn       | When                                                                         |
| ---------- | ---------------------------------------------------------------------------- |
| **owner**  | Needs you: a new ask, or the ferret answered on it.                          |
| **ferret** | The owner asked to talk it through (Discuss), or asked for more info.        |
| **parked** | Resting on a reply, an answer or the ferret's work, or snoozed.              |
| **done**   | Closed by the ferret's done or the owner's done or dismiss, or it is notice. |

A new ask is the owner's turn. Nothing starts "in discussion": the ferret raises it, the owner reads it.

Internally the ferret's turn is `waitingOn: 'ferret'` with `waitingFor` either `'discussion'` (the owner
asked to discuss it) or `'info'` (the owner asked for more information). Clients read the turn, not those two
fields. **A chat reply is not a turn at all: it rests the item** (stored as `parked: replied`; see "Parked items").

## Handing it back

On the ferret's turn there are two ways out. An item RESTING on the owner's reply or answer (see [States](#states))
is off their list: a `fy agenda put` with the answer in `now` (an older item without `type:`: in `context`, plus an `answer:` line) brings it back to its old place. **Neither way pings the owner.**

- `fy agenda put <id> --file f` with `answer: <text>` in the file — answer the owner on it, and rewrite what changed in the same write: it is theirs again, in its old place.
- `fy agenda done <id> --result "<what came out>"` — finish it: it becomes a Got it. `done <id>` on an item the owner answered and `dismiss <id>` close it, once nothing more is expected.

A human's edit never changes whose turn it is.

## A device that only reads and chats

A device paired with `fy pair --limited` reads the whole agenda and chats, and answers nothing: the answer doors are refused with "This device can read and chat. Answer on another one, or at the computer." (see [grants.md](grants.md)), also for Later and Dismiss. Its queued answers stop with that reason and are not retried. The page does not hide the buttons yet; it shows the refusal when one is pressed.

## Chatting about items

The owner can mention open items in a chat message: type `^A5`, or attach "re:" chips (several are fine).
The ferret receives the message as

```
[re ^A5 «title», ^A7 «title»] <text>
```

**A reply is not an answer, and it is not "still open" either.** Each referenced item RESTS at once, waiting on
the ferret (next section). The message itself is the delivery: the ferret reads `[re ^A5 …]` in its chat,
and the daemon sends nothing else (a `replied` change that no observer reacts to). A notice is never
referenced. If the ferret finishes a turn without touching a referenced item (a `put`, `done` or `dismiss` naming it), the daemon nudges it once (nudge-once keys on the `[re ^A…` opener); after that
only the 30-minute silence nudge ([States](#states)) speaks. The turn-end nudge says: "Owner replied about ^A5; it
rests, waiting on you. Answer on it: `fy agenda put A5 --file f` with `answer:` in the file (back on their list), or `fy agenda done A5`
when nothing more is expected." It never says it is the ferret's turn to hand the item back.

**An answer to the owner never stands only in the chat** (the turn-end check, `daemon/lib/turn-nudge.ts`). Only the agenda is sure to reach the owner,
so when THEIR message opened a turn and the turn wrote nothing on the agenda (`agenda add|put|edit|done`, `topic new|put`, `task spec`, an ask tool;
a `notify` is no answer, and it never counts for a question the reply asks; it is a word to the owner, so a turn that ended with nothing else is left alone), the ferret gets ONE `[attention check]` saying so, capped like the other nudges. Who opened the turn comes from
the send ledger (a "Read the file" pointer names its send or its turn; a turn no send started is read from its turn document). A ferret's,
a watch's, Agenda's or Ferretry's message, thanks, a bare "yes", a message that only tells it to wait ("Wait for work, please": no question mark, no order), a turn that only wrote a rule of theirs down (`agenda rule add`, a short word that it did, and no question in their message), a slash command, an unknown author, a helper, an auto ferret's first
prompt and a turn that ended on a limit say nothing; an owner's `[re ^A5 …]` keeps its own line above. Gap: Board, Lessons and Voice send in the owner's name, so only their words tell a notice from the owner.

Picking an option on the item (`respond`) answers the item and rests it, waiting on the ferret ([States](#states));
it no longer closes it. `--other "<words>"` remains on the CLI and in the app for "none of the options"; chat no
longer guesses it.

## The conversation and versions

### The conversation

Every word the owner and the ferret say about an item is stored **oldest first and whole**, with no count or text
cap. Full threads live in the ledger-level `conversations` map in `agenda.json`, keyed by item id, outside the bounded
current items. The existing atomic ledger write and session lock commit words, logged message ids and state together.
This avoids a separate sidecar commit that could keep the words but lose the state change, or the reverse. The trade-off
is that a write rewrites the full ledger; there is no cap and no truncation of the durable thread.

Each entry is `{ at, by: owner | ferret | daemon, text, via, fromChat?: { messageId, at } }`. Insertion is chronological;
timestamp ties keep insertion order. Chat text keeps its exact indentation and trailing whitespace.
The optional item fields `conversationCount` and `conversationLastAt` describe the full thread. `conversation` is only
a recent tail of complete entries, at most 8,192 JSON characters; an entry larger than that remains available through
the conversation route. These fields do not count toward the bounded own-content budget. Items and version snapshots
stay schema-valid under the item transport bound regardless of how much conversation accumulates.

`GET /v1/ferrets/:ferretId/agenda/:id/conversation?index=0&offset=0` reads the full thread in bounded fragments.
The response has `total`, `index`, `offset`, an optional `entry`, and an optional `next: { index, offset }`. Each fragment
holds at most 16,384 UTF-16 code units of one entry's text; concatenate fragments of the same index verbatim. Follow
`next` until absent. An empty thread has no entry. Cursors describe the current chronological thread: restart at zero
if the item changes while paging, because the thread can change between reads. Add `version=<n>` to page
a frozen historical thread instead; its order and text remain fixed. The route requires
`operator`, serves `any` caller allowed to read the session, and never treats relayed loopback as host arrival.

Every path that carries words writes the conversation in the same transaction as its state change: a chat
`[re ^A5 …]` reply, the Inbox composer, textual owner answers (including free text without a note), optional notes,
an `answer:` in a `fy agenda put`, gate notes and closing notes.

### Versions

Every change that writes an item keeps the **whole item** as it was left, numbered from 1, in a sidecar beside the
board: `agenda-versions/<id>.sqlite`. Each version holds a bounded `snapshot` and ordered references to immutable
conversation entries, shared by SHA-256 content address. The references preserve the full historical thread and its
order, including backdated insertions and merges, without copying the same long text into every version. Whole snapshots rather than diffs, because a version is read
on its own (the app puts any two side by side) and a diff chain is only as good as its oldest link — one lost line
would corrupt every version after it. The board file holds the item as it is now, within the bounds an older app reads
(20 history entries, 10 revisions); the sidecar holds how it got there, uncapped. An item from before versions is kept
as it stood first (change `carried`) when it is next changed. Before writing versions, the repository syncs the exact mutation drafts and next ledger to
`agenda-versions.pending.json`, with `base` (a digest of the `agenda.json` it was prepared from, taken from the read
the change already made), `ledger` (the exact text of the `agenda.json` it commits, with the history records to append
and the cursor they append from) and `result` (the digest of that text). An archive failure rejects the request and leaves that intent for
recovery; the current ledger stays unchanged until every draft is acknowledged. Reads and transactions replay an
outstanding intent before proceeding, **but only when `agenda.json` is still its `base` or already one of its
`result`**. Replay writes that text as it is. Once the `agenda.json` write lands the intent is rewritten, as early as
it can be, to just `{"committed": true}` plus the change event still owed (the drafts and the ledger text are no longer
needed). A committed intent is finished whatever `agenda.json` holds later: its history mark is lifted and its change
event copied, never replayed. An intent whose `agenda.json` is already its `result` appends nothing and cuts nothing
(a crash after the write left the history appended and the mark in place): it only lifts the mark. Any other file was
written by someone else since (a previous release, after a downgrade), and replaying would overwrite their writes and cut
their sidecar lines. Such an intent is first checked against that file: if its changes **did reach it** (the one window
the committed rewrite cannot close is a crash between the `agenda.json` write and the rewrite), the versions and the
change event are kept, the intent is finished and a warning says so. Landing is decided for the whole intent, because one
`agenda.json` write commits all its drafts: one draft whose mark is on the file (a created item by its subject; any
other change by its time among the item's history, revisions, owner answer or closing, with the item's subject or raiser
unchanged) is enough, which also covers drafts that leave no time on an item, such as a link. Otherwise the intent is set
aside as `agenda-versions.pending.json.stale` (a second one beside it as `.stale-<digest>`, never over the first), a
warning says so, and nothing is replayed. **What a set-aside intent had recorded is voided**: for each of its drafts the
store holds, its version is taken off the end of the item's versions, by the draft's mutation id, so it is not an item's
latest version, never shows in its history, and the number is reused by the next change. A version that a later change
recorded after it is left alone, and the conversation words the voided version referenced stay in the content-addressed
words table (harmless: the table is keyed by content and nothing refers to them). A retry after an uncertain acknowledgement uses the same per-item transaction identities,
so partial batches and commits whose replies were lost never duplicate or omit a version. The intent is
removed only after the hot ledger commit and an idempotent copy of its original change event to
`agenda-changes.pending.json`. That event keeps the actor, origin (`board` or `conversation`), affected items and
snapshot. The service drains these events through its ordinary raised/change observers after a read or mutation,
outside the repository transaction queue, so a projection can read the board without deadlocking. A critical reply
delivery is acknowledged only after the reply queue durably accepts it. Presentation observers remain isolated:
their failure cannot acknowledge a failed delivery or hold an accepted one. Each acknowledged event is removed
durably. A failed delivery stays pending with its original event and a persisted retry count, deadline and error.
Delivery is attempted at most five times, with delays of 1, 2, 4 and 8 seconds between attempts; reads and unchanged
retries before the deadline do not attempt it again. Those delays are earliest times: the periodic drain (the `changes`
job, every 5 seconds, visiting only sessions that still hold an event) is the next look after the deadline unless a
read or mutation of that session comes sooner, so the 1 and 2 second delays are in effect up to 5 seconds. A pending, backing-off or parked event is a FIFO barrier for
its item: later events for that item wait until it is durably accepted. Unrelated eligible events
continue past a failing event. Every
failure is logged. After the fifth failure the event stays parked in `agenda-changes.pending.json`, with a warning
naming the session, event and file; it is never silently dropped. After repairing delivery, an operator can remove
that event's `retry` field to rearm it; the periodic drain no longer visits an outbox whose every event is parked, so a rearmed event there is
tried at the next read or change of that session's agenda, or at the next restart (an outbox that still holds an
event that is not parked stays visited every drain, and a rearmed event in it is tried at the next one). Later events remain behind a parked barrier, and each drain logs their
session, event and blocking parked event through the same warning sink as the parking diagnostic. An operator who
explicitly decides that the old instruction is superseded can instead remove that event from the pending array;
the later instructions then proceed on the next drain. Stop the daemon before editing this file so the drain
cannot overwrite the repair; restart it and read the agenda to drain again. Recovery followed by an unchanged retry therefore still delivers an owner's answer or
closure to the ferret. A crash before acknowledgement can repeat an event; reply delivery uses its existing durable
per-item/request keys to make that replay idempotent. This outbox keeps the original effects with the intent instead
of trying to infer them from later state, which cannot reconstruct who answered or how their words arrived.

Snapshots use an integer primary key; append numbering reads its largest value without parsing earlier snapshots.
Conversation references are indexed by version and position, and words by content hash. A historical read loads just
that version and its entries. The store caches one immutable read version and its thread, so later fragments parse
no archive text; changing versions releases that cached thread. Listing reads only small summaries. Appending writes
the new snapshot and its ordered references in one SQLite transaction, with new words inserted once. Its work depends
on the current thread, not the number or size of historical versions; unchanged words take no additional text storage.
This avoids repeated full-archive scans while keeping independently readable complete snapshots and uncapped words.

Pruning a closed item cold-archives its complete thread, final snapshot and any carried legacy snapshot before
removing its `conversations` and `carriedEntries` keys from the hot ledger. Previously orphaned keys follow the same
path on the next change. Preserved unreadable entries are live: their conversation and carried-snapshot keys stay
in the hot ledger until the entry is actually pruned, even when it has no archive yet. Active threads remain uncapped. The unchanged conversation route reads a pruned item
from its latest archive version, and historical version reads remain available. A crash between archive and hot
commit replays the durable intent without losing words.

The `agenda-versions` worker owns SQLite opens, initialization, legacy JSONL parsing, reads and commits. The session
transaction queue awaits each archive request before committing the ledger; no version writes run behind that queue.
A busy disk delays that session's next change while other routes and streams keep running. Worker failures reject
the request without falling back to disk IO on the main thread. The worker closes connections after each operation
and ends after a minute idle. Both ends cache at most one immutable read version for fragment paging.

`GET /v1/ferrets/:ferretId/agenda/:id/versions` lists them (and this device's last seen version),
`GET …/versions/:version` fetches any one in full, and `PUT …/seen` records that this device opened the item at a
version. The mark is per device (`agenda-seen.json`, `{ deviceId: { itemId: version } }`), monotonic (a device that
has seen a later version keeps it), and refused for a version the item does not have.

Declared GAPs: rolling a daemon back leaves the sidecar in place, and an older daemon does not write to it, so versions
made meanwhile are missing; a snapshot is the item, so an item at the 1 MB transport bound writes a snapshot that size.

## Parked items

A parked item is still open, but it is **nobody's turn** for now: it leaves the owner's open list, the Inbox's open
sections, the badge counts and "Needs you", and the session summary does not count it. It carries
`parked: { reason, at, until? }` and reads as the `parked` turn (`agendaTurn`). There are two reasons, one
mechanism: why it is parked, and its way back.

### Replied

An item the owner replied to in the chat (`[re ^A5 «title»] …`), or ANSWERED on its item, RESTS the moment the
message or answer is accepted: it is **parked as `replied`** (the field every app reads) and its `resting` says it
waits on the ferret ([States](#states)). Otherwise an item a ferret never touches would hang on the owner's list for
ever, and closing it would lose it when the ferret still needs something.

- **The words are kept.** The reply text, or an answer's note, is a `replied` entry in the item's history, whole up
  to the reply bound. A reply with no words (a bare chip) records the entry without a note.
- **It stays off the list until the ferret answers on it.** A `fy agenda put` with `answer:` brings it back to the owner
  **in its old place** (`waitingSince` unchanged). `fy agenda done <id>` / `dismiss <id>` closes it **without
  telling the owner** (no push, no buzz, no badge change): the CLI prints "A5 closed; the owner is not notified
  (they had already replied)", and the item shows under Resolved as usual.
- The app lists it under **Replied (n)**; the owner can bring it back themselves ("Back to my list"). The Inbox does not wait for the next board read: a reply sent from an open Inbox item is shown as replied at once, with an Undo (see "In the Inbox").
- **Warden items follow the same rule.** A daemon-raised item the owner replied to parks like any other; it is
  not raised again for the same anomaly while the Warden's "already told" record holds.

### Snoozed

The owner can put an open item away ("we are waiting for approval"): **for** a while or **until** a time — 1 hour,
4 hours, tomorrow 9:00 in their own time zone, or a time they pick. In the app it is **Snooze** in the open item's ⋯ menu, and the
clock in a to-test item's head (never a button in the answer row), and on a phone the Inbox swipe-down compass offers the same four choices (one
list, `snoozePicks`, for both; Custom… asks for the time on a sheet); on the command line `fy agenda snooze <id> --for 4h | --until 17:00`, and
`fy agenda unsnooze <id>` brings it back now (outside a ferret's own terminal both take `--session <ferret>`, as `done` and `dismiss` do).
Both are the owner's alone, and set the same time a Later in the app sets.
What these commands, `done` and `dismiss` say last, and `fy agenda ls` first, is how many items of that ferret stand open and how many are put off, counted over the rows the
Agenda lists (`GET /v1/ferrets/:ferretId/agenda?count=open`); a notice that only tells is in neither number. A number that cannot be read is left out.
`fy agenda ls` lists those same rows (`?list=open`), with a topic or with none: the ones the app shows in the chat of that ferret. What Ferretry asks about the ferret is
marked as Ferretry's: the owner alone answers it, the ferret cannot close it. A list that cannot be read says that it is not whole.

**An item or topic that names no ferret gets one** (`topics/orphans.ts`, once a minute, with no new version and no buzz): an older build took what was typed in a
ferret's terminal for a person's, and its answer reached nobody. An item goes to the lead of its topic, else to the ferret of the one task it names; a topic goes to the
ferret whose items are linked to it, when that is one ferret. At the start of the daemon the ones the owner answered in the last 14 days and nobody finished get theirs too.
From then on it is that ferret's: it may write and finish it, and an answer reaches it. Where nobody is sure the owner gives it to one by hand (`{ action: 'give', id }` on that
ferret's agenda, the owner's alone). Never a Request, never a question of the program.

**What a stopped ferret asked about its one task goes to the ferret that leads the task now** (`topics/taken-over.ts`), after ten minutes: the answer reaches that one and does not start the old one. Not a Request, not an item that holds the
yes to a plan, not one the owner replied to since its ferret wrote, and nothing while the old ferret still has the task.

**The page of an item says whose it is**, under its state: the name of its ferret, and a press opens that chat. An item of the program says "Ferretry"; one without a ferret says that nobody would read an answer there, with **Give it to a ferret** beside it, the ferrets
that run first. An answer given before that is kept: it goes to the ferret the owner picks, and starts it; where the program finds the ferret itself, that one hears it when it runs. Where an item was given to its ferret later, one line says so (`given` on the read).

**What a part of the program asks for a ferret** (a Request it caused, a plugin it saved) is about that ferret, so its list has it. That gives it no right to answer.
Every time the app shows (until when an item sleeps, its history, an answer) is on the reader's own clock with the zone named, the same clock a
Later is picked on (`viewer-time.ts` in the app). The page of an item that sleeps has **Bring back now**, as the menu of its row does.

- **It wakes on its own** at `until`, or at its `neededBy` when that is sooner — a deadline is never slept
  through (`agendaWakeAt`). The daemon's waker sweeps every minute and reads only the boards, so a snooze
  outlives a restart and an item that fell due while the daemon was down wakes on the first sweep.
- **It comes back fresh** (`waitingSince` is the wake), unread, on the owner's turn. The phone buzzes only when
  it blocks the ferret or has a deadline, once per wake (see [notifications.md](notifications.md)).
- **The ferret is told without text tags**: the state is the item's own field, and `fy agenda ls` says
  "snoozed by the owner until …". A ferret cannot wake a snoozed item;
  it waits for the owner or the timer.
- Only the owner snoozes and unsnoozes; only the daemon's own timer wakes. A notice is read, not snoozed.
- **Until something happens**: beside the times, the "…" menu of an open item offers what THIS item names and what can still happen, at most three
  lines: its task is done, a pull request of that task is merged, its ferret has finished or needs the owner. There is always a last time beside it (a
  week on, 9:00; Change picks another). The Later is the ordinary one; the Agenda keeps what it waits for in `state/agenda/waits.json` and looks every
  30 seconds at the FACT as it is stored (the ferret's record, the Board's task and what its watcher last read of the pull request), so a restart loses
  nothing and nothing here asks GitHub. It brings the item back by the owner's own "Bring back now", and the page says why: "Back: pull request 41 was
  merged." What can never happen any more (closed without a merge, a dropped task, a deleted ferret) brings it back at once, with that reason; where
  nobody can say, it sleeps to its last time. A line counts only while the item sleeps until exactly its time, so an item brought back, put off again
  or answered leaves nothing behind, and a version that does not know the file has ordinary Laters. Not for a Request: it stops work, so a time only.
- **The app always offers it**: snooze and unsnooze go to the daemon like any other action, and whatever the
  daemon answers is shown as it said it — the app adds no "needs an update" wording of its own for a snooze.

**Migration.** Replies used to close items (`disposition: 'replied'`), and before that they left an item on the
ferret's turn. When a board is read, an item still waiting on the ferret only because of an owner reply is
parked as `replied` at the reply, and an item closed as `replied` is open again, parked as `replied` at its
close — newest first, and only while the board has room (the per-session cap, and the agent cap for a ferret's
item); the rest stay closed. It is pure and idempotent
(`parkOwnerReplies`), and the next write persists it. Every item it parks then rests, waiting on the ferret.

## What an item blocks

Three optional fields say how much the owner's answer matters:

| Field         | Meaning                                              |
| ------------- | ---------------------------------------------------- |
| `blockingNow` | The ferret is stopped until this is answered         |
| `willBlock`   | What it will block ("the 14:00 deploy"), ≤ 200 chars |
| `neededBy`    | When the answer is needed (an instant)               |

What the daemon raises and older items carry them. An item's file has no such field: a ferret says in `after` what waits for the answer.

`fy agenda ls` prints them as `blocking now`, `will block` and `needed by`, under the turn.

The daemon does not decide when to push for these: stopped and deadline pings are
covered by the notification policy ([notifications.md](notifications.md)).

## Notices

A notice is a plain notification: `notice: true` on the raise request. No ask, no answers, no steps, kind
`info`; it does not count as open in the session summary and chat cannot
reference it. `ping: true` asks for the phone to buzz and is only valid on a notice. `fy notify` raises one
and says its id ("It is on the agenda as ^A12").

**A notice waits for the owner's Got it and counts** (owner, 25 Dec 2026: "anything that requires user action (including ack), should be
(1) / unless notice doesn't require user ack"). It stands under **Needs you**, after the questions, and is in every number: the Inbox's filter
and icon, the ferret's chip, "Needs you" on the first page and in the ferrets' list. `groupOf` (`app/lib/group-asks.ts`) is the one rule all of
them ask. A bare Got it is recorded and wakes no ferret; one with words is told to it.

- **One that only tells** has nothing to press, is in no number, stands under **Updates** and goes once he has seen it. The machine says which
  (`told` on the row, `contract/v2/told-rows.ts`), by who raised it and its raise key, never by its words: a ferret's own sent with
  `fy notify --no-ack`, a word about a rule, and three of the Warden's (no provider answers, the load cannot be read, the line of the day). A
  raiser that is not in the table counts. `--no-ack` is refused on anything but a notice and together with `--buzz`.
- **Seen** means opened, or really on the screen under Updates (most of the row, the page in front), and then left; never by time alone, and
  never a row that only stands further down. `POST /v1/agenda/notices` (`act: 'seen'`) needs the same right as a pressed Got it, and names each
  notice with the version of the words that were drawn, so new words come back. A notice its raiser keeps current stays OPEN and the mark stands
  beside it in `state/agenda/notices.json`; closed, it would come back as a new one at the raiser's next look. A ferret's own and a word about a
  rule have one raise key for life and nobody who comes back, so being seen ends them, as an answer that is told to nobody. Both stand under
  **Done** as "Seen".
- **Older notices** are those of FERRETS whose last words are from before notices counted on this machine (`since` in the same file: written once,
  at the first start with this rule, never moved, also not by switching the Agenda off and on). They count nowhere and stand under Updates as one
  closed row ("3 older notices") with one press for all of them (`act: 'got-it'`). It ends exactly the rows that were drawn and says it to no
  ferret. New words, or an item finished since, are news and count (`saidAt` on the row, read from the version the words were kept with). A notice of
  the computer is never older: whoever raised it ends it once it no longer holds, so one that still stands counts. More than five of the Warden's about single ferrets are one row too ("Warden: 6 ferrets to look at") and count
  as one; there the press for all stands only in the opened list.
- The file keeps 500 marks. The marks of notices that are over go first, so one that still stands stays seen.

## The machine agenda

Some notices belong to no ferret's thread: the Warden could not move a ferret, a task has nobody working on it, a login
hit its budget. They are held on **one daemon-owned board** — the machine agenda — instead of on whichever
ferret's agenda they concern, and the Inbox shows them as their own **Machine** group (a stand-in conversation named
"Machine", with a small machine icon), counted, searchable and notified like any other item. The ledger's id,
`MACHINE_AGENDA_ID` (`machine-agenda`), is owned by `@ferretry/protocol`; the daemon and the app both import it, and
a contract test reads the daemon route's real snapshot with the app's client. A push for a machine item, and a search
hit on one, open the **Inbox** item, never a `/session/<id>` page.

- **Who writes, who answers.** Only the daemon raises (`{kind:'daemon',cause:'system'}`); no ferret can address it
  — the session agenda routes do not accept its id. Only the owner answers, and never with a reply (the board holds
  notices, which are read).
- **Routes.** `GET /v1/machine/agenda` lists; `POST /v1/machine/agenda` takes exactly four owner verbs:
  **dismiss** (the app's Clear), **snooze**, **unsnooze** and **resolve** without a reply. Anything else, or a
  `resolve` that carries a reply, is a 400. Both routes are owner-only (`minimum: 'operator'`, `caller: 'person'`)
  and take no grant — the `clear-agents` rule in [grants.md](grants.md).
- **Visible to search.** Machine items are indexed for `/v1/search` and the `search_work` tool like a session's
  agenda items, so any caller who may search work can read their text. That is the same exposure session items
  already have; it is not an extra privilege, and the owner-only `GET` stays the only route that lists the board.
- **Ping decides the buzz.** A Warden notice buzzes the phone exactly when its request says `ping` (urgency `NOTICE_BUZZ_URGENCY`, which Access buzzes from, once per ask, so an in-place re-word never buzzes again); without `ping` it is quiet. The orphans list, the stuck-queue list and the unsent-message list never ping: a ferret’s lead is told instead (`warden/daemon/lib/lead.ts`: its parent, else that parent’s parent while the parent has finished, one message per episode, one Activity entry), and the list holds only what has no lead above it, so the owner reads it silently. A ferret’s first Warden notification of an episode pings; a second one for the same ferret is listed quietly. The orphans list is raised again only when a task joins it.
- **One item per cause.** The same `sourceRef` refreshes in place:
  - `warden:auto-move-failed` — the ONE notice of every ferret that waits for a login or could not be moved: "Willow is
    waiting for its login" (one), "3 ferrets are waiting for a login" (several; "could not switch logins" only when ALL
    failed for another reason). The second line says what is true: "Nothing to do. It goes on Thu, Dec 24, 10:00 AM PST."
    when the Warden resumes it itself, "Start it again after …" when it does not. One point per ferret (name, its login,
    why, when it goes on, the command when another login can take it now), whole ferrets up to the cap, then "…and N more.".
    A ferret that stops, is gone, runs again after its limit reset, or moved to another login drops off; the item resolves
    when the list is empty. A stopped ferret is never added. A ferret has no notice of its own beside it. Old per-ferret
    notices (`f.<ferret>.warden-auto-move*`) are closed by the Warden at start and with every pass (`old-notices.ts`).
  - `warden:orphans` — one item naming the tasks that have nobody working on them, titled "A task has nobody working on it"
    (or "N tasks have nobody working on them"), one plain line per task: "&B1 Fix simcha Loge 502 is waiting in
    Review/CI, but no ferret is assigned, so nothing will happen to it." A task leaves it when someone takes it. The
    nudge to a live owner ferret is unchanged. (On 5.0 the Warden keeps it as the `daemon` + `warden.orphans` standing
    notice, `AsksApi.standing`: the same item while the list changes, nothing written when it is unchanged, a new one if
    it was closed and tasks are orphaned again; it names the first 12 tasks oldest wait first, then "…and N more.", as
    plain lines in the context: Asks carries no `cards` rows.) It is information, so **Got it** dismisses the whole item, and it
    carries `cards` (below): each task gets its own **Open**, **Start a ferret** and **Close**, on one line (a phone's width
    holds the three; a screen reader hears "Open task &B1", "Start a ferret on &B1", "Close task &B1"). That was the app
    before 5.0: no page of 5.0 draws these three buttons. Starting one is on the task's own page ([board.md](board.md#start-a-ferret-on-a-task)).
    - **`cards`** is a structured field on an `info` item (1 to 12 rows, each `{ task: { id }, line }`, strict; refused
      on any other kind). The daemon sets it only for a machine that reports `agenda.cards.1`; an older app drops the
      unknown field and reads the same lines from the context instead, so nothing is lost. An app that draws `cards`
      hides the context, because it would say every line twice, and a lone task's line is not repeated under its own title.
    - **Open** goes to the task. **Close** asks first (with a reason the owner may edit) and then drops the task with
      the board's own `POST /v1/board/tasks/:taskId` `{action:'drop', reason}`. The button is shown to the person and
      confirms first; the drop underneath keeps the board's existing rules (`caller: any`, the planner ACL), which are
      unchanged, so a task's owner ferret or an ancestor may still drop it as before. **Start a ferret** is
      `POST /v1/board/tasks/:taskId/start` ([board.md](board.md#start-a-ferret-on-a-task)): it starts a NEW ferret on
      the task, and is the person's act only (operator minimum, `fleet` use). Each click carries its own action key
      (kept across a retry when no answer came back), so a lost response cannot start a second ferret.
    - **A task a live ferret already holds** is not offered a start: the daemon answers with that ferret
      (`started: false`); the row swaps **Start a ferret** for **Open its chat**, and its line reads "… — a ferret has
      picked it up." in place of "no ferret is assigned".
    - There is no sentence under the notice telling the owner what the buttons do; the buttons say it.
  - `warden:input-stuck` — one item naming every ferret idle with a message of Ferretry's own typed in its box and
    never submitted, after the Warden's Enter did not submit it (the Warden's own "are you still there?" counts only once the ferret sits at its prompt; the `input_stuck` flag,
    [message-delivery.md](message-delivery.md#b144-a-ferret-idle-behind-its-own-unsent-message)). A ferret leaves it
    once it takes a turn again; the item resolves when the list is empty.
  - `warden:inbox-stuck` — one item naming every ferret whose messages wait in Ferretry's own queue far past due,
    after the Warden's safe re-check did not move them (the `inbox_stuck` flag,
    [message-delivery.md](message-delivery.md#b148-a-ferret-whose-inbox-is-stuck)). A ferret leaves it once its queue
    is no longer stuck; the item resolves when the list is empty.
  - `budget:<login>:<window>` — one per login per budget window. (It used to double because the notice was
    de-duplicated only inside the agenda of the ferret it was anchored to, and the anchor differed.)
- **Waking.** A machine item's member list is kept beside it. An update that **adds** a member to an item the owner
  parked wakes it, as the daemon (never as the owner); one that only shrinks it does not. Once the owner dismisses an
  item, the same members do not raise it again, and the list the item holds is kept current while it is dismissed,
  so a member that leaves and later comes back counts as new and raises it again.
- **Serial.** Each cause's member list (`AutoMoveFailures`, `OrphanList`) and the machine agenda itself run their
  writes one at a time, so a note, a reconcile and the boot folding never overwrite each other. The Warden's sweep
  and the one-minute reconcile start only after the folding has finished.
- **Port.** Other daemon code uses `MachineAgenda`: `raiseOrUpdate(ref, request, members?)`, `resolve(ref, note?)`
  and `list()`. Only notice-type items belong here; gate items and Not-good follow-ups never do. A Warden notice
  about a sub-ferret with no owner home reaches it through `AgendaService` (home rule, step 4).
- **The open view of "could not be moved".** One place lists the ferrets: each with its reason and its action. A
  ferret mid-turn says "It can switch when its turn ends"; one no login can take says when it goes on, or when to
  start it again; one a login can take shows a command that runs, `fy move <id> -a <login>`,
  with the login the Warden's own auto-migrate would pick (the most headroom first). The command stays on one line,
  copy button at the right edge. The Why, Context and What-I-need blocks do not repeat the list.
- **Migration.** On first start after this shipped, the daemon folds the old per-ferret notices (`warden-auto-move`,
  `warden-orphan:*`, `budget:*`) into their machine item and closes the originals. It writes
  `machine-agenda-notices-migration.json` only when every agenda was read and every item folded; otherwise it tries
  again next start. The folding is quiet — it raises without a push, so an old notice does not buzz the phone again —
  and it closes, without a machine item, a budget notice whose window has already reset.

## Lane proposals

A ferret that works in a project with no lanes runs `fy board lanes propose --template <t> [--rename old=new]…`.
The daemon stores the set at once (unconfirmed, live) and raises **one** choice on the proposer's agenda,
`Lanes for <project>: A → B → … · Accept / Edit`, with `source: 'task'` and the stable `sourceRef`
`lanes:<projectId>:<version>`, so proposing the same version twice is one task. **Accept** confirms the set
as the owner; **Edit** points at the Board lane editor. A ferret's change to lanes a project already has is NOT
live: it waits beside them as the set's pending proposal, and its task, keyed by the proposal's own version, says
the board keeps its lanes until the owner accepts and what the change would do (lanes removed and where their
tasks go, gates that stop waiting). Only a person's Accept takes it live, and only then do its tasks move, as the
owner's ([board.md](board.md#a-ferrets-lane-change-waits-for-the-owner)). An owner's edit confirms at once. The routes are `GET /v1/board/projects` and `GET|POST /v1/board/projects/:projectId/lanes`.
If the task cannot be raised the set stays live and the response says `agenda: "failed"`.

## Reserved sourceRefs

Some daemon producers ACT on the owner's answer to their item: a lane proposal's Accept confirms lanes, a gate item's
answer moves a task. So the grammars the daemon writes `sourceRef` in — `lanes:`, `gate:`, `gate-followup:`,
`warden:`, `warden-orphan:`, `handover:`, `budget:`, `prompt:`, `question:` (`DAEMON_SOURCE_REF_PREFIXES` in
`@ferretry/protocol`) — are the daemon's alone, held at both ends:

- **Nothing a ferret writes carries one.** An agenda add names no reference at all (`forbidden` for a ferret and the
  owner alike). A harness question's tool id comes from the ferret's own question file, so its item is namespaced,
  `question:<tool id>` (a provider's id taken as written, a colon included), and an id that is itself in a daemon
  grammar, blank or too long is not raised at all; the daemon log says so, with the id's control characters made
  harmless.
- **Every consumer checks the producer, not just the reference.** A lane proposal's Accept counts only on the daemon's
  own `task`-source item (`acceptedProposal`); a gate item is the `task` source with its `gate`, and its follow-up
  the daemon's `task` source too — so a question naming either moves no item, routes no words to a ferret, and, raised
  and closed first, suppresses no real item. The harness settles only its own `question:` and `prompt:` items (and a
  question raised before the namespace that carries no other producer's mark): an input or secret item, a phone
  approval, a 2FA seed, or a login recipe — all `question` items too — is never closed by a console
  prompt coming and going.
- **A carried `question:<tool id>` item is answered like the ferret's own item.** A v4 home brings the daemon's question
  form item along; 5.0's questions are `ask:question:…` obligations, so nothing acts on a carried one's answer. The
  owner's answer therefore rests it, waiting on its ferret, and is told to it; when it does not arrive the item reopens
  with "Your answer didn't reach <ferret>" (`isCarriedQuestionItem`). It never closes as done with nobody told, and the
  ferret gains no right to dismiss or close it.

## Confirming a configuration change

An edit that loosens what the machine may spend or do is **held** until the owner confirms it
([config-files.md](config-files.md#how-a-file-is-read)). In 5.0 **only the owner confirms it**, and only in two
places, both by the held edit's etag so nobody confirms an edit they did not see:

- in the app, **Settings › Files**, with a passkey proved for that act (`loosen-config`);
- at the machine, `fy config confirm <file>` (not `accounts.yaml`: a default account takes effect only with the app's
  passkey, and the refusal says so).

Both are `POST /v1/config/confirm`, judged by Gate. The owner refuses one with `fy config discard <file>` or the
**Discard** button beside Confirm in Settings › Files (`POST /v1/config/discard`, a person's only, no passkey of its own). A
discard also drops everything else saved in that file since then; the button asks first, and `fy config discard`
asks too or takes `--etag` naming the version that was read. **No agenda answer confirms anything.** The item
of before whose Allow was the confirmation is gone: no command raises one, and the
agenda route answers `410 gone` to a request that still names `confirms`.

**A ferret's held edit.** `config.write` answers that the edit is held, names the owner's two places above, and
says that nothing the ferret runs confirms it. A ferret that needs the change asks the owner to look with a
plain to-do, never an item whose answer reads as an approval (a sub-ferret tells its lead instead):

```
fy agenda add --file - <<'E'
type: todo
newTopic: "Small questions"
title: "Held config change"
overview: [{label: "Now", text: "A change I made is held for you"}]
now: |
  I turned on the Jev price correction in warden.yaml. It is held for you. The Warden overcharges every run until it is on.

  Look at the held change to warden.yaml: Confirm it or Discard it.
steps: [{id: look, text: "Open Settings, then Files, then warden.yaml"}]
tabs: not-needed
after: "I go on once it is confirmed."
E
```

### The daemon asks the owner itself

A held edit no longer waits for a ferret to tell the owner. The daemon raises ONE Request per held edit
(`packages/core/kernel/host/config/held-requests.ts`) at boot and each time a file's state moves to held:

- **What the Request says.** "Allow a change to <file>?" (the file's last part), the daemon's own sentences for what it loosens ("raises the limit
  from 5 to 50"), and who made it. Never file text. A sentence is bounded to one safe line and a sentence that looks like it
  carries a credential is replaced by a line that names none; some sentences do carry a name a ferret chose (a proxy
  address, a login or shell name), which is why the filter exists, not a promise that every word is fixed. Many sentences carry
  no value at all ("agents now run changed Codex hooks"): the same words can stand for any text, so the words are never what
  the owner's Allow rides on (see "A new etag is a new Request").
- **Who made it** comes from what claimed the write, never from anything a ferret said. A ferret's `config_write` is claimed by
  the agent door from its session credential; the person's own save (`PUT /v1/config/file`, `DELETE /v1/config/file`, a press in Settings › Plugins) claims
  itself as the owner's. Every read of the author first waits for the writes in flight, because a file's state moves inside the
  write, before the door reports the etag. **A ferret is named by its callsign** (`:callsign`, which proves and links:
  [reference-standard.md](reference-standard.md)), from Ferrets' registry through the bound `AgentControlReader.callsignOf`;
  one it cannot name is "a ferret (id …)" with no link. An edit nobody claimed (a hand edit on disk, a plugin's own write, one made before a
  restart) says its author is not known, or, after a ferret's edit, "a later change nobody claimed": it is never called the
  owner's own save. **An own save over an edit that already waited is never called only the owner's:** the line names the earlier
  maker, or says "together with an earlier change whose maker is not known", and quotes what waited before the save and still does.
- **Where it lands.** The Requests (`place: request`), kind `loosened-limit`. It never expires and its only default is
  `wait-for-reset`: it stays until the edit is gone. A Request never defaults to a yes. The choice is **Allow** or
  **Refuse**, and Refuse is the recommended one.
- **A new etag is a new Request.** The Request's key is a digest of the file and the edit's full etag. When the file's held
  edit changes (a ferret rewrites it, a hand edit, another ferret overwrites it) the old Request ends `cleared` and a new one is
  raised, so an Allow never rides from one text to another. **Nothing pushes these Requests** (the kernel never calls
  `requestPush`, and `config-held:` is not a push prefix): the owner sees one only in the app, so the Requests entry below is the
  warning of a swap. The one exception is the OWNER's own save over the waiting
  edit: they wrote that text, so it stays the same Request, now naming the current edit, the ferret kept and "and your own
  save" said.
- **The Requests entry refuses a swap too.** In the Requests screen, if the etag OR the sentences shown for a path differ from the
  ones it first showed, the entry says "This change was edited since you opened it", keeps Allow off until the owner has looked again
  (an explicit press, or following its Review link to Settings › Files), and links the file. What it first showed is remembered **per
  machine and path**, is never forgotten because a read does not list the path (a ferret can swap the text through a moment when
  nothing is held, and another machine's read says nothing of this one), and goes only when the owner's own Allow or Refuse on that
  entry succeeds; the memory holds at most 200 paths. A removal reads "The removal of <file>" (known by the held edit's `removal` flag, never by its etag). A held removal has an
  etag of its own (`absent:<digest>`), which changes when what it would end changes, so two removals of one file are two edits.
- **It ends by itself.** When the edit is confirmed, discarded, or saved so that it no longer loosens, the daemon ends the
  Request as settled. A restart ends the ones whose edit is gone.
- **Asked again.** A Request the daemon ended is never reused: the same edit made again (after a Refuse, after an Allow and a
  change back, a file's second removal) raises a NEW Request under `<key>.<n>`. Only a
  Request the OWNER closed while the edit stayed held is reused (they are not asked twice about what they dismissed), and the boot
  sweep matches the key by its prefix and keeps the latest. The ferret is told "The owner has been asked" only when that is true.
- **THE ASK APPROVES NOTHING.** Answering the agenda item never confirms or discards. The Requests screen shows an entry for
  the held change: **Allow** calls `POST /v1/config/confirm` and **Refuse** calls `POST /v1/config/discard`, so Allow gets
  exactly the Gate check and `loosen-config` passkey Settings › Files gets. The entry asks for that passkey
  itself, right after the press and before anything is sent: a background view's client never raises the prompt. A stale etag says the change moved and reads again.
  An agent credential confirms and discards nothing, and no route takes an Asks answer to either.
- **A held change is opened, never answered in the agenda** (lizzette, 2026-12-23; replaces the older Allow and Refuse on its
  page, rows and deck). Its page, its row and its deck panel show ONE button, **Decide**, which opens its
  Request in the Requests window over the page (never a settings page); its row says Review. What it changes stays readable on the page, and Skip, Later and X work
  as everywhere. It is told by who raised it (`kernel`) and its raise-key prefix (`config-held:`), never by its title
  (`app/lib/held-change.ts`, one function for all three). GAP: an older open page or the command line can still answer the item
  (the answer changes nothing); the machine does not refuse it, because the kernel's port has no source to refuse with.
- **A plugin or a setting a ferret asks for** (`ferret-ask:`) is the kernel's other Request of this shape: opened, never answered here, and an answer
  is refused ([config-files.md](config-files.md#a-ferret-asks-for-a-plugin-or-a-setting)).
- **When Asks is off,** nothing is raised, and a ferret's `config_write` answer keeps telling it to ask the owner itself.

Declared gaps: the Request's own text keeps the sentences and author it was raised with when the owner's own save keeps it (the
Requests screen shows the change as it is now); several held edits by one ferret in a minute are several Requests (one line
each is not built); a Request the owner answered or dismissed while the edit stayed held is not raised again for that edit, and
one the owner answered that the daemon then ended before a restart is the one case a repeated edit is not asked about; a
Request raised for an edit before a restart is not given its author again (the status says it is not known); what a plugin's own
route saves for a person through `ConfigPort.writeAsOwner` or `writeAsCaller` (Warden's settings, a login's budget) is claimed as
the owner's by the kernel, from the call's own credential; one saved through a plain `write` (Loops' settings, a trusted MCP organization) still reads as made by nobody known; a ferret that
is renamed after it made an edit still has the OLD callsign in the Request's stored text (the entry looks the name up fresh), so
that text can later point at another ferret; an edit that has had 20 Requests is no longer raised: the daemon says so once in its log
and the entry in the app is the only sign.

## Verbs

`fy agenda add | show | put | ls | history | snooze | unsnooze | done | dismiss | merge`, and `fy agenda` (`open`), `fy agenda mode`, `fy agenda clear`

| Verb                                     | Does                                                                                                                                                                |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `add --task <task>`                      | Refused for an agent when the task is already asking the owner ([One ask per thing](#one-ask-per-thing)).                                                           |
| `show <id> --yaml` / `put <id> --file f` | The item as one document to edit, and the edited document written back ([Put](#put-the-item-as-one-document)).                                                      |
| `snooze <id>`                            | The owner's: put it away `--for 4h` or `--until 17:00`; it comes back fresh.                                                                                        |
| `unsnooze <id>`                          | The owner's: bring a snoozed or resting item back to the list now.                                                                                                  |
| `done <id>`                              | `--result "<text>"`: finish it (a Got it). Otherwise close it, optionally answering its ask (`--choice`, `--yes`, `--other`, `--reason`…). Quiet on a resting item. |
| `dismiss <id>`                           | Close without answering; agents only their own. Quiet on a resting item.                                                                                            |
| `merge <id…> --into <id> --why "…"`      | Join items into one; `--same` when they ask the same thing; `--undo <id>` takes it back ([Joining items](#joining-items)).                                          |
| `ls` / `show <id>` / `history`           | Open items with their stage, turn, how long each has rested, and blocking fields / one item in full (`show --tab <name>` prints one tab) / the closed ones.         |
| `open`, `mode`, `clear`                  | What waits on the owner; the agenda-mode switch of a ferret; the agent ferrets' backlog ([Clearing](#clearing-the-agent-ferrets-backlog)).                          |

## The item page: one door

A ferret writes an agenda item as one file and the daemon keeps it twice: the **plain version** the build before the item page reads
(title, premise, context, where we are, rounds, links: exactly today's agenda) and a **page** (one extra key, `page`, inside the same
document) that remembers what the plain version cannot: the type, the parts left out, the step ids, the tabs that are references, and his
ticks. `packages/core/asks/contract/v2/item-page.ts` owns the shape and the one pure function that projects an item to the plain version.

- **The file.** `type:` (`todo`, `choice`, `form`, `long-form`, `got-it`), `topic: T12` or `newTopic: "<title>"` (or neither: it is linked to no topic), `title`, `overview` (up
  to three boxes `{label, text, more}`: a label up to 24 characters, a text up to 240 in whole sentences of the ferret's own, and `more` for a person's own words, up to 1,000, seen after a press; left out, the page makes the boxes from `now`), `now` (the first tab, about 80 words; its last paragraph says what they do), `tabs` (left out or `not-needed`: none),
  the parts its type owns (`options` of 2 to 12, `steps` of 1 to 12, `fields`, `sections`) and `after`. The
  plain version stays what an older build reads: `premise` is the text of the first line, `whereWeAre` is `now`; `page.overview` holds the lines.
- **A file a little out of shape is put in shape, never sent back** (`tidyItem`, `packages/core/asks/contract/v2/item-tidy.ts`, asked by the command and the daemon). A box that does not fit
  (a fourth one, a long one, a quote, a name used twice) stands whole in `now` before its last paragraph; the parts of before (`about`, `context`, `where`, `need`, `basis`, `around`, `idea`) are read
  into `now`; two equal steps get a number; a long form whose sections are only pages (`id`, `title`, `body`) is a Got it with its sections as tabs; a pick on anything but a choice stands in `now`. No word
  is lost, and the answer of the write says what was done: only what is text is moved (a list or a number is written out), and anything else stays where it was, so the check names it. A choice without `recommended` or `why` shows its options and no "My pick".
- **Tabs** are one of four: your own `{id, title, body}`, a page of the topic `{id, from-topic}`, a Request that waits for him
  `{id, from-request: A12}`, or something of a task
  `{id, from-work: discovery|design|spec|plans|result|cards, task: F12}`. The last three are references: the words stay on the topic or the board and go stale nowhere; the
  plain version carries one line (`See the topic #T12, page <title>`, `See the spec of &F12`). The Board draws them
  in the slot `agenda.item-work` (props `{item, task, kind, stamp, approve?, onSpec?}`). A build from before a name was known shows
  that one tab as "Update the app to see this page." and the rest of the item as it is.
- **What a task has to read stands in its item by itself.** An item about ONE task (the one its answer is the yes to, else the only one it links, else,
  with no link, the only one its title, its words and what it asks name as `&F12`; not in code, a link or a tab) shows a tab for each document that task has: From discovery, Discovery, Design, Spec, Plans, in that order, around the one the yes is for,
  and after the tabs of a ferret's own item. A design made in the Discovery a task came from is shown too. No ferret adds them and nothing is
  copied: the Board's panel, asked with `kind: 'documents'`, draws nothing and tells which there are (`onDocuments`), and only an open item asks. A
  document that is not there has no tab; an item with several tasks shows none by itself. The same document never stands twice, and a ferret's own
  tab that is called "Spec" keeps its words while the real one is named "Spec of F12".
- **An item shows a Request of its ferret** (`from-request`: its number, or `waiting` for the only one of that ferret that waits). Whose it is follows ONE rule, the one the ferret's chat
  is read by (`planFerretsOfRequest`): the ferret that raised it, else the one it is about, and each ferret
  that waits on it (a setting it asked for, a change of its own that is held). It is drawn by the
  one part every place draws (`RequestHere` of `@ferretry/app`; a kind says in `RequestCard.anywhere` that it may stand
  outside the window, else there is "Open the request": so no password and no code is ever typed on an item). ONE Request and nothing else to
  answer: it stands under "Now" and its own buttons ARE the bottom buttons, whatever tab is open. SEVERAL, or one beside a document to approve or a question of the item: each has its own tab
  with its buttons under it, and "To do" lists them and ticks itself. Unlike a document's question a Request stays a row of its own and keeps
  its window: the item only counts it, takes no "Got it" while one waits, and stays with him until he read it: a press on the item itself is its "Got it" too, one in the window (or a Request that ran out) is not. A ferret can show only its own Requests and its helpers';
  any other number is refused with one sentence that does not say whether it exists. `GET /v1/agendas/:id` gives `requests: [{id, state, ended?: {said, at, by}}]`:
  numbers and how each ended, never its words. `contract/v2/request-end.ts` owns how an end is read from the record.
- **An item holds the yes to what it shows.** The Board's question about a spec or a design (raise key `board.spec:F12:v4`, `board.design:F12:v2`) stands on the open
  item of that task's ferret that is about the task, whichever of the two came first, and is then no row of its own in any list or count. An item is about a task when it shows its spec or design
  in a tab (`from-work: spec`), links it (`links: {tasks: [F12]}`), or links none and names that ONE task in its words as `&F12`; of several the one with the tab has it, then the one about the fewest tasks,
  then the newest. An item with no tab for it gets one when it is read, so the button never stands without its text; what the ferret wrote stays as it is. A new item that names no task while such
  a question stands alone goes back to its ferret once, with the one line to add. When no item of the leading ferret has it, one of a ferret above it may (`alsoOn`: the one the owner talks to). A question raised with `onItemOnly` is
  seen on an item and nowhere else. ONE such question: its
  button is the bottom button of the item. SEVERAL, or an item that asks something itself: each has its own Approve in its own tab, and the tab "To do" lists them (the first line of "Now" leads there, or names the one yes that waits beside the item's own question) and
  ticks itself. "Got it" is not offered while one waits. Approve stands there from the start, whatever of the text was opened, and stays there whatever the owner writes (the owner, 2026-12-30). A yes is taken only for the
  version the item names; it goes to the question itself (`POST /v1/agendas/:id/answer` with its version), waits for the machine and is never kept to be sent later.
  - **Let go:** the item is closed, is deleted, or shows the thing no longer: the item lets the question go in the same write, with its button, also when the ferret closes an item
    the owner has answered. It goes to another open item of that ferret that is about the same thing. With none it stands in the list by itself, or, raised with
    `onItemOnly`, waits for the next item. The
    answer of a command that closes such an item says which yes no open item shows now, and how to show it again.
  - **Words press nothing, and take no button away:** what the owner writes on such an item goes to its ferret as words about it, and the item stays open with its Approve. Where the item was answered all the same (its own question,
    an older app) it sleeps until its ferret writes it again; its page still takes the yes, and the plugin that raised the question says it when that takes long (the Board: [board.md](board.md)).
  - **One press for one plan** (`daemon/lib/topics/one-press.ts`): an open item that shows a waiting plan in a tab of its own (`from-work: spec`) and asks nothing but "Build it" or a no
    (No, Not now, Not yet, Later, Change it) loses that question: it becomes a `got-it` with the buttons of the plan alone, its last paragraph, its reasons and what each answer does move into the tab "Why build it", and its
    ferret hears one answer. It happens when the item is written, when the plan is put up, and every half minute for what an older program left. The mark is what the ferret set, never a guess from its sentences:
    an item that only names the task, shows two plans, is joined with another item, offers any other answer, or speaks of money, a sign-in, deleting or going public keeps its question, and its ferret is told in the answer
    of the command. Never the other way: "Build it" is no yes to a plan that waits. GAP: between the two writes, well under a second, both can be pressed.
  - A read says `hung` (what stands on it) and `on` (the item it stands on). Where a question stands is kept in the key ledger (`raise_keys`, names that begin with
    `#`, which no caller can use), so an older program shows each question alone, as it always did.
- **A yes has one place.** A spec or a design that waits for the owner is only read in every item but the one that asks: there it says "Version 4
  waits for your yes in ^A10" with the way to it, or, after "Not now", that it waits on the page of the task.
- **The yes to a spec is given in its item.** The Board stores one question for one version of a spec, and it is seen on an item of the ferret that leads the task (raise key `board.spec:F12:v4`; a design:
  `board.design:F12:v2`). The whole text stands in the tab that is **open**, drawn by the Board in that slot with `approve: 'host'` (no button of its
  own), and **Approve**, **Change it** and **Not now** of the item are the answer of the task: one press, no second item. They stand at the bottom of the page like every answer; the slot's `answers` tells the Board's view that they are the yes to this document, so it says there whom the yes starts. The item opens on Now, and Approve can be pressed there. Where the Board's view
  shows another version, or none, the item's own copy (its tabs `plan`, `plan-2`, …) stands instead: always the version asked about. A design's item holds no copy: it
  stays with the Board's view, which reads again. Approve can be pressed while no newer version is known; the machine takes the yes for the version in the key alone, so one
  that comes too late is refused. A copy on more than one tab says how many of its pages were read; that holds no yes back. The page of an item whose spec was rewritten says so and leads to the item of the new version.
- **Whose chat it is in.** An item the program raises about a ferret's work (the yes to a spec or a design; before the Board stopped raising them also a job's result, built work nobody looked at and a
  ferret that stopped) is ABOUT the ferret that leads the task (`about: { kind: 'ferret' }`), so that ferret's list, number, chat and `fy agenda show` have it.
  It is never `from` it: who may answer goes by `from`, and the yes is the owner's alone. With no ferret to name (a day limit, a topic's autonomy, a
  person's own task) it is about the machine. Every 30 seconds, and once at the start, an open item whose task has another lead by now is moved to that
  ferret (`topics/whose-item.ts`): the same item and version, no second buzz, and nothing written where nothing changed. Stopping the ferret or clearing
  its list leaves such an item open (`isProgramsItem`). **What a watch or a loop asks**
  is about its TASK and stays so (the gates of a task go by it), and stands in the chat of the ferret that leads the task: the row says so as `chat`
  (`chats/statements.ts`: two lines of the key ledger, no column; an older program reads none of them). `chat` is for seeing alone and gives no right. A
  notice, which only tells, stands in no chat by this, and such a question does not keep a ferret that died from being started again.
- **A step that only sends the owner to another approval is given back.** "Approve the plan on your agenda, then tick this" or "Go and approve ^A12"
  as a step of a to-do, or as the need of a Got it, is refused (`400`) with one sentence (`pointer-step.ts`): the Approve of that other item is the
  approval, and the ferret waits for its answer there.
- **The topic's pages stand beside every item by themselves.** An item on a topic shows each page of that topic as a tab after its own, named by
  the ferret or not; one the ferret names with `from-topic` stands where it was put, and never twice. An item on no topic, a topic with no pages,
  one that cannot be read, and Topics switched off add nothing: no empty tab and no line. A topic's tab carries the topic's mark, and its page ends in
  "Open topic" ([topics.md](topics.md)).
- **Routes.** `POST /v1/agendas {item, newItem?}` and `PUT /v1/agendas/:id {item, etag, stillTrue?}` beside today's body: both together are
  refused, and an item that carries request fields stays on today's body. `newTopic` makes the topic and the item in one request; a repeat
  after a crash finds its own topic, and a NEW request (the CLI makes one each run) finds it by its name: a `newTopic` that has the name of an open topic of this ferret is that topic.
- **Verbs.** `fy agenda add --file f` and `fy agenda put <id> --file f` take a file with `type:`; a file without it is today's document (`put`
  keeps working for every item without a page; `add` without `type` is told what a file needs). `fy agenda show <id> --yaml` prints today's
  document and, for an item with a page, the item file with his ticks as a comment. A `fy` talking to a daemon from before the page says
  "update the daemon" instead of a schema error. The flags `add` had before (`kind`, `title`, `premise` …) are gone: such a
  line writes nothing and is answered with the whole new command, the typed words already in the file, ready to paste. Items raised with
  them are read, answered, rewritten (`put`) and closed as before.
- **His ticks** are `PUT /v1/agendas/:id/ticks {round, step, text, done}`: the owner or a paired device only (never a ferret, its lead included),
  only while the item is open, only for the current round and a step the item has, and `text` is the step's words EXACTLY as he saw them: a
  step that says something else now (a rewrite came first), a round that is not the current one and a step that is gone are all refused 409
  (`stale`) and the app reads again. A tick moves no version, writes no version row, leaves `updated_at` alone, is announced, and is NEVER an
  answer (no `ask_acts`, no answering mark). A file that carries `ticks:` is refused.
- **A tick never moves and is never lost without a word.** The status of the list stays across rewrites, a new round included: a tick follows
  the step id AND its words, and is kept for the same id with the same words, in the round and in the next. Within a round a rewrite is refused
  when the words of a step sit under another id (the sentence names both ids) and when the words of a TICKED step changed (the ways out:
  `--still-true step:<id>` for the same job reworded, or a new id for another job). A ticked step taken out, or reworded in a new round, is
  allowed and the answer of the put says `he had ticked: …`; a ticked step whose detail changed keeps its tick and the answer names it.
  After he answers a to-do the same list may come back while a step is open; with every step ticked and sent it is asked again and refused.
- **What the ferret is told** when he answers a to-do names the steps: `done: …` and `still open: …` from the ticks the daemon holds, and the
  word `done` only when nothing is open (an empty send with two of three ticked never reads as finished).
- **Going back.** The page lives only inside the document. The build before it reads every item and answers it; a put of its own unchanged
  file is "no change" because the stored hash leaves the page out (the page is compared on its own, without ticks); a changed old-shape put on an item with a page is refused by this build (it names the `fy agenda` verbs); a real rewrite by it
  writes the document without `page`, so the words stay and the ticks and parts-left-out marks go. `scripts/test/going-back/` proves this
  with real daemons on one home.

### Put: the item as one document

To change an item, a ferret rewrites the whole of it: `fy agenda show <id> --yaml > f`, edit `f`, `fy agenda put <id> --file f`
(`--file -` reads standard input). This is the only update verb (`patch` and `answer` are gone and say so); the owner's rule is that every update rewrites every part
(_"make sure the chat ALWAYS update their asks, their body"_), and a document makes that one step.

- **The document** holds what a person writes and nothing derived: `etag`, `kind`, `title`, `why` (the ask),
  `recommendation`, `howToResolve`, `context` (premise, context, decided and still-open, premise first), `options` or `fields`, and `tabs` (each a `name` and a `body`, in order). No
  state, history or raiser; the item's urgency is its own and a put keeps it. Earlier rounds of an agenda are never in the file
  (a comment line says how many and how to read them: `fy agenda show <id>`). Its file is at most `MAX_DOCUMENT_FILE_BYTES`
  (`packages/core/asks/contract/v2/document.ts`), derived from the limits of `add`.
- **The etag is the read-before-write token** (`A<id>.v<version>`; the version moves on every change). A put against an item
  that moved since you read it is refused as _stale_, nothing is written: show it again, edit again, put again. A put that carries an
  `answer:` is checked against the etag first, so an old file cannot answer a question asked since.
- **What a ferret left as it was is told after the write.** Compared: `why`, `context`, `recommendation`, `options` (as one), `fields` (as one) and each tab
  by name; not the title, links or `after`. The write goes through, and its answer names the parts that are word for word as before in one line (`Left as before: overview. If that is not true any
more, write it again.`). `--still-true overview,now` (or `stillTrue:` in the file) says so beforehand, and a part named there is not told. Nothing is told when nothing changed.
- **His question gets its answer in the same write.** `answer: <text>` in the file is stored as the ferret's message with the
  rewrite, and the turn is the owner's again (waiting moves back to him). With nothing rewritten it writes the message and moves the version, no new version row.
- **A no-op is not a version.** A file that says what the item already says writes nothing, adds no history row and prints
  `no change`. A real change adds one version row, read back by `history` and the app like any other change. Each version row also records the item's kind and fields, so the Log
  draws an old version as the question it was.
- **Refused, nothing changed:** an unknown key (named, so a typo never silently does nothing), a different `kind` (an item cannot
  change what it is), a closed item, anything over `add`'s limits (more than 6 tabs, a tab or the tabs together over their
  size, a title over 240 characters), and a caller who is neither the raiser nor the owner. A file that does not parse or is not
  an item document is refused by the CLI before it is sent. The writing checks `add` has (an ask over about 80 characters, a heading,
  a single long paragraph) warn on a put the same way; they never block it.
- **Tabs are edited in the document:** add, remove, reorder or rename one by editing the `tabs` list; the list written is the list kept.
- **Retry is safe:** a put is applied once per request id.
- **`topic agenda new` and `topic agenda put`** (also run as `agenda doc new` and `agenda doc put`, their home under `fy agenda`: both names are Agenda’s; `fy agenda doc` is the one that is left when Topics is off and `fy topic` is gone) do the same for an agenda object.
- **Merge** is two steps, no verb: `fy agenda done <from> --reason "merged into ^A<to>"` closes the duplicate (the reason shows in its
  history and it reads as withdrawn), then `put` the target with what the duplicate held.
- **Splitting** a topic is `add` for the new item and `put` for the old one.
- **The owner's chat words** go on the item verbatim in a tab named `Conversation` the same way.

### The same question twice

**Your agenda is yours: a ferret looks only for doubles of its own.** Two ferrets that ask the same thing are two items and two answers, each to its ferret: they have
different work and a different view, and the owner may talk to one of them without the other. So no item or topic of another ferret is ever compared, named or listed when a
ferret opens one. A ferret may have 200 open items; all of them are compared, and one more is refused until one is answered or closed.

A ferret that asks or tells (a Got it) what it has open already, **word for word**, said it once: the new one is joined into the older one in the same call (`daemon/lib/topics/twin.ts`), it stands whole on a tab
there, and the answer says which one it is and how to take it back. Word for word is **all a person reads and can press**: title, boxes, text, tabs, steps, sections, fields, the answers with their details, what
follows, the links and the topic. Only the ferret's pick and its reason may differ, and then the answer says that the owner still reads the old pick, and how to change it; the same for a question asked again in more haste, which stays as urgent as it was. A Request (an end, a default, a yes that carries something out) is always its own. One yes never stands for two things, so what differs in one word is another question. A Got it they pressed is over: the same words again are a new one, never refused. A topic with the name of its own open topic is that topic. What only **looks alike** is made, and the answer names the ferret's own other
one. `--new` (with `--reason "<why>"` when it wants to say why: the reason is the item's first message) says beforehand that it is another one: nothing is compared. A saved
secret in the title of any item a topic lists is masked (`fy topic show`, `fy topic items`, `fy agenda all`), whoever reads.

**What it asks already is shown once.** The same wish in other words is found by no rule, so a ferret that made an item reads under it which of its OWN questions still wait for the
owner (at most 5, the likeliest first, and how many more), with the one command that joins two of them. The item stands. Nothing is said when it has no other question open, when
the item only tells, or when `--new` said already that it is another one (`daemon/lib/topics/own-open.ts`).
A Got it that looks like one of its own that the owner has not pressed yet is made too, and its ferret reads one line that names that one, the likeliest: if it tells the same, its words go there and the new one is dismissed.

Raises of the other kinds (a plain notice, an approval, an input, a task,
a review), a plugin's or the machine's raise and the owner are never compared; a Got it written as an item is, as said above. The check runs after a replay of the same request id and one
ferret's raises go one at a time, so a lost response is replayed and two at once cannot both pass.

**An item on another ferret's topic.** A lead ferret may put its OWN item on a topic of another ferret (`topic: T5`) when it chooses to, as long as the topic is open and a
ferret of the same project made it; nothing tells it to. **Which project a ferret works in has one answer**, for this and for whose topics a lead tidies: the project its record names, else the one the Board finds for the folder in its record. A helper answers its root lead's project, and only when its own is the same, because the lead chooses its folder. Outside every project, with the Board off, or when it cannot be read, a ferret is in no project and shares none. The topic's text stays its lead's, a plugin's topic takes nobody's item, and neither a sub-ferret nor a ferret with no project puts one. `fy topic ls` lists the topics of every project, so the refusal for one of another project says so and names `newTopic:`. A task made from such an item (`fy task new --thread`) stands on no topic: what the owner said about how a topic runs was said to its lead. The item stays its maker's: the owner's answer goes
to that ferret alone, `fy topic show` and `fy topic items` say whose it is, and the lead's own page names it as nothing for the lead to do.

**The same thing in other words** is told too (`alikeTo`, `packages/std/src/looks-alike.ts`): "New wood for the garden fence" finds "Garden fence posts". The words are
compared by their stems ("fences", "fencing"), light words ("new", "approve") left out; two look alike when on average 0.6 of the words of each title stand in the other one, in
its title or the first 300 characters of its ask, and at least two words are shared. Titles that name different numbers never do. The table of pairs the number rests on is the
unit test: 13 of 15 same things are found, 2 of 15 different ones are told for nothing. One the owner answered is never told for its likeness alone.

A new task is told by the same judge ([board.md](board.md#every-wish-gets-its-task)).

### Headers are one short line

A topic's `premise` is a **header**: one short line saying what the thing is, never the news or the
answer. An item's lines over its tabs have their limit in the item's schema (90 characters, at most three). A header reads well up to 160 characters
(`MAX_HEADER` in `daemon/lib/topics/header-limit.ts`), one line. A topic's `context` stands beside them, short as well but for somebody who knows nothing of it: 2 to 3
sentences, up to 320 characters (`MAX_TOPIC_CONTEXT`), and it may be empty. Over that,
the answer of a ferret's `POST|PUT /v1/topics` carries ONE sentence
that names every part that is too long, its length and what to do (`premise is 412 characters: a header of one short line (160 at most);
put the rest on a page (tabs)`). The topic is stored as it was written.

It is never said to the owner, and never to a daemon part that raises through the service (Board, Loops, Warden, Logins, MCP): nobody
would read a refusal at night. A topic stored with a long header before the limit still reads and lists; a ferret that
writes it back (`fy topic put`) is told to shorten it. An item stored with a long wish opens with its beginning over the tabs and the whole of it in Now.

The limit is held only where the start text sends a ferret: the topic routes. The older doors are **not held**, on purpose and
measured: a notice, an older item rewritten without `type:`, and `fy topic agenda new` take 300 characters,
so a header there can be longer. The text no longer teaches either, and an old item written through one of them still reads and is answered.

### The first tab is about 80 words

`now` is the first tab (`daemon/lib/topics/first-tab-words.ts`). The
boxes over the tabs, the title, the choices, a form, the steps and the other tabs are not counted. A ferret is told 80; over 90, `POST|PUT /v1/agendas` through the item door answers
400 `invalid` with one sentence (`now has 122 words and holds about 80: …`), before anything is stored. Counted is what is read: not the owner's own words quoted with `>`, not the address of a link, and two
letters of Chinese or Japanese are one word.

As with the headers: never for the owner, never for a daemon part that raises through the service, not on the older doors, and an item stored before
the limit still opens whole and is answered. Only writing it back long is refused.

**What an item of before said** is read by one function (`itemWords`): its `premise` is the box Context ("My idea" where `page.idea` stands), the first paragraph of `whereWeAre` the box Where we are, and Now holds
`page.around`, what no box holds, `page.basis` ("Based on: …") and `page.need`, in that order. What was left out (`page.leftOut`) is not said. An item of today writes only
`page.overview` beside its plain version (an empty list: the ferret picked no box). `--still-true` knows the parts by the names a file has (`overview`, `now`, `steps`, `recommended`). A box that says whose wish it is, what the thing is or
what was decided ("You wanted", "My idea", "Context", "Premise", "Decided before") stays true through every rewrite and is never asked about.

**An item that asks says what it is about** (the owner, 2026-12-26: "context should really give the person with NO CLUE what's happening what's happening
here"). In `now` of a choice, a form, a long form or a to-do something stands above the last paragraph; without it the ferret reads one line that says so, under the item it made. A Got it may be one paragraph.

**A context that is too thin is told** (point 112: it must be readable by somebody with no clue). A plain program, no model and no cost
(`context-cold.ts`), judges what a ferret writes above the last paragraph of `now`: one short line, "as discussed" and "see above", only numbers and codes, short forms nobody told,
a repeat of the question, or a first word "it" that names nothing. The item stands, and the ferret gets ONE sentence that says what is missing.
Never said at all: an item with urgency 2 or more, one that is about a sign-in, a
password, a key or a code, a Got it and "Commit it". A write says one such line at most: the first of shape, length, context.
What a good one is, is taught: in the start text in short, and with pages and tabs in `fy agenda guide`
(`packages/core/asks/cli/lib/guide.ts`), which a ferret reads when it writes one and never at its start.

**A topic is a living report** (point 119). A ferret's `fy topic put` that only adds words or pages after what stood (every old page unchanged, nothing out)
still goes through, and its answer carries one hint, once per ferret and topic: read all pages, write the whole anew (`append-only.ts`).

What the boxes over the tabs say is taught by the start text, not fixed by the program: the ferret's own short words, **the owner's** only in a box's `more`, and a ferret's
own idea under "My idea". Only what the owner wrote counts as a
wish of theirs, never a ferret, the Warden or a job. The daemon does not check which of the two a ferret chose; the owner reads the boxes
of every item first, so it is the one place where a ferret's own idea is never shown as theirs.

### One send takes everything

A `form` reply (a to-do and a long form are forms) and a `got-it` reply may carry `text`, the words that stood in the message box, exactly as
a `choice` always could; the etag, the round and the answer are one. The ferret is told two marked parts: the fields (`(skipped)` for one left
empty, or the steps done and open), then `In the message box: …`. `fromBefore` names the fields that were filled in from an earlier round and
sent untouched: each must hold a value in `values`, it is kept with the answer, and the ferret reads `From an earlier round, not touched now: …`.
Words alone are a `words` reply, never an empty form: no field counts as answered and no option as picked, and the ferret is told
`(The form is not filled in: these words are the whole answer.)`. On an item a part of the machine raised, and on a Request, `text` beside a form
or a Got it is refused: that part reads its fields only, so the words would be dropped unseen.

After the owner answered, a ferret's `put` whose `now` is word for word the one they read before is written, and the ferret reads one line that asks for what
their answer changed, unless `--still-true now` says that it still holds.

### Finished is a Got it

`fy agenda done <id> --result "<what came out>"` (the ferret that raised it) turns an old-kind item into a **Got it** that stays open for the owner: the result, then what he decided
(`You chose Home server.`, a form's field labels and values, his typed words). A question he never answered says so on its first line (`You did not answer this: <question>`, the title and the real ask sentence) and then the
result; an update (a notice) says `Finished:`. The old words stay in the Log (each version with its own kind and fields) and his answer in the feed. It buzzes nothing and sends nothing to the ferret. The fact that it is finished is written into
the newest version row's JSON (`finished: { answered }`) by the daemon only, never into the item's words; a later `put` writes a newer row without it and clears it. It is on no list row and no ask: Tidy reads it through the Asks port
`finishedAmong` and keeps such an item (`fy tidy`: "it is finished and waits for the owner's Got it"). An item the owner already closed or acknowledged is never reopened, a finish twice is a no-op, and a bare `done` (a retry) or a stale Tidy withdraw
never removes a finished item. A bare `done` on a question nobody answered takes it back, and the ferret is told that the owner reads no word of why: `--result` or `--reason` says it. A ferret's `dismiss` with `askVersion` is refused `ask_changed` when the item moved since (an already-closed item is a replay and succeeds).
**An agenda (an item with a page) is finished through the one door.** `done --result` by the ferret that raised it writes a Got it round holding the result, the way `put` does, under the etag just read. A round he has not answered is replaced in place and says `You did not answer this: <title>`; an answered round keeps his answer in the history and the Got it is the next round (`Finished: <result>`). A result longer than a line keeps every word in a page of the item (`What came out`). Refused with a sentence, nothing changed: a Request (an expiry, a default, a match), and an answer being applied. A to-do he answered while steps are still open is finished too, and says which were not done (`Not done: …`). That line stays under a second result, and the ferret is told so and how to take it out. The same words again are one write. A topic is not finished this way.

**An answered item stays asleep until something NEW is asked** (the owner, 2026-12-25: "it should stay slepted … until a new requirement from me comes up"). One rule for every write
(`daemon/lib/topics/new-need.ts`), decided by the stored type of the round and never by what the ferret calls its write:

- The new round asks something (a `choice`, a `form`, a `later`, a to-do with a step that is new or reworded): the item is open and waits on the owner again, on the SAME item. A step they
  left open when they sent the list is no news, whatever else was written since.
- It is a `got-it` whose ferret says that they must see it (`ack: true`, `done --result --ack`: it could not be done): the item is open and waits on the owner again, once; after the press it
  sleeps. It counts everywhere a question counts, stands after the questions, and makes no extra buzz (`worthABuzz` in `plugins/agenda/daemon/lib/buzz-policy.ts`).
- It is any other `got-it`, also one that answers their typed words: it is written, and the item is open and waits on its FERRET. It is shown under Updates and on its topic, never counted as
  "needs you", never rung for, and the ferret is not reminded of it. The owner's answer stands once, on the round it was given to.
- The question already answered is refused, also after a `got-it` in between (compared with the words that stood when they answered; words no longer kept are no proof, so it passes).
- A SECOND item beside it that asks the very same is refused too (`refusedAsAsked`, `daemon/lib/topics/twin.ts`): one the owner answered in the last three days, or one that sleeps, is compared with a new item of its ferret. The refusal names the item, where to read what they said, `done --result` for what came of it and `put` for what is new. Only the very same question counts there, and **a different one is never refused**: title and ask first (`askedAlready`, `daemon/lib/near.ts`), then everything else a person reads or can press, held against the words that stood when they answered. "May I merge this?" about another pull request shares its title and is asked; the ferret hears that it looks like the old one. `--new` passes. A result they pressed Got it on is over and never compared.
- One the owner put away with **Not needed** in the last three days counts the same way, for the ferret that asked it, and also when the new title and ask hold no word that was not there and the rest is the same. It is told where to read what they said, and not to ask it
  again. Only what the owner put away BY ITSELF counts, read from the act that is kept: not what went with a ferret they stopped or with all of the agent ferrets (`closedWithOthers`), nor what a lead put away; nobody judged those.
- **The same question in nearly the same words** (`nearlySame`, `daemon/lib/near.ts`) is not put a second time: every meaningful word of each title stands in the other's title or ask, both name the same numbers, files,
  tasks and pull requests, and the same answers can be pressed. As a new item, the ferret reads once what the owner said and when, and nothing is made; the same call with `--new --reason "<what is new>"` goes through. On the
  item itself (`put`) it is refused only after a PRESS: their own words may have asked back. One other subject, number or name and it is another question: in doubt it is asked.
- **Any other that looks like one of its own that was answered or put away is MADE**, and its ferret reads one line under it (`likeSentence`): which one, when, that the answer was about that question alone, and how to take the new one back. The next step
  of the same work shares its words ("Merge the login fix?", "Release the login fix?"), so it is never stopped, and an old yes is never read as one to it.
- A part of the machine and a Request keep their way: their next round is the owner's.

**After a reply the item is WITH ITS FERRET** (`daemon/lib/replies.ts`). Every read of an item (a list row, `GET /v1/agendas/:id`) has `reply: { ferret, state, at }` from the owner's reply, a press or words, until the
ferret writes on it again: `awaiting` while the reply is on its way, `working` once the ferret's own record shows it in a turn (the outbox row is gone by then; `changed` is told once more). It is worked out from the answer, the messages and
the outbox. Such an item is on no list of what waits for the owner; `find` with `reply: 'only'` gives those of one ferret, and `fy agenda all` says "the owner replied, your turn". Nothing but the ferret brings it back: no
time that went by, no restart, no Later that ends (it wakes as what it was when it was put off), and no yes to a plan that is only about the same task (one whose text the item shows still comes to it). A bare Got it is no reply.

**A reply that reaches nobody is no reply.** Given up (the ferret is gone, or what was typed was never confirmed): an answered item is over, in Done, and an open one is the owner's again; the item says what happened (`delivery`). An
answered item is with its ferret only while that is not stopped or archived, and again once it runs (`daemon/lib/stopped.ts` keeps which ferrets stand stopped; Agenda tells Asks of each change with `ferretMoved`, and a start looks once). An
answer given after the stop is `awaiting`: it starts the ferret, and when it cannot, the item is over and says that the answer waits. An OPEN item they wrote on keeps its `reply` while its ferret stands stopped, with the state `stopped`: it is under Done and says that the ferret
was stopped before it finished, and with the ferret again once that runs.

**A question of the program's that a command waits for** (a git or GitHub command, a paid call, a tool, access to another computer, `fy bypass`) is one its ferret cannot write on. The same command run again after words of the owner is the ferret asking
anew (`askedAgain`): the same question is the owner's again and shows what they wrote (`wrote`). A command that was waiting already when the words came asks nothing anew.
A yes to a plan is asked again on an item of its ferret that names the task. These are all (`contract/v2/asked-anew.ts`): on any other question of the program's the words reach the ferret in its chat and the question stays the owner's.

**Words on an item that waits for a press** (`POST /v1/agendas/:id/answer` with `{ more, etag }`) answer nothing: they are kept on the item and told to its ferret (its own, else the one it is about, else the one in whose chat it stands), whose
turn it is then, while the question stays open with every button. They may hold 16,000 letters (`MORE_LIMIT`; an answer 2,048): the ferret gets all of them, the item keeps the beginning. The version does not move, so a press that was read before the words still counts. Refused (`invalid`) where no ferret can read them: a dialog of its harness (a tool to allow),
a sign-in, a code or a secret, a topic.

**A reply nobody followed up** is the ferret's to hear of: the turn that an answer opened ended and nothing is on the item since, so the turn-end check tells it once, with the number (`repliedNudgeMessage`). A helper hears this line of the check too, and the
one about words on an item of its own. On a question of the program's the check says to answer in the chat or to run the command again (`questionNudgeMessage`).

**What a ferret is told of an answer holds the item.** The text of an answer or of words about an item carries what the owner read: the question,
every choice with the pressed one marked, and (for words that answer nothing) `Nothing was answered`. A form has a question per field. The text, its one-line
rules for what a ferret wrote, the marker that keeps the owner's words whole and the reader are in [reference-standard.md](reference-standard.md#what-a-reply-from-an-item-holds);
`typedWordsOf` is the one reading of what the owner TYPED.

**Typed words answer an item a ferret raised.** Send on the item's page gives them as the reply `{ type: 'words', text }` (`POST /v1/agendas/:id/answer`, stored as an answer with effect `clarify`),
so the item sleeps and the ferret gets them once, by the item's own delivery. Words that no answer can take stay a chat message about the item and leave it open: a quoted part of what a part of the program asks in words,
and words on what only a press answers (a part of the machine, a Request): the page then says that it stays open. An answer holds at most 2,048 characters and no file.
Longer words sent alone go as a message about the item, which stays open. A command (`/compact`, `!ls`) typed in the chat's own box goes to the agent as it is. Interrupt & send
is a message everywhere, with the items that wait: neither ever answers.

History keeps what he answered: the finishing row of an old-kind item stores the answer and the row it finished, so the Log shows the answer (and when he gave it) on the version he answered, before and after he taps Got it; a `needs info` reply is not an answer.

**Sub-ferrets raise nothing.** A session another ferret started (`config.parent`) is refused `add`,
`done` and `dismiss` (and `fy notify`, the same owner-facing channel) with `forbidden`: `You are a sub-ferret, so you can't
raise agenda items or notify the owner. You may read the agenda and report to your lead. For anything else ask your lead: fy send <lead-callsign> "…"`. They report to the lead with
`fy send` (labelled `--kind blocker|action|fyi`, [message-delivery.md](message-delivery.md#labels-and-combined-delivery)); the lead decides what the owner must see. `AgendaService.apply` is the one choke point; reads stay open.
Their prompt carries no Agenda mode section even when the switch is on
([pack-mode.md](pack-mode.md#sub-ferret-limits)).

### Joining items

`fy agenda merge A7 [A9 …] --into A3 --why "…" [--same]` joins items into one (`POST /v1/agendas/:id/merge`, `:id` is the item they go into);
`fy agenda merge --undo A7` takes a join back (`POST /v1/agendas/:id/unmerge`). The code is Asks' (`daemon/lib/topics/joining-items.ts`); the Agenda plugin declares the two
addresses and the command and mounts Asks' handlers (`AsksApiV2.itemJoinRoutes`), as Topics does for topics, so with the Agenda off neither is there, and an item joined before still
leads to the other. The shape is the one of
[joining topics](topics.md#joining-topics).

- **Who.** The owner any items. A ferret its own, a lead also two of ONE ferret below it; a ferret always says why, and leaves a line with Undo
  (`GET /v1/tidy`, `what: item`). **An item belongs to its ferret:** every other ferret is refused, on the same topic too, and also when the ferret of the item stopped long ago or ended. Items
  of TWO ferrets are joined by nobody but the owner, also not by a lead above both: what is over there a lead closes (`fy agenda dismiss`), with the owner's words kept. What the owner dismissed, or joined, only the owner touches: a join into it is theirs to take back too. A question of the program, and a Request, take no other item (its words are what the yes is given to).
- **The old item is not written again.** It closes with one fact, `joined`, in its newest words row (the key `tidy`); its document, versions, answers and lines stay whole under its
  number. The number leads to the END of the chain (`joinedInto` on its read), and its page says so with a press to go there and an Undo.
  The Inbox says it under **Done** too, in one row that opens: which item went where, who joined it, why, and the Undo.
- **The other gains one tab**: the old title, its words, what the owner answered and wrote in the order of time, its links, and where it all came from. A reply stands there as the reply to
  the old item, never as an answer to this one. When it does not fit (20,000 characters a tab, 8 tabs, 64,000 in the plain text) the tab says where the words are, or the page names the old
  item; no word is cut. An item without pages gets the same words as a section of its context.
  While that item is open, one line for each such tab stands right over its answers, "Also here: <the old title, whole>", and a press opens the tab: on a phone the row of tabs shows little more than a number. On a low screen the first line stands alone and says how many more there are.
- **What waits for the owner stays open.** A Request, a question of the program, an item such a question stands on, and an item that is open and not answered (whoever has the turn) are only TIED: they move to
  the other's topic when that is another open one (a ferret's own item only when it names its task and the owner has said nothing on it yet, so no word of theirs counts for other work), the two name each other (`beside` on both reads), and the answer of the command says so. Their version does not move, so a press on its way still
  counts. `--same` says that both ask the same: then an open question of the ferret's own closes as withdrawn, never as answered, and stands whole in the tab (or of a ferret below it); only while the other still waits for
  the owner, else it stays open.
- **What an older build joined between two ferrets** (A9 of one lead into A7 of another; `standing-items.ts`) is made no more, by no command. What stands so is answered to both until it is over.
  - **When the owner puts away all the ferret of A9 has** (they stop it, or clear the list): the standing ends too (`end-standing.ts`, counted with the items). What is said on A7 is then not told to it and starts nobody, and A9 does not open again by itself; its tab stays.
  - **What the ferret of A9 hears.** The very text the ferret of A7 gets, in the same commit, under a line that says whose item it is and that it is no yes for its own tasks, plans or topics. It is
    a message of the other ferret and never counts as the owner's word. Only the owner's or Ferretry's own message may start a stopped ferret, so when the answer to a question finds it stopped, a line of Ferretry's goes first and starts it, as an answer to its own item would (not when somebody stopped it after the answer; `wake` in the row, `drainer.ts`). That line holds no word of the owner. Everything else starts nobody. The first answer (their own words too), or "Not needed", ends the standing; a line added to that answer is told too. What they ask
    back is told and the question goes on standing; a Later is not told.
  - **The pass that opens them again** (`reopen-pass.ts`) gives every such question back to its own ferret, once, with all its words, answers and files: an item belongs to its ferret, and the owner is asked by each ferret what it asked. It runs at the start of the daemon and every 30 seconds until one whole look finds nothing to do (what cannot be read, a ferret whose record is missing, is waited for the first hour of the daemon, and no longer), and reads only what is stored: the `joined` fact, the mark `joined:<time>` and the keys of items only tied. No table, no column.
    - **It opens** when its ferret lives or is only stopped and the question still asked the owner something; the tab goes off the other item while that is still as the join left it (not off a Request or one a yes hangs on, which are not written again). A chain opens from its end. Items only tied are untied, each back on its own topic. The item stands where it is seen: on no topic it opens where it is; a topic put away by the machine, or closed by its ferret or a lead, wakes with it; one the owner closed, or anybody deleted, stays shut, and so does the item.
    - **It stays closed** when the owner made the join, inside one ferret, between a lead and its helpers (what a lead joined of its own), for a notice that only told, for a ferret that ended for good, when the owner answered or put away the other item (an answer that gives a right, such as a Request, counts for nobody else: the question opens), or when its ferret asked the same again (the same key, or the same title word for word). What the owner asked back is no answer.
    - **What the ferret hears.** One quiet held line when its question opens. An answer given on the other item that it did not hear is handed over once, with the question it was given to (`heard` is the number of the newest act it heard, and a join that did not stand gets the same mark); only a real answer to a question that stood and asks something starts a stopped ferret, all else waits until it runs again. An Undo that comes after the pass is refused: the join is used up.
- **Writing on the old number.** A ferret is told where to write now. A reply or a line of the owner goes to the end of the chain and to its ferret, once: the ferret gets the ordinary
  reply about the OLD item, whose title says where it went (`… (joined into ^A3)`), and on the other item only what the owner typed stands as the owner’s, and the Board does not count it for that item's task. The ferret that asked there hears of it too. What the owner
  types beside "Not needed" on a page from before the join goes the same way.
- **Undo, for 30 days**: open, answered or closed as it was, on its own topic again; the tab comes off unless it was written on since (then it stays, and the answer says so). What came in after
  the join stays with the other. Chains go backwards: `undo ^A3 into ^A2 first`.
- **Words of the owner stay with the ferret they were said to.** They go along only inside that ferret's own items. A lead above it may close such an item; its ferret is told that the words still count.
- **One commit** for each old item, made against both versions; an answer, a line or a tick of the owner that lands meanwhile makes it look again. The tab moves the version of the item it goes onto,
  so a reply to THAT item sent in the same moment is refused as changed, as at any rewrite, and its page reads again with the words still in the box.
- **No table, no column.** Joined items are found through `ask_objects.verify_pending` (`joined:<instant>`), which every build reads for topics only; the time an answered item ended is the time of
  its reply and is left alone. An older build shows an ordinary archived item and the tab. If it writes the item with the tab again, only the list of joined numbers is lost.
- Gap: items of the older kind (a notice, a flat question) are not joined.

### The agenda home

Only the owner's own ferret's agenda asks the owner. The **home** of a session (`AgendaHomes`,
`packages/daemon/src/lib/agenda/home.ts`) is where the daemon raises on its behalf:

1. Walk `config.parent` up to the root. The walk is **rooted** only if it ends at a session with no parent. A parent
   that cannot be read, a loop and a chain past the depth bound leave it **broken**: a broken lineage is never an
   owner's root.
2. A rooted lineage whose root the owner started (`provenance.origin` `human`, or no stamp) has that root as home.
3. Otherwise (a Warden's or another session's orphan, or a broken lineage) the home is the owner's most recently
   active interactive session on the same project: mode `interactive`, no parent, owner-started, same `projectId`.
   Recency is the session's `config.updatedAt`.
4. Otherwise, for a NOTICE only, the machine-wide agenda (the `MachineAgendaHome` port). A Warden escalation or a
   daemon item raised with `notice: true` lands there as a machine item scoped to the ferret it is about
   (`<sourceRef>:<sessionId>`, so two ferrets are two items, never an overwrite) and is resolved there when the
   Warden clears it. A gate item or a follow-up never goes there: it takes step 5.
5. Otherwise the root, if the lineage is rooted; for a broken one, the session itself, with a warning naming where
   the chain broke.

`AgendaService.raise` and `resolveSource` apply it to a daemon actor on a sub-ferret, so a gate item, a Not good
follow-up and a Warden escalation or notice land on the home. A redirected Warden item's title starts with the
sub-ferret's callsign (`<callsign>: <title>`) so the owner can tell which ferret it is about. The mutation's
snapshot `sessionId` says where it landed, and the agenda-delivered count pairs that session with the item.

**A Warden notification about a sub-ferret names it.** On the home its `sourceRef` is
`warden:ask:<kind>:<sessionId>`, so the home's own `warden:ask:<kind>` and each sibling's are separate rows, and
one recovering clears only its own. The Warden plan reads each ferret's home (`homeOf`) and looks for the row there:
a standing escalation is never cleared as "recovered" for sitting on a board that is not the ferret's, and a row
about a ferret whose own board could not be read is neither judged nor cleared.

**Hands-on items stay on the sub-ferret** because only that session can consume the answer: a request with `input`,
`phoneApproval`, `signInRuleSuggestion`, `signInRuleSuspended` (on an existing item) or `twoFactorSeed`, and any raise with
the cause `harness-prompt`, `input-request`, `phone-approval`, `secure-copy` or `login-recipe`. A password, a code or an
approval the daemon asks for is the only thing that reaches the owner from a sub-ferret.

**One-time migration.** At boot, once (`agenda-homes-migration.json` in the daemon's home; written only when every
session was read and every item moved, so an unfinished start tries again), each open item that the **daemon** raised, and that is not hands-on, on a
session with a parent is raised on its home carrying its waiting time, snooze, conversation and history (`carried`, a
daemon-only field: an agent can never set it) and resolved where it was with "moved to ^A<n> on <home callsign>'s
agenda". Gate items keep their `gate` and `sourceRef`, so duplicates collapse by the one-item-per-gate rule; other
items get the sub-ferret's callsign in front of the title, and a Warden notification is renamed to the scoped form
above. An item a ferret or the owner raised stays where it is (the daemon may not close it, and a copy would be
the daemon's, which the owner could not discuss); the ferret closes its own with `fy tidy`. A resolve that fails
after a move is logged with the session and the item and holds the marker back; an item the home refuses for good
(`forbidden`, `invalid`, `too-long`) is logged, stays, and does not. The boot log says how many moved.

**A lead clears its sub-ferrets' agenda.** The lead (and any ancestor) may `done` and `dismiss`
items on the board of a session it started (never an open [task ask](#task-asks)): `fy agenda done ^A1 -s <sub-session>`. `AgendaService.apply` proves the
lineage from `config.parent` and marks the actor for the state machine (`overSubFerret`; a request cannot set it);
anyone else keeps `forbidden: an agent may change the agenda only in its own session`. The change is recorded as the
lead's. Warden escalations are not the lead's to close.

## Rules the writing keeps

The item is read cold, so it must stand alone: a title of about 40 characters, an ask that is a short
title-like line (about 80 characters at most, `AGENDA_ASK_TARGET_LENGTH`; the detail goes in a tab), the premise, context and what is decided or still open as short bullets, every term of art
said in plain words where it stands, never a secret value. The daemon lints for this and answers with advice, never a
refusal — with one exception below. Agents close their own items as soon as the reason is gone: an open item
whose blocker has cleared is a bug.

**What the program itself raises about a task** (a plan that waits, a watch) names the task by its
title and holds no id, no command, no path and no file name: the item links the task, the names of files and commits are in the task's
history, and what to type where a surface has no buttons is on the task's own page and in `fy task --help`. `checkItemWords`
(`packages/core/asks/contract/testing/notice-words.ts`) runs on every such item in the tests, and `scripts/gen/tests/notice-raisers.test.ts` refuses a raiser of the
Board, Loops or Asks that is not held to it. What a person or a ferret wrote (a title, a plan's goal) is shown as written.

**Every link says what it is, and is seen.** A link belongs into the sentence it explains, `[what it is](address)`, where it is a real link.
One that fits in no sentence is given beside the text: a label, a target and a plain `meaning` (`AgendaLink`, at most
`MAX_AGENDA_TERM_MEANING_LENGTH` characters, the bound a term's meaning has), because an address explains nothing. The daemon writes the
ones that no always-open part names (the ask, why, where we are, the recommendation) into the item's tab **Links**, and the page
draws that tab open under where things stand, with name, address and meaning; the papers of an item file (`links.artifacts`) stand there the
same way. A link that stands only in a folded place (the background, a further tab), or only where words are plain (a title, a recommendation, an
answer), is listed too. One case stays: an item that already has six tabs and no "Where we are" gets them on its first tab, which is folded. A link is `{"label", "target", "meaning"}`; older items hold `label=target` and bare targets, which are read too. The label is read only when it looks like one: a word or two without `/`, `?`, `&`
or `\`, so a bare target with an `=` of its own (`https://host/page?a=b`) stays a target. A target may hold an `=`
too (a query, `docs/a=b.md`), and an address never holds a space while a meaning is a sentence: the meaning starts
after the last `=` whose tail holds whitespace (`Run=https://ci/run?id=7=The failing run`), and an `=` inside a
meaning (`Fix=#1440=Sets retries = 3 for the job`) is skipped while the target before the first `=` holds no space.
With no sentence, the first `=` opens the meaning (`Docs=docs/a.md=Notes`, `PR=<pull request URL>=Fix`) unless it
belongs to the target: a `?` comes before it (`Run=https://ci/run?id=7`) or an address comes after it
(`Docs=docs/a=b.md`); one trailing `=` is an empty meaning. A one-word meaning after a query target
(`Run=https://ci/run?id=7=Failing`) is the case no rule can settle: it is read whole as the target. So whenever a
labelled link keeps an `=` in its target and no meaning was read, the link reads without a meaning. The daemon lint warns, never refuses, for a link with no meaning ("say what it is, in
plain words") and for an address that stands in the text with no words. An item raised before links were kept shows only those in its text. The daemon reports `agenda.link-meaning.1` on
`GET /v1/health`; the CLI sends a meaning only to a daemon that lists it, and when the daemon lacks it (or its
features cannot be read) sends each link as `label=target` and says it could not confirm the daemon takes link
meanings. An item the daemon raises on a ferret's behalf (an input form) links its closest agenda with a meaning of
its own.

**Every segment is short points, never a paragraph.** The premise, context, decided, still-open, question
answer, body, option details, ask, revision notes and terms all read as the same Markdown on the item: bullets
(`-` or `•`), numbered lists, **bold**, `code`, references, and a single line break kept as a line
(`segmentMarkdown` in the app owns that, so no segment flattens its lines, and a label line directly above a list that starts at 4 still reads as a label and a list). Writing follows: answer first, one
idea per line. `fy agenda add` warns, never blocks, when a segment is a single paragraph over
280 characters (`AGENDA_SEGMENT_PARAGRAPH_LENGTH` in `@ferretry/protocol`), saying to split it into short points
or bold the answer first. Lists, tables, headings and fenced code are not counted as paragraphs.

**No Markdown headings in the ask or a segment.** A `#` heading draws as a huge title inside an item (the "What I need from you" item read as one wall of H1s), so the ask and every segment — premise, context, decided, still-open, question answer, impact, recommendation and option details — are short points or a bold lead, never `# …` to `###### …`. `fy agenda add` warns, never blocks, when the ask is over about 80 characters (saying to move the detail away) and when the ask or any of those segments holds a heading line (outside fenced code; `#812` is a reference, not a heading). A tab's text is left alone: it is where longer instructions go.

**A bunch of bugs or asks heard at once is not a pile of new items.** When the owner reports several bugs, or asks several things in one message, an interactive (Agenda-mode) ferret adds each to the agenda it belongs with, by the three-part test ([One channel per topic](#one-channel-per-topic)), and opens a new one only for what fits none. The item holds a line per bug and where each is tracked. Sub-ferrets do not (Agenda mode is left out of their prompt) and report to their lead instead. The rule follows from the test the Agenda-mode instruction teaches (`AGENDA_INSTRUCTION`).

**A body over 200,000 characters is refused, never trimmed.** `body`, `questionAnswer`, `whereWeAre` and `detail` take at most `MAX_AGENDA_BODY_LENGTH`, `MAX_AGENDA_WHERE_LENGTH` and `MAX_AGENDA_FOLDED_DETAIL_LENGTH` (200,000 each), and a step at most `MAX_AGENDA_STEP_LENGTH` (16,000); the ferret's own tabs (&F923) at most `MAX_AGENDA_TABS_LENGTH` (200,000) together, refused "the tabs together" the same way. One schema (`longProse`, `packages/protocol/src/lib/agenda.ts`) enforces it for every path that takes one — `agenda add`, `agenda put` and the daemon's own check — so the CLI refuses before it sends and the daemon refuses with the same words: _the body is 200,001 characters; the most is 200,000. Do not trim it: put the full report in a file or artifact, add it as a link, and keep the body to the current state and the choice._ Nothing is ever cut to fit: a trimmed report loses its sections. The body is the live document of the current state, not an archive: what no longer bears on the item moves behind a link. The same holds for a gate item's body (the item's _How to test_): over the cap, the body says how long it is and points at the item instead of showing a cut-off copy. The Agenda-mode instruction carries the one-line version.

**A segment never draws a heading.** A Markdown heading (`#` … `######`) a ferret writes inside any segment is drawn
as bold text at the segment's own size, never an h1–h6: the item's own labels (Premise, Context, **What I need from
you**) are its only headings. Chat messages keep their headings; only agenda segments demote them
(`demoteHeadings` on `Markdown`, set once by `AgendaProse`).

**The open item's title is always readable.** The open item's head stays ONE row, and its title is **one line**: a
title too wide scrolls to its end and back (the marquee), and where motion is reduced it ends at the last whole WORD
that fits, then "…" (`wordCut`), with the whole title a tap away. It is never wrapped and never drawn a second time in
the body: the room under the head is the premise's. Every item does this — ordinary, gate or machine notice — and so
does every other item head (an item to test in the Inbox). List rows keep their own clamps. An item's who/where line
("ferret · task · item · machine") puts a dot only between parts that have words (`joinMeta`): a missing part leaves no
leading, trailing or doubled dot.

**The context is required.** It is what a cold reader starts from: what is going on, and
the facts around it. So every NEW item that asks must carry it:

- The daemon refuses an item file without it once, saying what to write (`packages/core/asks/daemon/lib/topics/context-needed.ts`).
- `fy agenda add` refuses a file with a part still marked `FILL IN:`, naming it, before anything is sent.
- **Exempt:** a notice (`fy notify`, read rather than answered); an item the daemon or the Warden raises (a
  lane proposal, a harness prompt, a handover, a Warden escalation), which writes its own words; an item the
  owner raises in the app, which is only warned about.
- **Only new items.** It is checked when an item is raised, never when one is read or edited: an item already
  on a board keeps working without them.

## The kind chip

Every item wears one chip that says what the OWNER does with it, in plain words. The words live in ONE place —
`AGENDA_KIND_LABELS` in `@ferretry/protocol` (`agenda-task.ts`, with `agendaKindLabel(item)` to read it) — and the
Inbox chip, the item header and the row's meta line read it; the app keeps only the tone. The open item's head says
its STAGE instead ([The item view](#the-item-view)), which is what it needs from the owner right now.

| Kind              | Chip     | The owner…                                      |
| ----------------- | -------- | ----------------------------------------------- |
| `reply`           | Question | answers in words                                |
| `choice`, `yesno` | Decision | picks an option                                 |
| `task`            | To do    | does the steps (with steps or without)          |
| `permission`      | Approve  | says yes or no to a request                     |
| `info`, a notice  | FYI      | reads it and says Got it                        |
| `review`          | Review   | reads the work and approves or asks for changes |
| `form`            | Fill in  | fills in the item's fields                      |
| `input`           | Type in  | types in what the task asks for                 |

A **gate item from before task asks** waiting for the owner to try the work wears **Test** (`TEST_KIND_LABEL`), and a plan waiting for a
go-ahead wears **Approve**, whatever kind the item was raised with. Peer-message kinds are another thing and keep their own words.

## The item view

**One item view everywhere** — the chat and the Inbox draw the same component (`AgendaItemView`). It
reads top to bottom in eight parts: the four that say what the item is and what it needs from the owner come first,
then the tabs — its live document ([Stage, the tabs, and the detail](#stage-the-tabs-and-the-detail)) — and
the log, the conversation and the activity, at the bottom. The order is `ITEM_VIEW_PARTS` in
`packages/pwa/src/lib/agenda-item-sections.ts`,
and a part the item does not carry is not drawn:

| #   | Part                                | What it holds                                                                                                                                                                                                                                                                                                                                                                                 |
| --- | ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Title, description, state and stage | the title row (ONE line, a marquee when too long; the quiet controls behind ⋯); on the line under it two small chips, the STATE chip (Needs you · Resting · waiting on Zoe · Resting · working · Snoozed until … · Done) and the STAGE chip (Explainer · Question · Plan to approve · Tracker · Test · Done); then the **description** — the item's summary (its ask, `subject`), drawn whole |
| 2   | Premise and context                 | the two tinted blocks; long is fine                                                                                                                                                                                                                                                                                                                                                           |
| 3   | Detailed context                    | `detail`, explained from zero — **folded**                                                                                                                                                                                                                                                                                                                                                    |
| 4   | Links                               | the links no sentence holds: name, address and meaning, always **open**                                                                                                                                                                                                                                                                                                                       |
| 5   | What I need from you                | the ask ([below](#what-i-need-from-you)), why the recommendation, the steps, the impact, then **every task ask with its own buttons** (test steps and Done / Not good, or OK to build); **marked out** (a heavier accent frame and a tint, the heading in the accent) while the item needs the owner                                                                                          |
| 6   | The live document (tabs)            | **Where we are now** first and open (the answer to the owner's question, decided so far, still open, then `whereWeAre`), **The full picture** (`body`; a review's Reasoning), then the ferret's own tabs — each drawn open and whole, Markdown with every part a chat draws                                                                                                                   |
| 7   | Conversation                        | the owner's and the ferret's words about the item, oldest first, each whole: the log, at the bottom — **folded**                                                                                                                                                                                                                                                                              |
| 8   | Activity                            | the grey lines — each stage entered, each edit with what it changed, where it rests or sleeps now — **folded**                                                                                                                                                                                                                                                                                |

- **The head says what it is, whole.** The description (`data-agenda-description`) is drawn on the item under the
  title, never behind ⓘ, so ⓘ holds only a host's quiet tools (the Inbox's Skip). A gate item from before task asks,
  which repeats nothing, keeps its summary behind ⓘ, and so does a machine notice drawn with its tasks, whose rows say
  its lines once. The ask in part 6 still leads with the same words when the item has no question of its own, on
  purpose: the head says what the item is, and part 6 — where a push lands — reads whole on its own.
- **The one thing that needs the owner stands out.** While the item is Needs you, part 6 is marked out
  (`data-agenda-needs-you`): a heavier accent frame, a tint and its heading in the accent — never a left rail, which the
  app draws nowhere, and never colour alone, since the head's "Needs you" chip says it in words. A form on a phone keeps
  no frame (three nested boxes would squeeze its fields), so there only the heading and the chip mark it. A resting,
  snoozed or settled item draws it quiet.
- **One menu for the quiet controls.** The head is ONE row: the title, how urgent it is, ‹ n/N ›, **⋯** and ✕. Everything
  the owner reaches for only now and then is behind ⋯ (`agenda-item-menu.tsx`), so on a 390px phone the premise starts
  in the top quarter of the screen: the version picker and **Changes**, **Snooze** (1 hour · 4 hours · Tomorrow 9:00 ·
  Custom…), **Not needed** (or the host's own quiet tools — the Inbox's Skip and Not needed — said
  once), and a gate item's or task notice's summary under "About this item". On a phone (under 768px) the menu is the
  app's bottom sheet; wider, it is a popover under ⋯. Esc, a tap outside and the sheet's swipe close it; every choice
  that does something closes it, and Esc never closes the item under it. Only what the item has is offered, and an item
  with nothing to put there draws no ⋯. The two chips sit small on the line under the title, and an earlier version on
  screen adds a third, **Showing v2**.
- **The tabs (&F923).** With more than one tab: wider than a phone, a real ARIA tablist that **wraps onto a second
  line** rather than scroll or cut a name (arrows, Home and End move); on a phone (under 768px) **the same tablist on
  one line, scrolling sideways** (&F946, the owner: _"make it such that the tabs are not drop-down, but horizontally
  tabs so ppl are aware there's tabs"_): an end that hides more tabs fades out with the next name cut, so the row
  always shows there is more, and the open tab is scrolled into the row (sideways only, never moving the page). No
  dropdown and no sheet. Only the open tab is in the page. A tab that changed **since this device last
  looked** carries a dot and the word "Changed" (never colour alone): when the machine keeps versions and this device
  saw an older one, that version is read and compared with the item now, so a tab edit stays marked when a later edit
  only touched the title; otherwise (no versions, never opened, or the newest already seen) the marks are what the
  item's last edit changed. Each tab ends with **Next: … ›**, so a reader at its bottom never
  scrolls back up to switch. When the ferret answered the owner's question, part 5 says **Answered: see Where we are
  now**, which opens the main tab and brings it into view, so the answer is never missed. One tab draws no tab row: the
  part is drawn under that tab's name.
- **Folded parts remember.** The detailed context, the conversation and the activity log
  start closed, each saying how much it holds ("2 entries", "4 messages"); opening one is remembered per
  item on that device (browser storage, read and written defensively — a private window simply starts closed again).
  So is the open tab (`fy.agenda.tab.v1:<item>`): the main tab is the default, and a remembered tab the item no
  longer has falls back to it.
- **No cut-offs.** Nothing in the open item is clamped or truncated: a long report, every reply and every line an
  edit changed are drawn whole, once opened. The title is ONE line in the head: a marquee when it is too long, and
  where motion is reduced it ends at a whole word with "…" and a tap shows all of it (`MarqueeTitle`), so the whole
  title is always one tap away. Rows in a list may still be one line.
- **The conversation** is read from the chat for an item that has no stored thread (`itemHistory`: the owner's words
  that name the item and the parts of the ferret's replies about it). The stored conversation
  feeds the same part from the item itself: the item's own tail when it is whole, else every
  entry read through `GET …/conversation`, in stored order. The item carries a bounded tail, so only the
  entries BEFORE the tail are read, once each, and the tail is drawn at once under one line, "Loading N earlier
  entries…". A reply that arrives reads only the entries the app does not hold yet, never the thread from the start.
  A read that fails says "N earlier entries could not be read" and tries again whenever the stored count of the thread changes (a short reply that fits in the tail counts); a thread
  longer than one read takes says "N earlier entries are not shown: this conversation is longer than one read takes".
  A partial thread is never drawn as a whole one, and the rebuilt thread is never swapped in for it. An owner entry is the owner's bubble (an `answer` keeps its form), a ferret
  entry is the ferret's, a daemon entry is drawn under "Ferretry", and an entry the ferret copied from the owner's chat
  (`fromChat`) carries a **from chat** tag.
- **The conversation looks like the chat (&F921).** It is drawn with the chat's own rows, never bespoke ones: the
  owner's words are the chat's bubble (`OwnMessageRow`) with its time and its receipt ticks at the foot, and the
  ferret's are the chat's agent text (`TranscriptTextRow`), its name small above and its time below. The time is the
  chat's clock (`14:02`, the full date and time on a tap), not an age. The ticks are the chat's marks and claim only
  what is known (`itemWordsReceipt`): a send the chat's ledger recorded is drawn exactly as the chat draws it; words
  that are a row of the ferret's transcript, are **read** (four ticks); words
  stored on the item are **answered** (three accent ticks) once the ferret spoke after them, and **on the machine**
  (two ticks) until then. A chat reply the daemon stored on the item is stored once the queue accepts it, still
  queued, so its `fromChat` mark is no proof of reading. A stored entry records no delivery, so the item never claims
  more than that.
- **Task asks live inside the item.** A task ready to test or approve is answered in part 6, with its own buttons,
  never as an item of its own. Today a task ask arrives as the thread's `gateAttached`; the part is drawn over a
  list, so a machine that carries several (`cardAsks`, `agenda.card-asks.1`) fills it unchanged. The item's own
  one-row answer is the sticky dock at the view's foot, in reach however long the item runs — until task asks
  share the view: then it sits inline right under the item's own ask, headed **Your answer for this item**, and
  every task ask has its own heading (**Task &F12: your answer for the task**, then a line saying where the task stands), so two button sets are
  never docked beside each other and never mistaken for one another. A task ask keeps its own buttons whatever the
  item asks itself: a thread of numbered questions, steps or a form still draws the task's **OK to build** or
  **Done / Not good** (`attachedGateView` leaves the thread's own answer shape behind), and an item answered in words
  gets no "Your answer for this item" heading over nothing. A task ask carries the task's **How to test**,
  read from the board the app already loads (`howToTestFor`), above its Done / Not good.
- **A reply that already says yes is offered as the task's answer (&B155).** The owner who answers an item holding a
  task ask in words ("build", "ok to build!") has not pressed the task's button, so the task stays where it is and the
  ferret may not press it for them. When the owner's words are the LAST thing on the item and plainly approve, the task
  ask says "You replied “build”. Use it as your answer for the task?" beside its forward button (OK to build, Done),
  one tap away (`replyApproval`). It is only offered, never applied, and only conservatively: ONE open task ask
  (counted in `cardAsks`, never the one-ask `gateAttached` mirror, so an item from a daemon that keeps none offers
  nothing), one forward option, words written AFTER that ask was raised, and a short approval (yes, ok, go ahead,
  lgtm, ship it…; build words only for OK to build, "works" or "tested" only for Done) or the button's own label. The
  item's own reference the composer puts in front ("^A304 ok to build!") is set aside, and only that one. Nothing
  longer is read, and a ferret reply after the words withdraws the offer.
- **Opened at its ask.** A Needs-you push, and any link that names the item (`?agenda=A5`), open the view scrolled to
  part 6, "What I need from you", with it focused. Each tap is a new request, so an item already at its ask is brought to it again. An item
  the owner opens themselves, or one paged to from the one a push opened, starts at its top.
- **The version slot is in the ⋯ menu** (`data-agenda-version-slot`): the version picker and the diff control. Beside the diff
  control the picker counts the item's EDITS ("Edit 2 of 3"), because the diff's own numbers (v1, v2…) are the stored
  versions, which count more than the edits do; a machine with no stored versions keeps "v2 of 3". Picking a version
  closes the menu and redraws the item as it read then, with "Showing v2" among the chips and the way back to the latest.
- **Changes (the diff).** With two or more versions on a machine that keeps them, the slot gains a **Changes** button.
  It closes the menu and opens a panel under the head (the menu's button then says **Hide changes**) that compares "since you last looked" by default (this device's last-seen mark
  against the newest version) and lets the owner pick any two versions from **From** and **To**. Each changed section
  shows what changed, coarse to fine: equal lines stay; the lines between them are paired in order by how alike they
  are; inside a pair the same is done sentence by sentence, then word by word, with a short kept word between two
  changes ("the", "of") folded into them so one edit is not confetti. A pair that shares fewer than half of its words
  (`REWRITE_SIMILARITY`) is a REWRITE: the old block is struck through whole and the new block added whole, never
  woven word by word, while a small edit stays a word diff. A long text with a small edit stays word-level too: equal
  lines (and sentences) at both ends are kept first, and when the lines between are still too many to pair at once, the
  lines that stayed equal anchor the rest, and only the gaps between anchors are paired, each under its own cap of
  2,500 line pairs. The anchoring has no size limit: a middle small enough is matched exactly, and a larger one is
  anchored in linear time on the lines (or sentences, or words) that occur once on each side, then each gap between
  anchors is matched the same way, so two one-word edits at the two ends of a 3,000-line report, or of a 3,000-sentence
  paragraph, stay two small edits. Only a gap larger than the pairing cap with nothing equal in it (about fifty lines
  changed against fifty others) is shown as the old lines out and the new lines in. The work is bounded so a large
  rewrite never freezes the page: one comparison has a budget of about twelve million word pairs to score how alike
  lines are and to match words exactly, and once it is spent, likeness is a cheap bag-of-words count and the matching
  uses anchors only, so fifty lines of 500 words each, all rewritten, come back in well under a second. A long
  unchanged stretch inside a changed section is cut to the three lines beside each change with one line saying
  "… 240 unchanged lines …". Additions are underlined, removals struck through, with a
  status word (New, Changed, Removed) and +N/−N counts and a legend, so the diff is never read by colour alone. The
  sections compared are, first, the tabs — the live document, the thing that is versioned — in tab order: where we
  are now, the answer to the owner's question, what is decided and still open, the full picture, then each of the
  ferret's own tabs matched **by id** (a rename reads "Open risks (was Risks)", a new tab New, a removed one Removed)
  and a one-line **Tab order** when the tabs both versions have moved. Each changed section that is a tab (or a part of
  the main tab) offers **Open tab ›**, which switches the tabs to it and brings them into view; then the title, the type, the question, the
  premise, the context, the detail, the terms, the references, the ask, a multi-decision ask's questions, each
  option's explanation, a form's fields, the recommendation, the impact, the urgency, the steps, the tasks,
  why it matters and how to resolve it, so a changed type (Question to Plan to Tracker) or a replaced form is never "Nothing
  changed". Sections that did not change fold
  under one line. Opening an item writes the seen mark (`PUT …/seen`) for its newest version, after the baseline is
  read, so "since you last looked" is the previous visit. A machine without the version routes shows no control.
- **The terms table** shows a link's own `meaning` (`agenda.link-meaning.1`), else its label.

## What I need from you

**Every item has one answer shape, and it says it in one place.** In the item view's sixth part, right after where we
are now ([The item view](#the-item-view)), every open item draws a segment headed **What I need
from you**. It holds exactly the ask and
ends with one plain instruction, so the owner always knows what to do. The ask itself is a short **bold line at body size** — never heading-sized, however long it is; a long ask wraps
and the item stays the item:

| Kind                                | The segment shows                                 | The buttons                                                         |
| ----------------------------------- | ------------------------------------------------- | ------------------------------------------------------------------- |
| `choice`                            | ONE question, then each option with what it means | the options (three on the row), recommended tagged                  |
| `yesno`                             | one yes-or-no question                            | No · Yes (always: No ←, Yes →)                                      |
| `permission`                        | what is being approved, and its effect            | Approve · Deny                                                      |
| `review`                            | what to review                                    | Approve · Request changes                                           |
| `reply`, one question               | the question                                      | none: "Type your answer below."                                     |
| `reply`, several questions or a mix | a numbered list of each answer wanted             | none: "Reply with your answers below, numbered. Skip any you like." |
| `form`                              | numbered fields, each answered where it is asked  | none: the item's fields, the reply box, one Send                    |
| `todo`                              | the steps, numbered, each ticked                  | Mark as done                                                        |
| `info`, and a notice                | the message                                       | Got it (quiet: a bare Got it does not wake the ferret)              |

- **A button says its option's short label** ("No", "Only blockers"): never its description, never a bare letter.
  Markdown in a label is read as plain words. A label longer than 24 characters (20 on a row of three) is cut at a
  word, and the answer sent is still the whole label. A row of three counts every button drawn on it, so two answers
  beside "Done · closes" are a row of three. On a phone, a row of three gives each button a third of the width: a
  label that does not fit wraps onto a second line, between words, and the buttons grow taller to hold it; the row
  never grows wider than the screen, so only a single word wider than its whole button is split. The arrow keys'
  hints and `fy agenda list` say the same words, through one function. The options list may name long options by
  letter; the buttons never do.
- **Options are only for a choice; steps only for a to-do.** Several questions, or a question mixed with anything
  else, are a form with one field each: never option buttons. The owner answers them in one reply, by
  number, and may skip any (&F922). When the questions are a ferret's own question form (a harness prompt), the
  daemon reads a plain numbered reply (`1. EU`, then `3. yes`; a number with nothing, `skip` or `skipped` after it
  counts as skipped) as well as the board's own `1. <question>` then `→ <answer>` shape, and fills a skipped question in the
  form with `skipped`, so the whole form still goes in one go. It reads nothing from prose: a reply that does not
  start with a number, or whose numbers do not rise within the questions, is refused and the item is raised again.
- **Request changes** is a button, never a swipe: it sends what the composer holds as the change asked for, or puts
  the owner in the composer when it is empty. Where no composer is at hand (the Sessions page's compact item), the
  item says to type the changes in the message box instead.
- **Swipes are the visible buttons only.** An item answered in words swipes nowhere except ↓ Skip.
- **It holds where an item is written.** An item's file has one `type`, and the schema takes only what that type has: options for a choice,
  fields for a form, steps for a to-do. The daemon's and the
  Warden's own raises keep their fixed shapes, and a notice and a confirmation have theirs.
- **An item already on the board reads in its shape too**, from its stored fields (`agendaShape`): an old item with
  several questions loses its per-question pickers (any options it had are said in words), an old to-do keeps only
  Mark as done (and a Skip its ferret added), and an old choice that also had steps is a mix, answered in words.
- **One source of truth.** The shapes are `ItemCreateSchema` (`packages/core/asks/contract/v2`), and `fy agenda guide` shows one of each.

### Forms

A **form** is several structured answers at once. Its `fields` are an ordered list, one per question:

| Field type                             | Drawn as                               | Answer                       |
| -------------------------------------- | -------------------------------------- | ---------------------------- |
| `one` (options `Label: meaning`, 2–12) | radio buttons, each with what it means | the chosen label             |
| `many` (options as above)              | checkboxes                             | the chosen labels            |
| `yesno`                                | a No \| Yes segment                    | `Yes` or `No`                |
| `text`                                 | "Type it below."                       | whatever the reply box holds |

In an item's file a field is `{id, type, label, options: [{label, description}]}`. An id begins with a letter and is unique in the form; a pick-one or
pick-many needs 2–12 options, a text field none. An older form may hold a recommended value and a short name for a field (`Region~Which region?` →
"1. Region: EU"); both still read.

- **One Send.** The item's fields and the reply box are one answer. Send combines them — "1. Region: EU · 2. Alerts: Page, Mail · 3. Restart: Yes · 4. <typed text>" — and delivers that to the ferret as the answer to the item. A form that has no `text`
  field sends the typed words as a note instead.
- **No secrets.** There is no secret field kind and a form answer is plain text on the item, so a password, token or code is never asked here: it goes through an input request ([input-requests.md](input-requests.md)), which the agent never reads.
- **Recorded by field id.** The answer is stored on the item as `{ kind: "form", answers: [{ id, picked }] }` (a pick-many's
  picked is a list), so the ferret reads `fy agenda show <id> --json` instead of parsing prose.
- **Every field is optional (&F922).** The owner may answer any subset: Send goes through at once, nothing is asked
  about first, and what was skipped reads `(skipped)` in the one numbered answer the ferret receives. Words with nothing
  picked still go, as a plain reply to the form's ask (`{ kind: "open-question" }`), so a form answer
  always names at least one field and every older app and daemon still reads it. Only nothing picked
  and nothing typed is not sent. A field's `required` (and the CLI's trailing `optional` segment) is still accepted so
  older raises parse, and changes nothing the app enforces or shows. A recommended pick can be taken back: tap the
  picked Yes/No half again, or **Clear** on a pick-one field.
- **No swipes** except ↓ Skip. Recommended values start picked and carry a "Recommended" tag; what is picked is the
  filled row (or the filled Yes/No half, with a check), so a recommendation never reads as a pick.
- **What is answered is counted.** No field says it needs an answer; a foot pinned to the bottom
  of the open item counts the fields answered on the item ("2 of 3 answered") above how to send, so neither hides under
  the composer. Once the answer has gone, the Inbox's undo toast and the chat's "Sent to …" line name what was picked
  ("Region: US · Alerts: Page, Mail").
- **In the chat** the item's view is the Inbox's: the same fields, the same picks (one key per item, so a pick made in
  one place is there in the other), and the chat's reply box is the form's one Send. The view stays open until the
  answer lands, so a refusal is read on the item. Only a form nothing can answer from here (settled, or a chat without
  an agenda client) is drawn read-only, with "Open this in the Inbox to fill it in, or answer in the reply box, numbered."
- **Stored `ask` is still `open-question`**, so an app that predates forms still reads the item as an open-question reply item;
  `kind: form` is what makes a current app draw the fields.

## Clearing the agent ferrets' backlog

Agent ferrets (sessions with `mode: auto`, but for one a person started: its items are the owner's to answer) can leave a long backlog
the owner never meant to read. One owner action dismisses every open item on their boards.

- **Route:** `POST /v1/agenda/clear-agents` → `{ cleared, sessions }`. `{ "dryRun": true }` returns the same counts
  and dismisses nothing; the app and the CLI use it for the confirm. Offered as `agenda.clear-agents.1`.
- **Owner only.** An agent credential is refused with 403. Each item is dismissed through `AgendaService` as the
  human, with the note `cleared: agent-ferret backlog`. Only the open items of agent sessions are touched;
  interactive sessions' items, and items already resolved, are left alone.
- **CLI:** `fy agenda clear --agents [--yes]` shows the count and asks to confirm unless `--yes`. It is refused
  when `FY_SESSION_ID` is set — a ferret never clears for the owner.
- **App:** in the Inbox, choose **Agents** in the kind filter (All / Interactive / Agents) and press **Clear all
  from agent ferrets**. The confirm counts each machine with a dry run, then clears on every machine that offers
  the feature; a machine without it is listed as "needs an update", and one that did not answer as "could not be
  reached". The machines are those the Inbox shows rows from.

## Closing the items of a ferret that a person stops

A person who stops a ferret (its Actions menu, a list row's menu, the Stop beside its state) is asked in **one window**. With open items it
says "Willow has 3 open agenda items. Close them as not needed too?" with **Stop and close them**, **Stop only** and **Cancel**; with none it
asks only about the stop. A ferret that died, one that another ferret stopped and `fy stop` ask nothing and close nothing.

- Ferrets draws the window (`stop-ferret.tsx`) and offers the app hook `ferrets.open-items`; the Agenda provides it (`count`, `closeAll`, `putAside`).
- **The window goes at the press.** A stop takes some seconds, and it runs behind: the page's own line says "Willow is being stopped.", then what came of
  it. With **Stop and close them** the items leave every list and number of this device at the same moment (`put-aside.ts`, by the rule the machine closes
  by), though the machine still has them. When the stop or the closing is refused the line says so and the lists are read again: what is open then is what
  the machine says. A second press while it runs asks nothing. A page that is closed in those seconds has stopped the ferret, and its items stay open.
- **A lost answer is not a refusal** (`lost-stop.ts`): when the connection goes away meanwhile, the ferret is looked at for as long as a stop can take. Seen
  stopped, its items are closed as if the answer had come; else the line says that it may still be running.
- **Route:** `POST /v1/agenda/clear-agents` with `{ "ferret": "<id>" }` (and `dryRun`): that one ferret's open items, whatever its mode. A
  Request, a topic and a task's own ask (the approval of a plan) are neither counted nor closed. Owner only.
- The ferret is stopped **first**, its items are closed after, each as **dismissed**: a question that would give a right is only closed, never
  answered. The ferret reads of it only when somebody starts it again. A closing that fails after the stop is said on the page.
- An older computer refuses the field; a number that cannot be read within 3 seconds counts as none, so the stop is never held up.

## In the Inbox

The Inbox lists every item waiting on the owner, from every paired machine, grouped by ferret. Each group — and
each open item — says **who and what**, never the callsign alone: the ferret, what it works on (its task's name and
its task, `&F12`), and the machine. A row whose item is about a different task than its ferret's says that task too.

- **Opening an item shows the chat's own item view** — the same component (`AgendaItemView`), so Markdown, the
  options, the quick replies, the terms and the history read exactly as in the chat — with that ferret's **real
  composer** under it. A message typed there goes to the ferret's chat about the item (`^A5 …`, delivered as
  `[re ^A5 …]`), the chat's own path; a quick reply carries what is typed as its note. "Open chat" goes to the
  conversation at the item, and so does a modified click on a row.
- **Each item has its own draft.** The composer under an item is **not** the chat's composer: its unsent text is a
  synced draft of its own, keyed by machine + conversation + **slot** — the slot is `chat` (the chat box, exactly
  today's draft) or the item's id (`A5`). Typing in an item never shows in the ferret's chat, typing in the chat never
  shows in an item, and two items of one ferret hold two drafts, each in step across the owner's devices (route
  `…/shared-draft?item=A5`, advertised as the daemon feature `shared-draft.slots.1`; a daemon without it gives the
  item a local-only draft, never the chat's). Sending from an item empties **that item's** draft only, and the quick
  replies take their note from it. When an item closes (any `addressed` change) its draft is deleted; a replied
  (parked) item keeps what is still typed. A conversation holds at most 100 item drafts.

- **A reply moves the Inbox on at once.** When a message typed in an open item's composer is accepted by the machine
  (the send resolved: queued, delivered or revived), the item is marked **replied here, at once** — an overlay on what
  the boards say (`lib/agenda-replied.ts`), the same fact the daemon records as `parked: { reason: 'replied' }` a board
  read later. It leaves Stopped on you, Needs you, Answer quickly and the badge, appears under Replied, and the deck
  deals the next item (past the last one, the end item). A failed send changes nothing: the item stays and the box keeps
  its words and shows the error. A form item's Send is an answer, not a reply, and a notice is not parked by a reply, so
  neither moves. The chat's own composer keeps today's behaviour: the daemon parks the item, with no toast.
  - **The overlay never outlives the boards.** It drops when a board read shows the item parked or gone, or open under a
    new ask (`waitingSince` moved: the ferret brought it back — its new ask wins), and at the latest after 30 s.
  - **Toast: "Moved to Replied · Undo"**, the answer toast's look and five-second window; a polite status
    (`role="status"`) for screen readers. It sits in its own row **between the open
    item and the composer** (on a phone and on a wide screen alike), so it never covers the input, the send button or the
    keys hint; where no composer row is drawn (the end of the run, a to-test step) it floats at the bottom as the answer
    toast does.
  - **Undo** brings the item back at once (the owner `unsnooze`, "Back to my list"), opens it, and puts the words back
    in **that item's** composer — once, and only when the ferret has not read the message: the message is taken out of
    the session queue by the route the chat uses to cancel a waiting message (`DELETE /v1/ferrets/:ferretId/queue/:messageId`;
    a message still on this device is cancelled in the outbox). If the ferret already took it (the transport delivered
    it at once, or the queue answers 409/404) Undo only brings the item back and says so: "Back on your list — Zoe
    already read your reply." (words are never duplicated). If the queue cannot be reached the item still comes back
    and the toast says the reply may still reach the ferret. The words are put back before the item is asked back, so a
    failed unsnooze loses nothing.
  - **Keys and focus.** The wide-screen run keys keep working after an advance. When focus was in the composer that went,
    it lands on the next item's frame — never on a removed node; reduced motion drops the fly-off as everywhere.
- **Answer quickly is a deck**, for Inbox and for Requests alike (it is version 4's "Answer quickly" again, with the name back, and replaces its
  compass; the older rule that every item swipes in place is gone). The **Answer quickly** button stands in the one line of the Inbox's head and
  is hidden when nothing is open. It opens the deck over the place: the place's heading and tabs give way to it, ONE item at a
  time, "3/12" in the item's head, whose X goes back to the list. It adds no route, view, event or schema: the deck is only app code over the same asks.
  - **Each item is shown as its own ask page**: same parts, same buttons, same real message box (Background folded). The deck draws no
    second ask, no frame and no head of its own: "3/12" (and Skip, where it is a button) stand in the item's one head line, beside the clock, "…" and X.
    The item scrolls between that line and the message box, which are always in sight; on a phone both are one line high. Every option is the same size, one under the other, the pick only a small badge.
  - **Order**: in the Inbox most urgent first, then the one waiting longest; Requests are one queue, the oldest first. The list is taken once when the
    deck opens, from the rows of the SAME place and filter; an item answered, put off or closed elsewhere drops out, one raised since
    waits for the end of the deck, which offers it.
  - **The end of the deck** (`features/deck/deck-end.ts`, `deck-end.tsx`, `use-deck-lap.ts`) says what is open and never says "empty" while one waits.
    It is one block a little above the middle: the heading, what else is true, what the last act did with its way back ("Answered: Monday", **Back to it**), and the
    presses. No X stands beside it: **Back to Inbox** is the way out, and Escape.
    SKIPPED left: "You skipped 3. Look at them again?" with one filled button, **Review skipped**, which starts the deck anew with those alone in the
    order they were shown (swipes and keys work there too), and a quiet **Later** that closes. A skip in the review asks the same question again;
    a pass never starts by itself. Nothing skipped: "Your inbox is empty." and the way back, unless something is put off (below) or open elsewhere, then "All sorted." and
    a line: items that are open in the list now and were not skipped in this pass are named as new ("2 new items came in while you sorted.") with
    **Sort the new ones** (quiet when Review skipped is also there; filled when it is alone). That covers items raised since, and an item answered or put off
    here that the list dropped and holds again (a Later fell due, something reopened it); an item only on its way out of the list is not counted.
    Typed values stay in the list and are named. An item under Later is not open, but the inbox is not "empty" either, whenever it was put there: the end says "3 are put off. The next comes back at 4:00 PM today."
    with **Show them**, which opens the list under Later; the Inbox says the same line under "All done". An Undo takes it back.
    A refused answer comes again at the end of the pass, before the question.
  - **A swipe never answers.** Touch only (the gesture's `pointerType`, never the width: a mouse uses the buttons). **Left is Skip**:
    nothing is sent, the item stays open, the next item. **Right is Later**: the page's own snooze, sent at once, to tomorrow 9:00 in the
    device's own time zone; the bar then says "Back at 9:00 AM tomorrow · Change · Undo" until the next act. Change offers 1 hour, 4 hours,
    Tomorrow 9 AM and the device's own date and time; Undo brings the item back (an unsnooze). The item leaves as soon as the Later is on this
    device; a refused one comes again at the end of the deck, with the reason. Undo and Change wait for the machine. On a wide screen ← and → do the same,
    read on the deck's own surface: not a repeat, not in a field, not under a menu or dialog. Up and down only scroll. The item
    moves with the finger, and a small pill in the middle of the side it leaves free says what letting go does: an icon and one word, Skip or Later.
    The pill grows with the finger and fills once letting go counts. A swipe works on EVERY item (an approval, a form too):
    it sends no answer. Where the machine takes no Later (a notice, an agenda round that is not a choice or a got-it) the right
    swipe shows no pill, springs back and says "Only Skip here". A drag never starts on a button or a field and never takes the page's own
    scrolling; an item rewritten while the finger was down is not put off and says "This changed. Look again.". Words in the message box
    stay there for Skip and Later (the page keeps drafts on this device); they never travel with a Later.
  - **An answer is only pressed**, on the page, and goes out at once through the page's own path. The item
    leaves on the press, the bar says "Answered: <the answer>" and the next item comes. Words sent from the message box move on in the same way. Refused: the deck says so, and the item comes
    again at the end with the reason and the owner's words. The page's own Skip is the same Skip as left; "Not needed" closes at the press, and its Undo brings the item again at the end.
  - **What a swipe does** comes from one small object (`features/deck/deck-actions.ts`: left, right, the default time), so a setting
    can replace it later. The times are one pure function each (`later-times.ts`).
  - **Reduced motion** (the system's or Settings › Appearance › Motion) keeps the item still and shows the pill over the middle of it.
    Focus lands on the next item. Escape on the end of the deck goes back to the list. The item's X goes back to the list: nothing waits in the deck.

- **A machine whose boards could not be read says so on its own line, and why** — "Couldn't read 3 items on Office
  EC2 — the machine hit an error. Trying again." The reason is the last failed read's: `the machine hit an error` (a
  5xx), `the machine is busy` (429), `refused` (401/403), `not found` (404), `unexpected answer` (another 4xx, or a board the app cannot read),
  `timed out` or `no answer`. Boards on one machine that failed differently list each reason, the one covering the
  most items first. A read that only ended (the machine was paired again meanwhile) adds none.

### The roll-up: every conversation, and a count that is the list

The Inbox lists **Open, Snoozed and Replied for every conversation**, not the most recent ones, and a count it shows
(each filter's badge and the page's header) is **the length of the rows listed under it** — the rows the machine,
Ferrets and Find filters keep, never a total taken before they applied.

- **`GET /v1/agenda/open`** answers every session's open AND parked
  (snoozed, replied) items on the machine: `{ sessions: [{ sessionId, items }], next? }`, in session-id order, paged
  with `?after=<next>&limit=` (default 200 items, at most 500; a conversation is never split across pages and one with
  nothing on its board is left out). A group holds at most 20 items, so a conversation with more comes as several groups with the same
  `sessionId`, one behind the other: a reader joins them, and none of its items is left out without a word. It is read from the boards the agenda service already holds — no new store.
- **Who may read it**: the same grants as one conversation's board (`operator`, no capability, gated by who asks —
  [grants.md](grants.md)) with one narrowing: `caller: 'person'`. A board read names one session; this names every
  session and item on the machine, which a ferret has no use for, so a ferret credential gets 403. `noStore`, as a board is.
- **The Inbox reads it** for every machine. It reads
  every page on mount and when the owner opens Snoozed, Replied or Resolved, and keeps the last good read if a later one
  fails. A board this device already holds is newer than the roll-up and wins for its conversation. The list says so ("From your 30 most recent
  conversations") only while some machine is not read to the end. Resolved stays windowed to those
  30 conversations on every machine, and its footer says so.
- **Rows name the owner's thread.** A sub-ferret is named for a piece of work ("Revive Button Flaky") or a callsign
  ("Vena"); the owner talks to the thread that started it. Every Inbox row — an agenda item, a parked item, a resolved
  record and a task to test — names the **root of the conversation's lineage**, found client-side by walking
  `SessionConfig.parent` through the session list the app already holds (a parent that is gone ends the walk at the
  topmost session that is held; a loop ends where it repeats). Find also matches the sub-ferret's own words.

### Task asks in the Inbox

Today's app draws a task ask from its mirror, `gateAttached`, as the agenda's second answer row (`attachedGateView`):
the same labels and directions as below, naming the task by its title, tap only, and every answer sent with `gate: true`.
What follows is how it draws a task at a gate. A **gate item** (read from a daemon older than task asks) is a board task
waiting on the owner at a gate, raised as an ordinary Inbox item (never for a sub-task: the owner tests its parent, and a sub-task [closes itself](board.md#sub-tasks-close-themselves) instead of waiting in a verify lane) (`item.gate`: the task, its lane and what each option does):
the owner meets one stream, not a question list and a separate to-test list. It is
the item's ONE head row (the title, ‹ n/N ›, ⋯, ✕ — `CardHead`; its summary, Snooze and Skip behind ⋯) under ONE quiet meta line: **what it is** — the **Test** chip
(a task in a verify lane; its ask reads "Try it: …") or the **Approve** chip (a plan awaiting approval; its ask reads "OK to build?") — the project, the ferret and "Open chat ›". It repeats
nothing: no summary line, no chip, no restated ask. Its body is the task's _How to test_ as numbered tick-steps, and its
options are the gate's own, laid out as every choice is (the first ←, the second ↑, the third →) and then MIRRORED left/right for a gate, so the forward option is always on the right.

- **→** is the forward option (Done, OK to build, Yes), the same as the to-test rows; **←** is **Not good**, which reopens the task with an agenda item; **↓** is Skip. The buttons read Not good (left) · Done (right).
- **Not good needs words.** Pressing it (or ←) answers nothing yet: the "why" box opens where the answer row was, and
  Send back stays disabled until something is written. The words go as the answer's note. Cancel (or Esc) changes nothing.
  The box is the chat's own composer — the same field, mic, Enter to send and Shift+Enter for a new line — with the same
  inset as the task above it, so it is exactly as wide. It is the one send-back box ([board.md](board.md#done-and-not-good)).
- On a **one-option gate** the left answer is **Not yet** — not one of `gate.options`: the task stays where it is, and words
  are welcome but not required.
- Answering is a plain choice, `{ kind: 'multiple-choice', choice: <label> }`, held in the undo window like any answer. A
  refusal (the task moved on, or the gate was not reached) shows beside the buttons, as for every answer.
- **Question items keep their sticky options and composer exactly as they were.**

**The app ships before the daemon.** A machine that advertises `board.gate-items.1` sends gate items, and the
Inbox then drops the _synthesized_ to-test rows those items replace. A machine that advertises `agenda.card-asks.1` sends the
task's ask on the task's own agenda instead, and the Inbox keeps no to-test row for that machine at all (next paragraph).
Either way the owner answers through their authority and the task moves once; the other path is withdrawn. A machine that
advertises neither keeps today's rows.

**The Inbox has no To test list on a task-asks machine.** Once a machine advertises `agenda.card-asks.1` its tasks leave the Inbox's To test section, the Answer-quickly run step and the snoozed to-test rows, and out of the Inbox's count: the task's ask is an item on an agenda, and that is the one place the owner meets it. The check is per machine (`AgendaWireDirectory.cardAsksOf`), so a machine that does not advertise it keeps every row it has today, and no task waiting on the owner is lost while machines are on different versions. A person-asked
task in a gate lane **with no open gate item** keeps its to-test row even on a machine that advertises gates but not task asks, so no task
waiting on the owner is ever lost between the two lists.

**Not good takes pictures and files.** The resolve request carries optional `attachments: { from, ids }` — the same shape as
the board's move back (`docs/board.md`) — and only on the answer to a gate item. The app uploads each file to the **item's own
session** (`from` is that session; the daemon refuses any other), then names the ids with the answer. The daemon carries
them to the task's ferret (its assignee, else its owner ferret) **before the board is touched**, so a file that cannot be
carried leaves the task where it is and the item open, saying so; it then reopens the task with `{ from: <that ferret>, ids }`,
and the ferret reads them as it does on the Board. Only a Not good takes files: "Not yet" and the forward option are
refused with them, and the Inbox draws no "+" on "Not yet". A resolve with files on anything that is not a gate item is
refused `400 invalid` rather than dropping them. Repeating an answer the owner already gave (a lost response replayed, or the same request twice at once) answers success with the item unchanged and the task moved and the ferret told **once**, but only when the repeat is the SAME answer: the same choice, the same words (spacing aside) and the same files (`from` and ids). The same choice with other words or other files is a stale tab, refused `409 gate_moved_on` ("was already answered, differently: nothing was sent") rather than a success that drops them, and a repeat is still held to a first answer's rules (the owner, the grant, words for a Not good, files from this session). The full answer is kept with the answered item, so an exact repeat succeeds even after a restart. A repeat from anyone else is not a replay. A daemon reports `agenda.gate.attachments.1` on `GET /v1/health` when it
takes them; the app draws the "+" only there, and an older machine keeps Not good as words alone.

### The side panel's Agenda tab

The info panel (the phone's sheet and the desktop's right panel) has an **Agenda** tab after Overview. It shows the
ferret's **lineage** — its agenda home is the lineage root ([The agenda home](#the-agenda-home)), where its sub-ferrets'
items live, so a lead's panel shows its sub-ferrets' items too — in four filters:

| Filter        | Rows                                          | Order                                                                       |
| ------------- | --------------------------------------------- | --------------------------------------------------------------------------- |
| **Needs you** | items waiting on the owner (`needsYouQueue`)  | blockers first, then by when each started needing the owner; each item once |
| **Resting**   | items resting, not snoozed (`restingQueue`)   | waiting on the ferret first, then the ferret working                        |
| **Snoozed**   | items snoozed (`restingQueue`'s snoozed tail) | by wake time                                                                |
| **Resolved**  | items that were answered or closed            | newest first                                                                |

Each filter's count **is the length of its row list** — read off the list, never computed beside it. A plain
notification is read, never answered, so it is on none of the four. A row shows the title, a **state chip** (Needs you ·
Resting · waiting on <ferret> · Resting · working · Snoozed until <time> · Done), a **stage chip** (Explainer, Question,
Plan to approve, Tracker, Test; a resolved row shows the last stage it had) and its age. Opening a row opens
`AgendaItemView`, the same view the Inbox and the chat show. The tab is the pure model `agendaTabModel`
(`lib/agenda-tab.ts`), drawn by `features/agenda/agenda-tab.tsx`.

**Overview** keeps one line — "2 need you · 1 resting · 0 snoozed · 5 resolved" — with an **Open Agenda** button into the
tab, so the two cannot disagree. The tab is hidden while the agenda has nothing on it and agenda mode is off.

The task panel has no Items view: the Tasks tab is **Board**, **List** or **Table** (List by default). A task's ask is an item on an
agenda, so it appears here and in the Inbox, and a task ask swipes as an item's answer does (**→ Done**, **← Not good**,
**↓ Skip**) wherever its ask is drawn.

## One answer, once

A person's answer reaches the daemon over a link that can lose the reply, so the same answer may arrive twice: a phone
resends what it never heard back about. "The first answer wins" (above, [States](#states)) only holds while the answer is
with the ferret, and lifts the moment the ferret replies, so on its own a late resend would be applied a second time. The
request id closes that. It is the **kernel's** rule for every mutating route (CORE-6b), not a feature of the agenda: the agenda
only declares which of its routes are exactly-once and which read tells you what happened.

**The header.** Every call to `POST /v1/ferrets/:ferretId/agenda`, `POST /v1/machine/agenda` and
`POST /v1/ferrets/:ferretId/agenda/replies` (Send now) carries `x-fy-request-id`: one id per logical call, the same id on every
resend of it (1 to 128 letters, digits and `_ . : -`). It is required of **every caller and every action** — a person's
`resolve`, a ferret's `answer`, the owner's `snooze` — because an optional id is a silent hole. There is no fallback for a client that
does not send it: the call is `400` `missing_request_id`, a refusal that applied nothing and keeps no receipt.

| Request                                                            | Answer                                                                                             |
| ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------- |
| a call with no id                                                  | `400` `missing_request_id`, nothing applied, no receipt                                            |
| an id this caller has not used on this route                       | applied; a receipt written **before** the effect and finished after it                             |
| the same id, same caller, same bytes, answered                     | the first answer again, with `x-fy-replayed: true` (and `"replayed": true` in a JSON object body)  |
| the same, but the first success was too big to keep (over 200 KiB) | `200`, `x-fy-replayed: true`, `x-fy-reconcile` naming the read; the body says so — never "unknown" |
| the same id while the first attempt is still running               | waits for it up to the route deadline, then `409` `in_flight`: send the SAME id again              |
| the same id after a restart found the first attempt unfinished     | `409` `outcome_unknown`: it is never run again; read the route's `reconcile`, never send a new id  |
| the same id with other bytes, path or query                        | `422` `request_id_reused`; one fixed sentence, nothing of the first                                |
| a refusal (any 4xx: `ask_changed`, not found, …)                   | the refusal as before; it is never kept, so the same id may be sent again once the cause is fixed  |
| another caller using the same id                                   | its own request: a different key, so it neither reads nor blocks the first caller's receipt        |
| a call while the receipt file cannot be used                       | `503` `receipts_unavailable`, nothing applied; the sentence names the file and the remedy (below)  |

**The reconcile read.** `409 outcome_unknown` means the first attempt may have happened and nobody can say what it answered. The
route's declared `reconcile` read is the agenda itself (`GET /v1/ferrets/:ferretId/agenda`, `GET /v1/machine/agenda`), and the
`409` names it (`reconcile` in the body and `x-fy-reconcile`). Every client reads it and shows it, and settles the answer as "may
have applied — here is the board": the app's outbox, `fy`, the connector and Pulls' compose all do, and none sends a new id. `409
in_flight` is the retry of an answer whose first attempt is still running: the client waits and sends the same id again; it is
never shown as a refusal.

**The fingerprint** is the SHA-256 of the method, the concrete path, the query and the **raw body bytes**. The body is never
parsed or re-spelled, so a body as big as the wire allows costs the main thread a hash and nothing else (31 MB: 45 ms, M). A
client's resend is the same bytes, so another spelling of the same JSON is a different request (`422`).

**The receipt** is one `requests` row in the kernel's own worker database, `state/kernel/receipts.db` (created `0600`, on its own
thread, so a receipt costs the main thread a posted message and never a synchronous sqlite call). The row is the key (caller, route,
request id), the fingerprint, the state (`in-flight`, `done`, `unkept`, `unknown`) and, for `done`, the answer exactly as it was
given, up to 200 KiB. It holds no request body, only its hash. The caller is the authenticated credential (never a header): the
host's admin token is ONE identity (`fy` and the app are the same host), a paired device is its holder, a connector is its grant, a
ferret is its id; the relay, a direct link and WebRTC give the same device the same key, so a retry on another carrier is a replay.
The agenda's routes are `via: 'kernel'` (their data is not in a worker store); the whole model, the `via: 'store'` kind and the
rule for a refusal are [docs/exactly-once.md](exactly-once.md).

**How long, and how much.** The window is **168 hours for a person** (the host and a paired device: the phone's outbox retries
after days offline) and **24 hours for every other caller** (a ferret, the warden, a connector). It is wall-clock time: a clock set
forward ends windows early. A receipt past its window is replaced by the next call that uses its id, and the store's own 7-day sweep
removes the rest. There is **no global bound**: a caller over ITS cap (a ferret: 4,096 ids and 1 MiB of kept answers inside its
window; a person: 20,000 ids and 32 MiB) is refused a NEW id with `429` `receipts_caller_full` and a sentence, and nobody else
is affected; an id it already holds still replays. Every figure is a guess until measured (G).

**What a crash costs.** The in-flight receipt is written before the effect, so a kill between the effect and its finish leaves
`in-flight`, and the retry is `409 outcome_unknown`. `synchronous = NORMAL` is a declared trade-off: on a **power loss** (not a
process crash) the in-flight insert of the last moments can be lost after its effect became durable elsewhere, and a retry then
runs again. The answers that move a task are applied inside the same exactly-once call, so a resend after a lost response or a
restart is a replay and never "moved on".

**An unusable file is never dropped.** A `receipts.db` of another format or built from another schema is refused with the same
damage sentence every worker store gives, never deleted or rebuilt: the rows it holds may be the only record of an effect in
flight. Every `via: 'kernel'` mutating call then answers `503` `receipts_unavailable` (nothing applied), the cause is logged
once, and the doctor says a line naming `state/kernel/receipts.db`; stop the daemon, move the file (and its `-wal` and `-shm`)
aside and start it again, and the requests that were in flight are unknown. The doctor also warns when the file passes 1 GiB.

**Send now.** The id is the call's own: a resend flushes nothing, whatever was queued since — a reply queued after the first Send
now keeps its own settle window and the ferret's turn — because the repeat is answered from its receipt and never reaches the outbox.

**Who may replay.** Only the caller whose request it was (above). `fy`, the app and the connector are three callers of three
different credentials: the host token, a device and a grant. A retry through the other carrier of the SAME credential is a replay.

## Delivery

How the owner's item actions — an answer, a done, a dismiss, a Discuss or a request for more information —
reach the ferret (`AgendaReplyBatcher`, `packages/daemon/src/lib/agenda/reply-batch.ts`; the class keeps
its old name until a later release renames it; its files are [on disk](#on-disk) under the agenda names). The owner's words that drove it:
"only on receipt (the harness receive the 'item reply'), then it can be considered 'DONE', else it surfaces
back as an item again".

A bare **Got it** (or Done with no words) on an `info` item or a notice is never delivered: it resolves the item quietly, for the ferret to see in `fy agenda ls`, and starts no turn. Words the owner typed, a dismiss and every other kind still go through the steps below.

1. **Held.** The action goes to the ferret's outbox (`agenda-replies.json`, beside the agenda's own
   file). It is due **10 seconds after the last item action**: every further action on that ferret's items
   restarts the countdown, and the first one never waits more than **2 minutes**. The agenda says so:
   `replies: {pending, dueAt, heldForTurn?}` on every `GET` and `POST` of the agenda route
   (`/v1/ferrets/:ferretId/agenda`). "Send now"
   (`POST /v1/ferrets/:ferretId/agenda/replies`) skips the countdown, never the empty-composer rule (step 3): with text in the composer nothing is typed and the answers stay held.
2. **Waiting for the turn.** A due batch waits while the ferret's `turnState` is `working`, and later
   answers join it. It is looked at again every 5 seconds and goes once the turn ends. Past 15 minutes it
   goes through the ordinary send path anyway, which queues natively. A state that cannot be read
   counts as not busy.
3. **Waiting for an empty composer.** A due batch is typed **only into an empty composer**: the pane is
   read first, and Claude's dim ghost suggestion is not text. A person's draft, or a screen that cannot
   be read, holds it (`delivery.heldForComposer`) and it is looked at again every 5 seconds. If a draft
   appears between the read and the keys, the send path refuses before a single key and the batch goes
   back to waiting. Past the composer wait (10 minutes after the cap) it is **undelivered** (step 5).
4. **Sending.** Once the send path accepts the batch it is `sending` (`delivery.sending` lists its
   items: the app's "Sending…"). It is **delivered only when the send ledger proves it** in the
   ferret's transcript (the send tracker’s `delivered` fate). The outbox then never queues
   those items again.
5. **Undelivered.** The one exception is a ferret Ferrets says is **stopped or gone**, read before anything is
   sent: the owner's done or dismiss of its item **stands**, nothing is sent (so nothing revives it) and nothing
   reopens (an answer that rested the item, a request or a tell still goes the normal way). The same gate holds when
   the daemon starts: a closing written down as sending but never accepted is not replayed to such a ferret. A
   Restart writes an intermediate stopped record that is indistinguishable from a stop (a known gap, a millisecond
   window: the closing is dropped, the task stays closed). A send that is refused
   for any other reason is never read that way, because the ferret may be at a question it will clear: it is
   undelivered like the rest. A refusal, a fate of `timed_out`, `unaccounted`, `withdrawn` or
   `cancelled`, no proof within the receipt wait (15 minutes), or a composer that never emptied: each
   item goes **back to the owner as an open item**. A done or dismiss reopens the closed item; an answer that
   rested a ferret's item brings it back from resting (each answer is its own delivery, keyed by the item's request
   counter, `A5~2`, so a second answer after the ferret replied is told too); a Discuss or request for more
   information ends that wait. The item carries
   `undelivered: {at, reply, reason}`: the app shows "Your answer didn't reach <ferret> — answer again
   or Retry", and Retry posts `{...reply, id}`, the same action again. The owner's next action on the
   item clears the mark. An agenda already full of open items keeps the answer closed.

| Key in `config/daemon.json`       | Default | Range (whole seconds) | What it bounds                                   |
| --------------------------------- | ------- | --------------------- | ------------------------------------------------ |
| `agenda.replySettleSeconds`       | 10      | 1–3600                | the quiet time after the last item action        |
| `agenda.replyMaxWaitSeconds`      | 120     | 1–3600                | the longest the first action waits               |
| `agenda.replyComposerWaitSeconds` | 600     | 10–86400              | waiting for an empty composer, past the cap      |
| `agenda.replyReceiptSeconds`      | 900     | 30–86400              | waiting for the transcript's proof after sending |

The older `attention.` spellings of these keys are still read ([Compatibility](#compatibility)). A settle longer than the
max wait is **refused** by the config check, not clamped. All four are read at start.

- **Exactly once per item.** An item held, sending or delivered is never queued again. A batch is sent
  under `attention-<session>-<ids>-<stamp>`, the stamp being when the batch began. It is written down
  before it is sent, so a batch told twice, or re-sent after a restart, is one message. The stamp keeps an
  item answered again after an undelivered first answer off the id the ledger already settled. With the
  durable queue switched off, the instructions-updated note ([launch-settings.md](launch-settings.md)) is
  queued here too, under `instructions~<digest>`, and belongs to no item.
- **Durable.** A daemon restarted before a batch was accepted re-sends it under the same id; one
  restarted after looks for its proof. Answers held across a restart are delivered once it is back.
- **A damaged outbox** is set aside as `agenda-replies.json.damaged-<id>` and a fresh one starts, so it
  never stops later answers.
- **Why this replaced the old outbox.** The old one recorded a batch as delivered the moment it was handed
  over, and swallowed a refusal. A ferret whose composer held text (a person mid-message, or a stranded
  draft) refused the send, and the owner's Discuss or answer was lost while the agenda said it had gone.

## Definition of done

The agenda-first redesign is done when these thirteen things are true. Each names the test that proves it; a **GAP**
names one that has no test in this tree. The items the app shows are proved by the pages' own tests.

| #   | The claim (the spec's words)                                                                                                                                                                                                                                                                                                                                                                                                         | Proved by                                                                                                                                                                                                                                                                                                                     |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | A ferret only opens an agenda when no open one passes the 3-part test. Otherwise it adds to the closest.                                                                                                                                                                                                                                                                                                                             | The prompt teaches it (`packages/plugins/runtimes/tests/unit/lib/account-fixed-layer.test.ts`); **GAP:** the search-first choice is taught, not enforced.                                                                                                                                                                     |
| 2   | Things that depend on each other are always in one agenda.                                                                                                                                                                                                                                                                                                                                                                           | `packages/core/asks/tests/unit/daemon/protocol/agenda-task-asks.test.ts` (a task that already asks points the second ask at its agenda); `packages/plugins/board/tests/unit/board/gate-edges.test.ts`                                                                                                                         |
| 3   | A Needs you item notifies you and opens straight at its ask. A Resting item never buzzes you.                                                                                                                                                                                                                                                                                                                                        | `packages/plugins/agenda/tests/unit/daemon/buzz.test.ts` (one push, blockers first; none for Resting or snoozed); the queue: `packages/core/asks/tests/unit/daemon/protocol/agenda-state.test.ts`                                                                                                                             |
| 4   | Any reply or answer from you moves the item to Resting ("waiting on <ferret>") and out of Needs you. It comes back only when the ferret asks something NEW on it (an answered item object, [Finished](#finished-is-a-got-it)); a question you asked on an old-kind item comes back with the ferret's answer. About 30 minutes of ferret silence gets a Warden nudge. Needs you never lists an agenda twice, and puts blockers first. | `packages/core/asks/tests/unit/daemon/protocol/agenda-state.test.ts` (reply and owner answer rest it; the ferret's answer returns it); `packages/core/asks/tests/unit/daemon/topics/stays-asleep.test.ts` (what wakes an answered item); `packages/plugins/agenda/tests/unit/daemon/rest-nudge.test.ts` (the 30-minute nudge) |
| 5   | Snooze keeps an item Resting until the time you picked, unless a blocker wakes it.                                                                                                                                                                                                                                                                                                                                                   | `packages/core/asks/tests/unit/daemon/protocol/agenda-state.test.ts`; `packages/plugins/agenda/tests/unit/daemon/wire-routes.test.ts`                                                                                                                                                                                         |
| 6   | A task that's ready shows its test steps and Done / Not good inside its agenda, never as a separate item.                                                                                                                                                                                                                                                                                                                            | `packages/core/asks/tests/unit/daemon/protocol/agenda-task-asks.test.ts` (the ask rides the open agenda); `packages/plugins/board/tests/unit/board/gate-edges.test.ts`                                                                                                                                                        |
| 7   | An explainer or report you ask for appears in that agenda's tabs, the main tab ("Where we are now") first and "The full picture" beside it (&F923). (It was "where we are now" until the owner made the body the live document, !A332.)                                                                                                                                                                                              | `packages/core/asks/tests/unit/daemon/protocol/agenda-tabs.test.ts`; `packages/core/asks/tests/unit/cli/tab-flags.test.ts`                                                                                                                                                                                                    |
| 8   | A long report fits with no cut-off. Every reply shows in the conversation, in order.                                                                                                                                                                                                                                                                                                                                                 | `packages/core/asks/tests/unit/daemon/routes/body.test.ts` (a long body is kept whole); a long report is the body (see below)                                                                                                                                                                                                 |
| 9   | The activity log is folded. Diff mode shows what changed between any two versions you pick.                                                                                                                                                                                                                                                                                                                                          | **GAP:** no test of the folded activity log or the version diff here.                                                                                                                                                                                                                                                         |
| 10  | A sub-ferret can't create a task or agenda without permission.                                                                                                                                                                                                                                                                                                                                                                       | `packages/core/asks/tests/unit/daemon/sub-ferret/lineage.test.ts` (a sub-ferret is refused a task and an agenda; its lead is not)                                                                                                                                                                                             |
| 11  | A ferret can show a live task or mini board inline, and it updates when the task moves.                                                                                                                                                                                                                                                                                                                                              | **GAP:** no test of the inline task embed in this tree.                                                                                                                                                                                                                                                                       |
| 12  | The board shows public tasks by default, each linked to its PRs and approvals.                                                                                                                                                                                                                                                                                                                                                       | **GAP:** each linked to its PRs and approvals has no test here; the board: `packages/plugins/board/tests/unit/app/board-human.test.ts`                                                                                                                                                                                        |
| 13  | One agenda can go from explainer to question to plan to tracker to test, with its type showing the current stage, and the history keeps each stage.                                                                                                                                                                                                                                                                                  | **GAP:** a patch keeps the kind, so the stage shown does not move; each patch is a version row, `packages/core/asks/tests/unit/daemon/routes/agenda-patch.test.ts`. The stage chain: `packages/core/asks/tests/unit/daemon/protocol/agenda-state.test.ts`                                                                     |

**A long report reaches the item through its tabs.** `now` is short; a report, and a part that changes on its own, is a tab of the item's file
(`tabs: [{id, title, body}]`); every one is read back whole with `fy agenda show <id> --tab <name>`. (&F923)

The teaching that makes a ferret follow these rules is pinned by
`packages/plugins/runtimes/tests/unit/lib/account-fixed-layer.test.ts`.

## Compatibility

The agenda was called Attention. The app and the CLI dial the agenda names only; the `/attention` routes,
`POST …/notify` and `SessionState.attention` are gone. The app ships from `main` the moment a change merges while a daemon
changes only after a release and `fy update`, so the CLI still checks the features below before sending a
request an older daemon would refuse.

### The channel (`agenda.channel.1`)

A daemon that rests items on an answer and takes the channel's requests reports `agenda.channel.1` on
`GET /v1/health`; one that also versions the ask reports `agenda.asks.1`. Every new item field
(`resting`, `stage`, `stages`, `ownerAnswer`, `askVersion`, `whereWeAre`, `detail`) is optional, so an app or CLI from
before reads every item. The request fields are refused as malformed by a daemon without their feature, so the CLI
checks it first and says the daemon needs an update: `stage`, `whereWeAre` and `detail` need
`agenda.channel.1`; an answer's `askVersion`, and a Done or Skip's, need
`agenda.asks.1`; a link's `meaning` needs `agenda.link-meaning.1`; an item's
`tabs` need `agenda.tabs.1`.

### The channel header

The CLI and the app send the request header `x-fy-agenda-channel: 2` on agenda requests, and the daemon allows it in
its CORS preflight. The daemon reads it for one thing only, the shape of a **list** read:

- **Channel 2** — active items in full and resolved headers on session agenda and machine agenda list reads. Opening a
  resolved item reads its full record through `GET …/agenda/:id`. Actions, Send now, roll-ups and one-item reads retain
  their full shapes.
- **Anything else** (no header, channel 1, an unknown version) — complete active and resolved records, exactly as
  stored. A cached PWA or CLI that cannot parse headers keeps reading its whole snapshot.
- Older daemons ignore the header (it is already allowed by CORS); a daemon that only understands channel 1 serves
  channel 2 readers its legacy projection — the same items with widened fields clipped — which they can still read.

### Tabs (`agenda.tabs.1`)

A daemon that stores an item's own tabs and reports `agenda.tabs.1`; the CLI checks
it before sending `tabs` and says the daemon needs an update. An item without `tabs` has the fixed tabs
only, so the ledger is unchanged (no migration).

- **GAP (downgrade):** a daemon rolled back to before the tabs drops `tabs` on its next write of that item; the
  version store still holds them, so Changes can show them, but they are not restored on the way up.
- **GAP (cached app):** an app cached from before the tabs parses a revision that changed `tabs` with its strict
  revision schema and cannot read it until it reloads.

### The conversation (`agenda.conversation.1`)

A daemon that stores the conversation and keeps versions reports
`agenda.conversation.1` on `GET /v1/health`. Every new item field (`conversation`, `relatedTasks`) is optional, and the version routes are new, so an app or CLI from before
reads every item; the CLI checks the feature first and says the daemon needs an update.

### Lists and complete items

`GET /v1/ferrets/:ferretId/agenda` and `GET /v1/machine/agenda` return
`AgendaListSnapshot`: active items (including resting and snoozed ones) in full, and every addressed item as a
`projection: header` record. A header keeps its id, title, kind, author, resolution time and disposition,
conversation count, task and reference links, the short reason searched by Find, and the outcome metadata the Resolved rows display. The document's
tabs, revisions, history, conversation text and full picture travel only on an item read. Stored ledgers and mutation
responses retain the full `AgendaSnapshot` shape. List readers also accept full records from older daemons.

`GET /v1/ferrets/:ferretId/agenda/:id` returns one complete active or addressed item, with the same operator
minimum and caller policy as the session list. `GET /v1/machine/agenda/:id` does the same for a machine item and is
owner-only, exactly as its list is. Both are no-store reads; an unknown item is a 404. The existing conversation
cursor still reads words outside the item's bounded tail.

The PWA reads a resolved item's full document when it opens, before drawing its tabs, conversation and edits.
The Resolved lists need only header metadata; none of the last ten records needs a full-document exception.
Machine records open in the Inbox because they have no ferret conversation to navigate to. A failed item read keeps
a visible retry; it never presents a header as an empty document.

### Older names still read

| Older name                                | Agenda name          | Today                                                                      |
| ----------------------------------------- | -------------------- | -------------------------------------------------------------------------- |
| journal `attention.*` events              | `agenda.*`           | new names written; readers accept both                                     |
| `machine.yaml` `attentionNudge`           | `agendaNudge`        | both read, the new one wins; config check warns                            |
| `config/daemon.json` `attention.{…}`      | `agenda.{…}`         | both read, key by key the new one wins; a start notice names the old block |
| push kind `attention`, tag, `?attention=` | `agenda`, `?agenda=` | old still SENT; apps read both                                             |
| handover `references.attention` count     | `references.agenda`  | old still written; new accepted                                            |

The last two rows are still sent the old way on purpose: an older app's service worker drops a push kind it does not
know, and the handover counts are a strict object an older reader refuses an unknown key in.

### On disk

The machine agenda lives in `state/asks/asks.sqlite`, owned by Asks. Its schema is declared in
`packages/core/asks/daemon/lib/store/schema.ts`; 5.0 starts with an empty store and imports no v4 ledger.

### One bad entry

A ledger is read **entry by entry**. One entry that does not read as an item no longer makes the whole board
unreadable (that answered every board read with a 500, and the Inbox could only say "Couldn't read" for every item on
it):

- **It is set aside, never dropped.** The other items read as usual; the bad entry is written back exactly as it was
  read on every later write, and it is counted as the snapshot's `parseErrors`. The CLI, the chat's agenda and the
  Warden already say a board has unreadable entries when that count is above zero.
- **It still counts as what it was.** Its id is never reused, and an id another item holds refuses the board. It
  holds its place under the caps (open items, a ferret's open items, and the closed history, which is pruned short by
  as many). A raise does not go beside it: an open one keeps its `sourceRef`, and a gate's closed one keeps its
  "raised once". So the board stays one that reads whole should the entry read again.
- **Only the Warden's own words are fitted.** An item the Warden raised whose only fault is text past a limit reads
  with that text cut at a word to the limit, its line breaks kept, and the next write keeps the cut. Every other item
  is left as written, the daemon's other items included, since those can quote a person or a ferret (an input's
  prompt, a gate's task title): such an item is set aside as above.
- **What is written reads back.** Every item a change makes or changes is checked against the schema the reader uses,
  and a change that would not read back is refused (`invalid`) instead of written. The Warden's notices fit their
  subject to the limit themselves, and carry the whole of it in their reason; one the agenda still refuses is
  journaled as `fleet.warden_notice_refused`, never lost silently.

### The removal release

One release removes the older names that remain and switches the rows still sent the old way (push kind, tag and link, the
handover count). It ships only when no app or CLI you run still reads them.

## The owner's rules a ferret keeps

A **rule** is a standing instruction the owner gave in a message ("stop asking me before small fixes"): one plain line, 2,000
characters at most, no line break and no hidden character. It is NOT a work order and NOT a question; those live on tasks, topics
and items and are not kept twice. A ferret writes it down so that it is read again after a compaction and, on Claude Code, after a `/clear` (Codex prints nothing then).

**A rule holds as the owner's only after their yes.** What a ferret writes down WAITS (no `approvedAt`), whatever it says and also when the words stand whole in a message
of theirs. Until the yes it is the ferret's own note: the ferret may be careful by it, it allows nothing, and no work stops for it. What the owner writes themselves
(Change) holds at once. A ferret's new words for a rule in force wait beside it (`replaces`; of two that wait for one rule only the newer stays), and the old rule holds
until the yes; then it ends. A yes names rules by number, and a rule's words never change under its number, so it covers what was on the screen and nothing else: when one of
them ended since, nothing is approved (409 `rule_moved`) and the page shows the list as it is now.

- **Store:** one small file per ferret, `state/asks/rules/<ferret>.json` (format 2, `0600`, atomic, 2 MiB at most). 200 at most, those that wait among them; of the ended ones the
  newest 100 stay; a file of format 1 keeps what held (the owner's words are approved from the day they were written down) and its notes wait; `R1`, `R2` … are never used twice. A damaged file reads as no rules, is said so, and is never written over.
- **Verbs** (the ferret's own rules, decided by its credential): `fy agenda rule add "<words>"` (or `add -`: the words are read from standard input), `fy agenda rule replace R2 "<words>"`,
  `fy agenda rule drop R2`, `fy agenda rule on A3`, `fy agenda rules [--all]`. (`fy rules` is about sign-ins and is not this.) The same words again (spaces and
  capitals ignored) make nothing new. `add` answers with every rule in force and every one that waits, so the ferret compares at that moment: same subject =
  `replace`; unclear = ask on the agenda.
- **Routes:** `GET|POST /v1/ferrets/:ferretId/agenda-rules` (add, replace, drop, approve, on as one action body, applied once per request id). A ferret
  reads and changes its own and approves none; the owner reads any ferret's, approves, removes and changes; another ferret is refused; the owner adds nothing.
- **Where the owner sees them:** Rules, a tab of the ferret's side panel (`ferret.side`, Asks' panel `rules`), opened at "+" like Terminal and Browser; no entry in the
  Options menu, no sheet, nothing above the message box. The same boxes also stand on the one item the ferret chose. One box a rule: the sentence large, its number, time and writer small under it. Two groups: "New, waits for your yes" on top, with Approve on each box (and Approve all
  for two or more), then "Already in force". Change and Remove stay on every rule, also after the yes; a box that waits says so itself, and which rule it would take the place of. One ferret's rules only, never a list over all. Without a rule the tab says so. A damaged file, or a rule the app cannot read, is said in the tab, and
  the tab then stands among the ferret's tabs with the mark of an error although nobody opened it (`rules-watch.tsx`, `useWorkspaceTabMark`).
- **One item, chosen by the ferret:** after add or replace the command tells the ferret to show its waiting rules on ONE open `got-it` item it raised itself for them alone, with `fy agenda rule on <item>`: it closes by itself when all are decided, so an answer on it could go away unread. Write the rule first: a link with nothing waiting is refused. A second rule uses the same item. The rules file keeps that item id (`agendaItem`, still format 2); no item is raised by the program, and no words are guessed as a link. Only that ferret may set it; another ferret, the owner, another ferret’s item and a closed item are refused. The item shows the same Approve, Change and Remove as the tab, with the same two groups; more than three already in force fold to a line that opens. Approve all takes only the ids on that screen; a later rule keeps waiting. An Approve counts only once it stood still for half a second (`SurePresses`), so a second tap is no yes to the rule that came up in its place; a press that does not count says so. Changes appear on each open page. Got it acknowledges the item and never approves its rules; the command tells the ferret to read `fy agenda rules` after that press and show any still waiting on one open item again. The existing acknowledgement reply tells the ferret that Got it was pressed.
- **All decided:** once none waits, the service closes the chosen item quietly and clears the link: Approved for the owner’s yes or own new words, Closed for a removal. An item that now asks something else stays open and only loses the link. A moved version gets one fresh read and one more close attempt. No extra alert or message is made. A close that fails is logged and never undoes the decision. A quiet add or replace notice is withheld while the chosen item is open (a drop is still told), and notices for the rules it shows are closed when linked. If the item is closed or gone, notices return. With Agenda off the Rules tab works on its own.
- **Truth, not permission.** A rule gives no permission: no gate, approval, grant, spend limit or automatic start reads it. Every rule carries
  `writtenBy` (`ferret` | `owner`) and `source` (`owner-message` | `ferret-note`), both set by the daemon, never by the body. `owner-message`
  means the words are ONE WHOLE SENTENCE of a message the owner sent that ferret (3 words or more; a sentence ends at `.` `!` `?` before a space or the end (not in `5.0` or `package.json`, not after `e.g.`), `;` ends nothing, and a line break ends one only after such a mark or an empty line; a sentence that asks, trails off (`...`), opens with a quote mark or sits inside quote marks or brackets confirms nothing; a `>` line, a code block, a list item under a label that is not plain, and everything under a heading that is not plain count nothing; a list at the very start of the message counts; a short plain label before a colon may be left off, a label that says no, never, if, unless or only may not; case, spaces, quote marks and edge punctuation folded; no `...`, no join of two messages). A part of a sentence is a `ferret-note`, because a part can mean the opposite ("merge without asking me" out of "Never merge without asking me"). The source says where the words come from, to the owner who looks at them; it is no yes. The texts are two: what the owner TYPED to the ferret (Conversation's `ask.owner-words:ferret`, read late and strict: a message a Ferretry feature sent in their name carries `by.feature` (Board, Asks, Lessons, Writing name themselves) and is left out, so is a burst of ferret messages; Voice is the owner speaking, its marks `(voice) ` come off), and what the owner TYPED in an answer on one of the ferret's items (Asks' own store, `answer.text` of an answer given by the owner, never a pick, a form label, an item title or a lead's answer). A read that fails or a port that is missing confirms nothing. A ferret may not drop a rule the owner set. A ferret's changes to its rules are not counted: there is no limit per hour. The words are stored without `"` (shown as `'`) and with no invisible character of any kind.
- **After a compaction or a `/clear`** `fy agenda all` prints the rules first, in at most 3 of its 8 KB (Claude Code hands on more than 10,000 characters of a hook as a file, not as text): what is in force before what waits, the newest first, a long one by its first 260 characters. How many are left out or cut stands under them, with the order to read them whole with `fy agenda rules` before going on (a rules file that is damaged or a read that failed prints "Your rules could not be read: do not assume there are none; ask on the agenda.", never "no rules"): "A rule never replaces an approval…", then
  "Rules the owner approved…", then "Written down by you, WAITING for the owner's yes…".
- **With the Agenda off the rules stay in force.** The verbs are the agenda's and go with it, so no rule is added then (what the owner orders is filed
  as a lesson). After a compaction or a `/clear` a ferret reads the rules themselves, in the owner's words and as they were at its launch, with no
  command named; what waits for their yes stands apart (3 KB at most, what is in force first, the newest first, a long one by its beginning, the rest counted), and rules that cannot be read are said, never taken for none
  (`core-ferrets` `standing-rules.ts`).
- **A helper** may write rules and reads them back too (`fy agenda all` prints them before it says a helper raises nothing). A rule notice for the ferret never starts a stopped ferret: it is held (the outbox row says `hold: true`, so the drainer sends it with `mayStart: false`) and typed once the ferret runs.
- **Who is told:** the owner approves, removes or changes a rule: the ferret is told at once, in the daemon's own quoted words (held until it
  comes back, once). A ferret adds, replaces or drops: the owner gets one quiet notice per change with the words, never bundled.
  A notice that fails never undoes or blocks the change. A dropped rule that the owner had approved says so, with the whole words. A change the owner makes names the new id ("is now R2"), so the ferret's next `replace` finds it.
- **The check compares sentences, it does not understand them.** A sentence before or after can turn the meaning ("Is this right?\nmerge without asking me", "No. …"). That is why it is no yes, why a rule never replaces an approval, and why the owner sees and can remove every one.
- **Declared gaps:** a handover or a fork makes a NEW ferret id and the rules file is not copied, so a fork starts with NO rules; it still holds what its source had read until its own first compaction, and after that it knows none of its source's; a move keeps the ferret id, so the rules follow
  the id; no hook removes the file when a ferret is purged (the file is small and `0600`); a program on this computer that holds the owner's token
  can write as `owner`, as it can on every page today; text the owner PASTED into a message counts as the owner's words (the daemon cannot tell it from typing); "Remove, and forget the words" is not built. The secret check is built: a rule whose words the vault's redaction would mask, or whose check fails, is refused with the same sentence.

## The boxes of an item are short, and the answers stand under them

This is a plain question of the program or a Request (a permission, a merge, a notice). An agenda item has the boxes over its tabs and the tab Now instead (part 2 of the page's order, above).

- **No ask, no box.** "What I need from you" is drawn only with words of an ask that are not the title again; it is never filled from the title (`saidOnce` in `lib/ask-view.ts`). An item that only tells something (a Got it, a notice) says so in one small line, "For you to know", over its button.
- **The label stands above its words, at every width**, as one quiet line; the words have the whole width. There is no label column at 1280. A box is about half the height it was.
- **Whole top boxes.** A named box shows all its words, with no "More", up to ten lines (owner, 28 Dec: "dont cut off with elipsis, we want to read the full thing"); only a wall of text over ten lines folds, and then "More" opens it (`ask-section.tsx`, `data-top`; the same on a phone, on a wide page and for words that begin with a quote). **A notice is never folded:** an item a program raised whose only answer is Got it (no round, no tabs) draws its boxes with no max height and no "More", however long; the page rolls, and its Got it stays at the foot of the window, in the flow at the end, so the last line is never under it (`wholeNotice` in `ask-page.tsx`, `data-ask-notice`).
- **The answers stand under the last top box, in the whole width.** The need is drawn in two places (`AskNeed` with `part`): its box, with the ask in a few words and "3 questions below" (a press jumps to them), and its answers: the options, the buttons, a form. Never a field, a list or a button inside a top box.
- **What may be left out may be null** (`nullsAsWords` in `contract/v2/item-page.ts`): `null` is no tab of its own for tabs, and "Nothing follows." for after (which stays stored as words, so an older reader still reads it). A null part is not drawn.
- **An ask that only says the title again draws no box.** The page alone decides it (`saidOnce` in `app/lib/ask-view.ts`): a need equal to the title, or only a start of it, is no ask; a need that begins like the title and says more is drawn whole. The daemon refuses nothing and leaves nothing out of what a ferret wrote.
