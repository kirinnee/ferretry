# A computer's first page

`/d/<daemon>` answers three questions, in this order: **what needs me, what is running, do I have enough left**; then today, and
one quiet line. The page owns the places and their order ([`packages/app/src/home/`](../packages/app/src/home/home-page.tsx));
a plugin owns its facts and puts them in a place. Nobody else decides what stands first.

## The places

| Slot            | Holds                                                                                               |
| --------------- | --------------------------------------------------------------------------------------------------- |
| `home.needs`    | One line per thing that needs the person: what, why in plain words, one button                      |
| `home.ferrets`  | Who works, needs the person, rests and stopped, and the few that moved last                         |
| `home.left`     | One number per KIND of login (what is left of the week), its next refresh, and each login's own bar |
| `home.today`    | Money today beside the last seven days, and this computer in three facts                            |
| `home.foot`     | Quiet facts: connection, checks, version. Loud only when something is wrong (no memory limit)       |
| `daemon.status` | Anything else a plugin wants to say here, and first-run setup, which holds the whole page           |

A plugin that is off leaves its place empty and the page closes over it.

## Rules for a line in "Needs you"

- It names the thing, says why in plain words, and its button settles it or goes to where it is settled.
- It says how many lines it drew with `useNeeds(id, answer)`: `undefined` while reading, a number, or `{ failed, reading, drawn, asks }`
  (`NeedsSaid`). **A plain number means: this is all, and it is known NOW.** A copy from last time, an old answer whose fresh read failed or a
  read still out may keep its lines (`drawn`), but it says `reading` or `failed` too, so it never adds up to "nothing".
  The page then says one true thing. It never says "Nothing needs you" before every plugin has answered, or when one could not.
  `id` is `<plugin>.<panel>`. The page knows which panels it placed (`needs-expected.ts`): one that is not drawn yet is "checking",
  one that broke is "could not check". Every panel in `home.needs` must say its number, or the page goes on checking.
- One thing is said once on the page. A login that is signed out is Logins' line, not also Warden's.
- Many of one kind are cut to a few lines and one that opens the rest.
- At most six lines stand (`NEEDS_VISIBLE`), the loudest first to stay (blocked work, then questions, then the rest) in the page's own
  order; "Show 4 more" opens the others in place. A new device is never folded away (`keep`).

- **Install as an app** is one quiet line, drawn by Updates' panel (`updates.updates-needs`) on a phone that is set up already, only by the
  FIRST paired computer, and **only when nothing else waits for the person**: every other place of "Needs you" has answered with no line
  (`useNeedsAnswers`, this panel's own id left out; none still reading, held or failed, and a place the page waits for that has not spoken
  counts as waiting), the update read is settled and there is no update line. It goes away when something comes. Any answer (Install,
  Not now, Got it) puts it away for good (`fy-install-dismissed-v1`); the same answer is asked once on the setup's last page, and the
  shell's `useInstallOffer` holds it for both.
- An answer is sure only NOW: one from before the page was left, the tab was hidden (over 10 seconds) or the link dropped keeps its
  lines but says `reading` until its fresh read is in, and `failed` when that read fails (`computer-back.ts`). No timer is added for it.

## The Warden offer

A machine with no ANSWER of a person on record for the Warden's first-run page gets ONE quiet line in "Needs you": "Want the Warden to work
harder?", with a Look button that opens the same page the setup rail draws (three choices, a masked Jev key row, an LLM account and daily limit),
as a window with two ways out: Save and No thanks. The record is `state/warden/setup-answer.json` (`saved`, `skipped` or `declined`; no file,
or a file the machine could not read, is "not answered" and an unreadable one shows nothing, never a loop of offers). It outlives restarts and
updates, so No is remembered. `warden.yaml` is NOT the answer: the setup's own default writes it too, so machines set up before this page was
asked, and machines whose file a default wrote, get the offer once. Warden's panel (`warden.warden-needs`) counts the line in what it says to
the page and says `reading` while the record is being read. The setup's closing page carries the same offer as one box (subject
`warden.offer` of the `onboarding.step` slot) so Express keeps its one press: nothing that costs money is chosen for anyone.

## The tools line

While tmux is missing, "Needs you" holds ONE line, "No ferret can start yet: tmux is missing.", with an Install button that opens Settings ›
Computer tools. git and Google Chrome are named in its second sentence only when they are missing too; Chrome or git alone make no line.
Onboarding draws it (`onboarding.tools-line`) and `fy daemon status` prints the same sentence and the line to run, from one pure function
(`toolsLine`, [`packages/std/src/tools-line.ts`](../packages/std/src/tools-line.ts)) over
`GET /v1/onboarding/tools`. It reads that route once on opening and again when the computer or the tab comes back, with no timer, so a
tmux installed meanwhile is seen at the next visit. A computer without the route, and a device that may not read it, get no line; there is
nothing to dismiss, because the line goes by itself when tmux is there.

## Widths

The page measures itself (a container query), never the window, so a drawer, a side pane or a half-open fold changes the layout:
one column under 480 px, two boxes side by side under the rest from 480, two columns from 620, three from 1240: needs you, ferrets,
and the rest (with nothing waiting: ferrets, what is left, today). It stops growing at 1480 px and stands in the middle of a wider
window.

## Data

The page reads nothing itself. A place uses reads the app already makes and live events where there are some; two places of one
plugin share one read, and no place adds a polling timer or a daemon route. A computer that has not answered for six seconds is said
once, at the top, with what was drawn before still below it.

## What a working ferret says it does

A working ferret in "Ferrets now" says its last step, not just "Working". Core Ferrets asks the app hook `ferrets.doing`; Conversation
answers it from the newest page of `GET /v1/ferrets/:id/conversation-rows` (`max=10`, about 11 KB measured on rows with long text
and tool inputs): the ferret's own last sentence in this turn, or the kind of work its newest tool is ("Running commands"). Never a raw
command, a machine path, thinking text, a system row or the person's own message. Conversation off: state and folder, as before.
Reads: only the working rows on screen that do not wait on the person, at most four on opening, again only when the row changes or an
event names the ferret, never a timer, at least 20 s between two reads of one ferret, and the old line stays while the next is read
or if it fails.

A ferret that asks says only "Waits for your answer" there: its question stands once, in Needs you. When the rows are not all the ferrets
counted above them, a line under them says so ("6 of 36 shown. The ones that ask you are under Needs you.").

## What is left, all logins together

`home.left` and the top of Insights draw the same answer, from one pure function (`quotaTogether`,
[`packages/plugins/logins/contract/quota-together.ts`](../packages/plugins/logins/contract/quota-together.ts)) over `GET /v1/logins`
and nothing else: no route, no field, no timer, nothing stored, no new asking of a provider. The drawing is one part that reads nothing
(`packages/app/src/ui/quota-together.tsx`). Insights imports it through the Logins contract (`@ferretry/plugin-logins/contract`).

- **One number per kind**, never a mixed one. Kinds: Claude (Claude Code sign-ins and one-year Claude tokens, `provider: anthropic`),
  ChatGPT (Codex), GLM, MiniMax, and any other provider with a measured week under its preset's label. A money login stays money.
- **The number is the mean of the week's percent left** over the logins that COUNT: signed in, switched on, the week measured, and its
  reset still ahead. A login paused by its own money limit counts and says so. A login that is a key says "needs a key", not "signed out".
- **Credits are ONE unit at both makers**: 1 credit = a week of Claude Pro (20 dollars), and one table
  (`creditSizeOf` in `quota-together.ts`) gives the bars, Home, Status, the "comes back" line and the totals their sizes: Claude Pro 1,
  Max 5, Ultra 10; Codex Plus 1, `prolite` (Pro 100) 5, `pro` (Pro 200) 10, `promax` (Pro 500) 25. The Codex sizes are **by price**:
  OpenAI states no multiple of Plus, so the page says "Codex by price: OpenAI does not say how big each plan is." under the unit. Any
  other plan word (team, business, free, an unknown one) has no size: it stands apart, named ("Size not known"), and is never a 0.
  The week and the five hours of one login do not depend on its size.
- **What does not count is named with its reason, never read as 0**: signed out, switched off, not known yet, "refilled Sunday
  10:00 AM, not read since" (its reset passed), and "not read for 9 days" (a week with no reset time, read over 7 days ago). The big
  number says what it stands on: "4 of 6 logins counted, 1 signed out" (who is missing, by reason). No login counting: no number, only the names.
- **A reading is believed only as long as it can be true.** A 5-hour window whose reset passed is full again and is not said; a reading
  with no reset time is believed for 5 hours (the 5-hour window) or 7 days (the week), by `usage.at` or the provider's own `at`. No age
  known: it counts. Percent, reset and age come from the SAME window.
- **The points of a refresh** are the rounded number after it minus the rounded number before, taken along the list in time order, so
  they add up to what the page shows. Two logins that refill within one minute are one row. A refresh that gives 0 stays in the full
  list and is never "the next refresh". A login with no reset time counts and is not in the list.
- **One sign-in counts once**: every `store: host` login of one tool is the same sign-in ([provider-quotas.md](provider-quotas.md)), and
  the second row says "same sign-in as …". The same email is NOT proof of the same quota: nothing merges by email.
- **Plan size**: every login counts the same, unless EVERY counted login of a kind reports a week `limit` in one `unit`; then the number is
  weighed by it and the line says so. A plan's name is never turned into a size.
- **The 5 hours** are only on a login's own row, and only where tighter than the week; they never change the number.
- **Words**: the first page shows each kind's next refresh ("Sun 2:35 AM · ember + loft · +35%", labels alone inside a kind) and ONE
  button for the block ("Show all 8 refreshes"); Insights shows all. "Gives back" is said once above the column; a screen reader hears each
  row whole. Times are in the person's zone (Insights: the zone it is drawn in), the date too past six days.
- **Insights covers several computers**: one block per computer, named when there is more than one, never added across computers (the same
  account can be signed in on two).

## Questions with Agenda off

With Agenda off Asks says what waits on the owner from the Device Sync object `agenda:summary` (counts of the owner's open asks by
kind; no request, no timer, no names), beside the requests (codes, passwords, sign-in approvals, held changes), in three kinds of
line, none of them said twice:

- "N questions wait for you": the kinds a question is raised under (`OWNER_QUESTION_KINDS`: choice, yesno, reply, form, review).
- "N more things wait for you": every OTHER ask on the owner that is not a notice (a prompt or dialog a ferret stopped at is `task` or
  `permission`, a code is `input`, a Request is `agenda`) **minus the asks the requests drawn on this page stand for** (one
  already answered, or raised as a notice, stands for none of them). The summary holds only counts,
  so it cannot say which are ferrets: the words stay general. Never 0 while something is above what the requests explain. Notices ask nothing and are not counted.
  A request that is stored as a notice (an approval on the phone, a login that ended) is counted as a kind of its own, `oneoff`: it has its own
  line here, so it is said only when no line stands at all (a device that may not read the codes, say).
- "Some requests could not be checked": a kind of request that failed while others showed some. With none at all, a kind still being read is
  "reading" and one that failed is `{ failed: 'requests' }`; "nothing" is only every kind answering with none.

No object yet is "reading"; no Device Sync, or a refused object, is `{ failed: 'questions' }`, never an all-clear. "Ask you" in
Ferrets now cannot know which ferrets wait, so with Agenda off it leaves that count out, unless a ferret is parked on a person.

## Agenda's lines (Agenda on)

A ferret's line is titled with the name Ferrets' own list shows (the list is read once on the page and hands its titles over through
`ferrets.needs-you`'s `named`, so Agenda adds no read), and "A ferret asks you" until it has: never the raw id. A first page with
nothing to draw and more pages behind it is not an all-clear: the panel walks on, with the nav badge's bound, and says
`{ failed: 'questions' }` if pages are still unread. The notice of a login that ended ("claude-4 needs signing in again") is left out where Logins
draws its own line (its `signed-out` panel placed and allowed here), and kept where it cannot. Its reminders (a token or a subscription
about to end) always stay: nobody else says them.

**A Request is said once.** The machine keeps Requests in a list of their own, so the panel reads two lists, the items and the Requests, and
says "nothing" only when both are read. (The small agenda an older build made beside a Request is said only when the Request itself is no
longer open.) A Request that opens a box on top (a code or password to type, a sign-in to approve, a held setting)
is Asks' line; every other one is Agenda's: a command to allow, a helper that waits for one, a paid call, a repository's commands, a move the
Warden proposes, a GitHub account that is signed out. While Asks has not said which have a box, no Request is drawn and the page is "reading".
`ferrets.needs-you` reads the same two lists and says every ferret that stands at either.

Warden's open notices about ONE ferret (a trust prompt, a ferret left dead at the revive cap) are Warden's own lines, with Agenda on or
off: its status carries the newest 20 (`ferretNotices`), a flag or not, because a flag that is queued or left alone is not drawn. "Dismiss"
closes one. A ferret has one line of Warden's, never two. It is headed by the title the ferret list shows, with Warden's sentence
under it (it starts with "It": the callsign is a second name nothing else on the page says); the list is read only when there is such a line. Agenda draws Warden's notices only where Warden's panel cannot run.

With Agenda off, a GitHub account that GitHub no longer accepts is Git accounts' line (`signed-out`); with Agenda on, Agenda draws its notice
and Git accounts reads nothing. A phone approval or a sign-in code that waits is Asks' line both ways.

Known limit with Agenda off: a notice nobody above draws (a token or a subscription about to end, a budget told once) is not on this
page. So after a spend limit resets, nothing here says that the ferrets it stopped stay stopped until someone resumes them.

With Agenda off, Accounts' phone approvals and device codes are read from its own routes (`without-agenda.tsx`): both are notices, which
the machine's count of what waits leaves out, and both run out within minutes.

## Requests on opening

The page opens in at most 39 requests, and that is a very busy computer on a wide window. Panels of one plugin share reads: one `GET /v1/ferrets` per client (the list and
"Ferrets now"; a reader that was told of a change never joins a read that began before it), one read per request kind (the Requests modal and the
Asks panel), and the Agenda panel adds no read of the asks list it shares with the nav (it reads only when nobody has).

## Known NOW, not just known

A plain number in `useNeeds` means "this is all, and it is known now". Anything less sure is a `NeedsSaid` (`failed`, `reading`, `drawn`, `asks`):
lines may stay on an old answer, the all-clear may not.

- A kept copy (Device Sync `stale`) of `agenda:summary` with something in it is drawn and said as `{ drawn, reading }`; with nothing in it it is
  reading (failed while the link is down). The store's own signal is `connection()`; a copy that stays stale on a live link has no other
  signal than that, so it stays "reading", never 0 (the page's own "does not answer" note covers a link that never confirms).
- A read that failed, also after a good one, is `{ failed, drawn }` until a good read comes (Agenda's ask list, each Asks request kind).
- An answer counts from when its read LEFT, never from when it answered (`isOfNow`, `useAnswersSince`): what was on its way while something
  changed may say what was so before. A visit or a tab shown again accepts what left at most 10 s earlier, because changes were still
  heard meanwhile. A link that was down accepts nothing from before it came back, however short the gap: nobody heard what
  changed in it. A link that takes more than 2 s to come up on opening counts the same; a quicker one keeps the reads of the opening, so what
  changes in those 2 s can be missed until the next change.
- An older answer keeps its lines, the head hears "reading", and the place reads again. A read that was already out through the gap is
  followed by one more, and of two reads that are out only the newer one counts.
- "N more things wait for you" (Asks, Agenda off) is drawn only once every request kind and every other place has answered (or failed),
  and takes off the asks they stand for (`NeedsSaid.asks`). `ferrets.home-parked` waits for Asks, so Asks never waits for it.
- A ferret parked on the person that no other line names gets a line from Ferrets (`home-parked`, after the asks): with Agenda on only
  those without an ask on the owner; with Agenda off only while Asks says a sure 0.
- Warden draws its machine-own notices and tasks; its approval about a ferret ("Move Zoe to Claude 2?", type `permission`) is Agenda's line, with Answer.
